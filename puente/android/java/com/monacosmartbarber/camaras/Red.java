package com.monacosmartbarber.camaras;

import android.system.ErrnoException;
import android.system.OsConstants;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * La red del wifi, prestada a la página: conexiones TCP y mensajes UDP. Nada más:
 * qué decirle a una cámara lo sabe la página (puente/src).
 *
 * Sólo a direcciones privadas (192.168.x, 10.x, 172.16-31.x): una cámara vive en el
 * local, y así la página no puede usar la tablet para llegar a ningún otro lado.
 *
 * Los datos van como texto, un byte por letra (Latin-1): el canal de mensajes de
 * Android no lleva binarios, y es más barato que base64.
 */
final class Red {
    interface Salida {
        void mandar(String mensaje);
    }

    /** Más que esto sin que la página lo haya leído: se deja de leer de la cámara. */
    private static final long TOPE_EN_CAMINO = 4 * 1024 * 1024;

    private final Salida salida;
    private final ExecutorService hilos = Executors.newCachedThreadPool();
    private final ExecutorService escritor = Executors.newSingleThreadExecutor();
    private final Map<Integer, Socket> conexiones = new ConcurrentHashMap<>();
    private final Map<Integer, MulticastSocket> oidos = new ConcurrentHashMap<>();
    private final AtomicLong enCamino = new AtomicLong();
    private volatile boolean cerrada;

    Red(Salida salida) {
        this.salida = salida;
    }

    void cerrar() {
        cerrada = true;
        for (Socket s : conexiones.values()) soltar(s);
        for (MulticastSocket s : oidos.values()) s.close();
        conexiones.clear();
        oidos.clear();
        hilos.shutdownNow();
        escritor.shutdownNow();
    }

    /** Devuelve false si el pedido no es para la red. */
    boolean pedir(String tipo, JSONObject m) throws JSONException {
        int id = m.optInt("id");
        switch (tipo) {
            case "abrir": {
                // Se anota acá y no en su hilo: si la página la cierra enseguida, tiene que encontrarla.
                Socket s = new Socket();
                conexiones.put(id, s);
                hilos.execute(() -> conectar(id, s, m.optString("host"), m.optInt("puerto"), m.optInt("espera", 6000)));
                return true;
            }
            case "escribir": {
                byte[] datos = m.getString("d").getBytes(StandardCharsets.ISO_8859_1);
                escritor.execute(() -> escribir(id, datos));
                return true;
            }
            case "cerrar":
                soltar(conexiones.remove(id));
                return true;
            case "leido":
                enCamino.addAndGet(-m.optLong("n"));
                return true;
            case "udp_abrir":
                hilos.execute(() -> escuchar(id, m.optString("desde")));
                return true;
            case "udp_mandar": {
                byte[] datos = m.getString("d").getBytes(StandardCharsets.ISO_8859_1);
                escritor.execute(() -> mandarUdp(id, m.optString("host"), m.optInt("puerto"), datos));
                return true;
            }
            case "udp_cerrar": {
                MulticastSocket s = oidos.remove(id);
                if (s != null) s.close();
                return true;
            }
            default:
                return false;
        }
    }

    // ── TCP ─────────────────────────────────────────────────────────────────

    private void conectar(int id, Socket s, String host, int puerto, int espera) {
        try {
            InetAddress a = delLocal(host);
            s.setTcpNoDelay(true);
            s.setKeepAlive(true);
            s.connect(new InetSocketAddress(a, puerto), espera);
        } catch (IOException | RuntimeException e) {
            conexiones.remove(id);
            soltar(s);
            avisar("error", id, codigo(e));
            return;
        }
        avisar("conectado", id, null);
        byte[] b = new byte[32 * 1024];
        String falla = null;
        try {
            InputStream entrada = s.getInputStream();
            int n;
            while ((n = entrada.read(b)) > 0) {
                char[] c = new char[n + 2];
                c[0] = 1;
                c[1] = (char) id;
                for (int i = 0; i < n; i++) c[i + 2] = (char) (b[i] & 0xff);
                enCamino.addAndGet(n);
                salida.mandar(new String(c));
                while (enCamino.get() > TOPE_EN_CAMINO && !cerrada) Thread.sleep(20);
            }
        } catch (IOException e) {
            falla = codigo(e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        soltar(s);
        // Si la cerró la página, no hace falta avisarle.
        if (conexiones.remove(id) != null) avisar("cerrado", id, falla);
    }

    private void escribir(int id, byte[] datos) {
        Socket s = conexiones.get(id);
        if (s == null) return;
        try {
            s.getOutputStream().write(datos);
        } catch (IOException e) {
            // La lectura de esa conexión se entera y avisa.
            soltar(s);
        }
    }

    // ── UDP: buscar cámaras ─────────────────────────────────────────────────

    private void escuchar(int id, String desde) {
        MulticastSocket s;
        try {
            // Sin dirección propia, la que elija el sistema.
            s = desde.isEmpty() || desde.equals("0.0.0.0") ? new MulticastSocket() : new MulticastSocket(new InetSocketAddress(desde, 0));
            s.setTimeToLive(2);
            if (!desde.isEmpty() && !desde.equals("0.0.0.0")) {
                NetworkInterface placa = NetworkInterface.getByInetAddress(InetAddress.getByName(desde));
                if (placa != null) s.setNetworkInterface(placa);
            }
        } catch (IOException | RuntimeException e) {
            avisar("udp_error", id, codigo(e));
            return;
        }
        oidos.put(id, s);
        avisar("udp_listo", id, null);
        byte[] b = new byte[64 * 1024];
        while (!s.isClosed() && !cerrada) {
            try {
                DatagramPacket p = new DatagramPacket(b, b.length);
                s.receive(p);
                JSONObject m = new JSONObject();
                m.put("t", "udp").put("id", id).put("host", p.getAddress().getHostAddress()).put("puerto", p.getPort());
                m.put("d", new String(b, 0, p.getLength(), StandardCharsets.ISO_8859_1));
                salida.mandar(m.toString());
            } catch (IOException | JSONException e) {
                break;
            }
        }
        oidos.remove(id);
    }

    private void mandarUdp(int id, String host, int puerto, byte[] datos) {
        MulticastSocket s = oidos.get(id);
        if (s == null) return;
        try {
            InetAddress a = InetAddress.getByName(host);
            if (!a.isMulticastAddress()) a = delLocal(host);
            s.send(new DatagramPacket(datos, datos.length, a, puerto));
        } catch (IOException | RuntimeException e) {
            // Se pregunta varias veces: una que no sale no importa.
        }
    }

    // ── Detalles ────────────────────────────────────────────────────────────

    /** Las redes de un chip de celular también usan direcciones privadas: ahí no hay cámaras. */
    private static boolean esDeCelular(String placa) {
        return placa.startsWith("rmnet") || placa.startsWith("ccmni") || placa.startsWith("pdp") || placa.startsWith("ppp") || placa.startsWith("tun");
    }

    /** Las direcciones de esta tablet en el wifi del local. */
    static JSONArray direcciones() {
        JSONArray r = new JSONArray();
        try {
            Enumeration<NetworkInterface> placas = NetworkInterface.getNetworkInterfaces();
            while (placas != null && placas.hasMoreElements()) {
                NetworkInterface n = placas.nextElement();
                if (!n.isUp() || n.isLoopback() || esDeCelular(n.getName())) continue;
                Enumeration<InetAddress> suyas = n.getInetAddresses();
                while (suyas.hasMoreElements()) {
                    InetAddress a = suyas.nextElement();
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) r.put(new JSONObject().put("placa", n.getName()).put("ip", a.getHostAddress()));
                }
            }
        } catch (IOException | JSONException e) {
            // Sin red: la lista vacía lo dice.
        }
        return r;
    }

    private static InetAddress delLocal(String host) throws IOException {
        InetAddress a = InetAddress.getByName(host);
        if (!a.isSiteLocalAddress()) throw new IOException("EACCES");
        return a;
    }

    private static void soltar(Socket s) {
        if (s == null) return;
        try {
            s.close();
        } catch (IOException e) {
            // Ya estaba cerrado.
        }
    }

    private void avisar(String tipo, int id, String codigo) {
        try {
            JSONObject m = new JSONObject().put("t", tipo).put("id", id);
            if (codigo != null) m.put("codigo", codigo);
            salida.mandar(m.toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** ECONNREFUSED, EHOSTUNREACH…: los mismos nombres que usa Node, que es lo que espera la página. */
    private static String codigo(Throwable e) {
        if (e instanceof SocketTimeoutException) return "ETIMEDOUT";
        for (Throwable c = e; c != null; c = c.getCause()) if (c instanceof ErrnoException) return OsConstants.errnoName(((ErrnoException) c).errno);
        return "EACCES".equals(e.getMessage()) ? "EACCES" : e.getClass().getSimpleName();
    }
}
