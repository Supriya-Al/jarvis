package com.jarvis.assistant.jarvis_mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

/** Notification "Mic OFF" / "Mic ON" — toggles listening only; service stays running. */
class JarvisFgToggleMicReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val svc = Intent(context, JarvisForegroundService::class.java).apply {
            action = JarvisForegroundService.ACTION_TOGGLE_MIC
        }
        try {
            if (JarvisForegroundService.running) {
                context.startService(svc)
            } else {
                svc.action = JarvisForegroundService.ACTION_START
                svc.putExtra(JarvisForegroundService.EXTRA_MIC_ON, true)
                ContextCompat.startForegroundService(context, svc)
            }
        } catch (_: Exception) {
            /* ignore */
        }
    }
}
