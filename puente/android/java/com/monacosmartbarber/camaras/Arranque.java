package com.monacosmartbarber.camaras;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Arranca solo cuando se prende la tablet, cuando se actualiza la app y cada tanto, por las dudas. */
public final class Arranque extends BroadcastReceiver {
    @Override
    public void onReceive(Context contexto, Intent intento) {
        Servicio.arrancar(contexto);
    }
}
