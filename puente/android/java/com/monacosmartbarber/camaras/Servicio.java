package com.monacosmartbarber.camaras;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

/**
 * Lo que queda andando de fondo mientras la tablet sigue siendo el kiosko.
 *
 * Es un servicio en primer plano, la única manera de que Android no lo cierre. Por eso
 * tiene un aviso fijo, chico y sin sonido (desde Android 13 sólo se ve si se lo permite
 * en los ajustes; anda igual, así que no se pide). Mantiene despiertos el procesador
 * y el wifi, y tiene adentro el motor que conecta las cámaras.
 */
public final class Servicio extends Service {
    static final String ETIQUETA = "CamarasMonaco";
    private static final String CANAL = "camaras";
    private static final int AVISO = 1;
    private static Servicio vivo;

    private PowerManager.WakeLock despierto;
    private WifiManager.WifiLock wifi;
    private Motor motor;
    private String texto = "Conectando…";

    /** Null si no está andando. Sólo desde el hilo principal. */
    static Servicio vivo() {
        return vivo;
    }

    static void arrancar(Context contexto) {
        try {
            contexto.startForegroundService(new Intent(contexto, Servicio.class));
        } catch (RuntimeException e) {
            // Android 12 no deja arrancar desde el fondo a una app que no está exceptuada
            // del ahorro de batería. La pantalla de la app lo pide; ahí se arranca igual.
            Log.w(ETIQUETA, "No se pudo arrancar de fondo: " + e.getMessage());
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        vivo = this;
        NotificationChannel canal = new NotificationChannel(CANAL, getString(R.string.canal), NotificationManager.IMPORTANCE_LOW);
        canal.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(canal);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(AVISO, aviso(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        else startForeground(AVISO, aviso());

        despierto = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "monaco:camaras");
        despierto.acquire();
        WifiManager w = getApplicationContext().getSystemService(WifiManager.class);
        if (w != null) {
            wifi = w.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "monaco:camaras");
            wifi.acquire();
        }
        revisarCadaTanto();
        motor = new Motor(this);
    }

    @Override
    public int onStartCommand(Intent intento, int banderas, int id) {
        if (motor != null) motor.revisar();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        vivo = null;
        if (motor != null) motor.apagar();
        if (wifi != null && wifi.isHeld()) wifi.release();
        if (despierto != null && despierto.isHeld()) despierto.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intento) {
        return null;
    }

    Motor motor() {
        return motor;
    }

    /** Lo que dice el aviso fijo: «Rondeau: 2 cámaras en vivo». */
    void decir(String nuevo) {
        if (nuevo == null || nuevo.isEmpty() || nuevo.equals(texto)) return;
        texto = nuevo;
        getSystemService(NotificationManager.class).notify(AVISO, aviso());
    }

    private Notification aviso() {
        PendingIntent abrir = PendingIntent.getActivity(this, 0, new Intent(this, Pantalla.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CANAL)
            .setSmallIcon(R.drawable.aviso)
            .setContentTitle(getString(R.string.nombre))
            .setContentText(texto)
            .setContentIntent(abrir)
            .setOngoing(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .build();
    }

    /** Si igual lo cerraron (una tablet que limpia memoria), vuelve en el próximo cuarto de hora. */
    private void revisarCadaTanto() {
        AlarmManager alarmas = getSystemService(AlarmManager.class);
        PendingIntent volver = PendingIntent.getBroadcast(this, 0, new Intent(this, Arranque.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        alarmas.setInexactRepeating(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + AlarmManager.INTERVAL_FIFTEEN_MINUTES, AlarmManager.INTERVAL_FIFTEEN_MINUTES, volver);
    }
}
