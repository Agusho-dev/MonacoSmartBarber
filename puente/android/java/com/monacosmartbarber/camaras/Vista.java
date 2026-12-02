package com.monacosmartbarber.camaras;

import android.annotation.SuppressLint;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Una página del panel y el canal por el que habla con la app. La usan el motor (que
 * no se ve nunca) y la pantalla. Todo en el hilo principal.
 *
 * Sólo abre páginas de /puente/ de nuestro panel, y el canal se le da nada más que a
 * ellas: es lo que permite usar la red del local.
 */
abstract class Vista {
    private static final long REINTENTAR_MS = 15_000;

    final Handler hilo = new Handler(Looper.getMainLooper());
    private final Context contexto;
    private final String servidor;
    private final String pagina;
    private WebView web;
    private WebMessagePort puerto;
    private boolean sinCanal;
    private boolean cerrada;

    Vista(Context contexto, String pagina) {
        this.contexto = contexto;
        this.pagina = pagina;
        servidor = contexto.getString(R.string.servidor);
        armar();
    }

    /** La página está lista para conversar. */
    abstract void alAbrir();

    abstract void alRecibir(String tipo, JSONObject m) throws JSONException;

    /** No se pudo abrir: no hay internet o el panel no contesta. Se reintenta solo. */
    void alFallar(String por) {}

    /** El sistema cerró el proceso de la página. */
    void alPerderla() {}

    final WebView web() {
        return web;
    }

    final boolean abierta() {
        return puerto != null;
    }

    final void cerrar() {
        cerrada = true;
        hilo.removeCallbacksAndMessages(null);
        desarmar();
    }

    /** Desde cero: se colgó, o el sistema la cerró. */
    final void empezarDeNuevo() {
        desarmar();
        armar();
    }

    final void cargar() {
        hilo.removeCallbacks(reintento);
        if (web != null && !cerrada) web.loadUrl(servidor + "/puente/" + pagina);
    }

    final void mandar(String mensaje) {
        if (puerto == null) return;
        try {
            puerto.postMessage(new WebMessage(mensaje));
        } catch (IllegalStateException e) {
            // La página se está yendo.
        }
    }

    private final Runnable reintento = this::cargar;

    @SuppressLint("SetJavaScriptEnabled")
    private void armar() {
        if (cerrada) return;
        web = new WebView(contexto);
        web.setBackgroundColor(0xff000000);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings a = web.getSettings();
        a.setJavaScriptEnabled(true);
        a.setDomStorageEnabled(true);
        a.setMediaPlaybackRequiresUserGesture(false);
        a.setAllowFileAccess(false);
        a.setAllowContentAccess(false);
        a.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        a.setUserAgentString(a.getUserAgentString() + " MonacoCamaras/" + version(contexto));
        // El proceso que la dibuja no pierde prioridad por no estar a la vista.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setWebViewClient(new Cliente());
        cargar();
    }

    private void desarmar() {
        cortar();
        if (web == null) return;
        if (web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        web = null;
    }

    private void cortar() {
        if (puerto == null) return;
        try {
            puerto.close();
        } catch (IllegalStateException e) {
            // Ya estaba cerrado.
        }
        puerto = null;
    }

    private void abrirCanal() {
        cortar();
        WebMessagePort[] p = web.createWebMessageChannel();
        puerto = p[0];
        puerto.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort de, WebMessage m) {
                try {
                    JSONObject o = new JSONObject(m.getData());
                    alRecibir(o.getString("t"), o);
                } catch (JSONException e) {
                    Log.w(Servicio.ETIQUETA, "Mensaje raro de la página: " + e.getMessage());
                }
            }
        });
        // Con el destino puesto: si la página fuera otra, no recibe el canal.
        web.postWebMessage(new WebMessage("canal", new WebMessagePort[] {p[1]}), Uri.parse(servidor));
        alAbrir();
    }

    private boolean esNuestra(String url) {
        return url != null && url.startsWith(servidor + "/puente/");
    }

    private void fallo(String por) {
        Log.w(Servicio.ETIQUETA, "No se pudo abrir " + pagina + ": " + por);
        cortar();
        sinCanal = false;
        if (web != null) web.loadDataWithBaseURL(null, contexto.getString(R.string.pagina_sin_internet), "text/html", "utf-8", null);
        hilo.removeCallbacks(reintento);
        hilo.postDelayed(reintento, REINTENTAR_MS);
        alFallar(por);
    }

    private final class Cliente extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest p) {
            return !esNuestra(p.getUrl().toString());
        }

        @Override
        public void onPageStarted(WebView v, String url, android.graphics.Bitmap b) {
            sinCanal = true;
        }

        @Override
        public void onPageFinished(WebView v, String url) {
            // Puede avisar dos veces por la misma página: el segundo canal dejaría colgado al primero.
            if (!sinCanal || !esNuestra(url)) return;
            sinCanal = false;
            abrirCanal();
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest p, WebResourceError e) {
            if (importa(p)) fallo(e.getDescription().toString());
        }

        @Override
        public void onReceivedHttpError(WebView v, WebResourceRequest p, WebResourceResponse r) {
            if (importa(p)) fallo("el panel contestó " + r.getStatusCode());
        }

        /** La página o su programa: sin cualquiera de los dos no hay nada. */
        private boolean importa(WebResourceRequest p) {
            return p.isForMainFrame() || (esNuestra(p.getUrl().toString()) && p.getUrl().getPath().endsWith(".js"));
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            Log.w(Servicio.ETIQUETA, "Se cerró " + pagina + (d.didCrash() ? " (se rompió)" : " (faltó memoria)") + ": se abre de nuevo.");
            alPerderla();
            desarmar();
            hilo.postDelayed(Vista.this::armar, 2000);
            return true;
        }
    }

    static boolean exceptuada(Context c) {
        return c.getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(c.getPackageName());
    }

    static String version(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    /** «Lenovo TB-X606F». */
    static String modelo() {
        String marca = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
        String m = Build.MODEL == null ? "Tablet" : Build.MODEL;
        if (marca.isEmpty() || m.toLowerCase().startsWith(marca.toLowerCase())) return m;
        return Character.toUpperCase(marca.charAt(0)) + marca.substring(1) + " " + m;
    }
}
