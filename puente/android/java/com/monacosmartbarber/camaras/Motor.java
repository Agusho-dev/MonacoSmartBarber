package com.monacosmartbarber.camaras;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * La página que conecta las cámaras (puente/src/tablet/motor.mts). NUNCA se muestra en
 * pantalla: una página que se mostró y se guardó, Android la frena al instante y la
 * congela a los cinco minutos; a una que nunca tuvo ventana la trata como activa
 * (medido, con la pantalla apagada). Para mirar cómo está hay otra: Pantalla.
 */
final class Motor extends Vista {
    /** Da señales cada medio minuto. Si calla esto, se colgó. */
    private static final long CALLADO_MS = 4 * 60_000;
    private static final long VIGILAR_MS = 60_000;

    private final Servicio servicio;
    private final SharedPreferences guardado;
    private final ConnectivityManager.NetworkCallback cambioLaRed = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onLinkPropertiesChanged(Network n, LinkProperties p) {
            hilo.post(() -> avisarRed(false));
        }

        @Override
        public void onAvailable(Network n) {
            hilo.post(() -> avisarRed(true));
        }

        @Override
        public void onLost(Network n) {
            hilo.post(() -> avisarRed(false));
        }
    };
    private Red red;
    private String estado;
    private long ultimaSenal = SystemClock.elapsedRealtime();

    Motor(Servicio servicio) {
        super(servicio.getApplicationContext(), "tablet.html");
        this.servicio = servicio;
        guardado = servicio.getSharedPreferences("camaras", Context.MODE_PRIVATE);
        servicio.getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(cambioLaRed);
        hilo.postDelayed(vigia, VIGILAR_MS);
    }

    private final Runnable vigia = new Runnable() {
        @Override
        public void run() {
            revisar();
            hilo.postDelayed(this, VIGILAR_MS);
        }
    };

    void apagar() {
        servicio.getSystemService(ConnectivityManager.class).unregisterNetworkCallback(cambioLaRed);
        soltarRed();
        cerrar();
    }

    /** Cada minuto, y cuando se abre la app. */
    void revisar() {
        contarAjustes();
        if (SystemClock.elapsedRealtime() - ultimaSenal < CALLADO_MS) return;
        Log.w(Servicio.ETIQUETA, "El motor no da señales: se empieza de nuevo.");
        ultimaSenal = SystemClock.elapsedRealtime();
        soltarRed();
        empezarDeNuevo();
    }

    /** Lo último que contó de sí mismo, para la pantalla. Null si todavía no. */
    String estado() {
        return estado;
    }

    @Override
    void alAbrir() {
        ultimaSenal = SystemClock.elapsedRealtime();
        soltarRed();
        red = new Red(m -> hilo.post(() -> mandar(m)));
        try {
            String config = guardado.getString("config", null);
            mandar(new JSONObject()
                .put("t", "hola")
                .put("app", version(servicio))
                .put("equipo", modelo())
                .put("android", "Android " + Build.VERSION.RELEASE)
                .put("exceptuada", exceptuada(servicio))
                .put("config", config == null ? JSONObject.NULL : config)
                .put("red", Red.direcciones())
                .toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    void alRecibir(String tipo, JSONObject m) throws JSONException {
        ultimaSenal = SystemClock.elapsedRealtime();
        if (red != null && red.pedir(tipo, m)) return;
        switch (tipo) {
            case "senal":
                break;
            case "guardar":
                // Con commit: si se corta la luz enseguida, la tablet sigue vinculada.
                if (m.isNull("config")) guardado.edit().remove("config").commit();
                else guardado.edit().putString("config", m.getString("config")).commit();
                break;
            case "estado":
                estado = m.toString();
                servicio.decir(m.optString("resumen"));
                Pantalla.contar(estado);
                break;
            default:
                Log.w(Servicio.ETIQUETA, "El motor pidió algo que esta versión no sabe: " + tipo);
        }
    }

    @Override
    void alFallar(String por) {
        // No es que se colgó: la página ni se abrió, y eso ya se reintenta solo.
        ultimaSenal = SystemClock.elapsedRealtime();
        soltarRed();
        estado = null;
        servicio.decir(servicio.getString(R.string.sin_internet));
    }

    @Override
    void alPerderla() {
        soltarRed();
        estado = null;
    }

    /** Si le sacaron el permiso de trabajar siempre, el panel tiene que poder decirlo. */
    private void contarAjustes() {
        if (!abierta()) return;
        try {
            mandar(new JSONObject().put("t", "ajustes").put("exceptuada", exceptuada(servicio)).toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private void avisarRed(boolean volvio) {
        if (!abierta()) {
            if (volvio) cargar();
            return;
        }
        try {
            mandar(new JSONObject().put("t", "red").put("red", Red.direcciones()).toString());
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private void soltarRed() {
        if (red != null) red.cerrar();
        red = null;
    }
}
