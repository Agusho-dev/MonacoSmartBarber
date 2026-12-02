package com.monacosmartbarber.camaras;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Log;
import android.widget.FrameLayout;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Lo que se ve al abrir la app: vincular la tablet la primera vez y, después, cómo
 * está todo. Es una página aparte (tablet-pantalla.html); el trabajo lo hace el motor,
 * que sigue andando cuando esto se cierra.
 */
public final class Pantalla extends Activity {
    private static Pantalla abierta;

    private Vista vista;
    private String codigo;

    /** El motor contó algo: si la pantalla está abierta, que lo muestre. */
    static void contar(String estado) {
        if (abierta != null && abierta.vista != null) abierta.vista.mandar(estado);
    }

    @Override
    protected void onCreate(Bundle guardado) {
        super.onCreate(guardado);
        abierta = this;
        leer(getIntent());
        FrameLayout marco = new FrameLayout(this);
        marco.setBackgroundColor(0xff000000);
        marco.setFitsSystemWindows(true);
        setContentView(marco);
        Servicio.arrancar(this);
        vista = new Vista(this, "tablet-pantalla.html") {
            @Override
            void alAbrir() {
                contarTodo();
            }

            @Override
            void alRecibir(String tipo, JSONObject m) throws JSONException {
                atender(tipo, m);
            }
        };
        marco.addView(vista.web(), new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        leer(i);
        contarTodo();
    }

    @Override
    protected void onResume() {
        super.onResume();
        Servicio.arrancar(this);
        // Al volver de los ajustes puede haber cambiado el permiso de batería.
        contarTodo();
    }

    @Override
    protected void onDestroy() {
        if (abierta == this) abierta = null;
        vista.cerrar();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        finish();
    }

    /** monacocamaras://vincular/ABCDEFGH */
    private void leer(Intent i) {
        Uri u = i == null ? null : i.getData();
        if (u == null || !"monacocamaras".equals(u.getScheme()) || u.getLastPathSegment() == null) return;
        if (u.getLastPathSegment().matches("[A-Za-z0-9-]{4,12}")) codigo = u.getLastPathSegment();
        i.setData(null);
    }

    private void contarTodo() {
        if (vista == null || !vista.abierta()) return;
        try {
            vista.mandar(new JSONObject().put("t", "app").put("version", Vista.version(this)).put("equipo", Vista.modelo()).put("exceptuada", Vista.exceptuada(this)).put("codigo", codigo == null ? JSONObject.NULL : codigo).toString());
            codigo = null;
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        Servicio s = Servicio.vivo();
        if (s != null && s.motor() != null && s.motor().estado() != null) vista.mandar(s.motor().estado());
    }

    private void atender(String tipo, JSONObject m) throws JSONException {
        switch (tipo) {
            case "vincular":
            case "desvincular": {
                // Del motor: es quien tiene la red y guarda la vinculación.
                Servicio s = Servicio.vivo();
                if (s != null && s.motor() != null) s.motor().mandar(m.toString());
                break;
            }
            case "bateria":
                pedirExcepcion();
                break;
            case "web":
                // En el navegador de la tablet: bajar una versión nueva de esta app.
                if (m.getString("ruta").startsWith("/puente/")) abrirEnElNavegador(getString(R.string.servidor) + m.getString("ruta"));
                break;
            case "listo":
                finish();
                break;
            default:
                break;
        }
    }

    private void abrirEnElNavegador(String direccion) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(direccion)));
        } catch (ActivityNotFoundException e) {
            Log.w(Servicio.ETIQUETA, "Esta tablet no tiene navegador.");
        }
    }

    @SuppressLint("BatteryLife")
    private void pedirExcepcion() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException e) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }
}
