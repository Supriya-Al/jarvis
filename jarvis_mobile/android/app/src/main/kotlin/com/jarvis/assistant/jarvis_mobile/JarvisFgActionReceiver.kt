package com.jarvis.assistant.jarvis_mobile

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

/**
 * Notification action buttons (Close / Mic) — BroadcastReceiver works reliably on OxygenOS
 * where PendingIntent.getService often does nothing from the shade.
 */
class JarvisFgActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val svc = Intent(context, JarvisForegroundService::class.java).apply { this.action = action }
        when (action) {
            JarvisForegroundService.ACTION_STOP -> {
                try {
                    context.startService(svc)
                } catch (_: Exception) {
                    forceStop(context)
                }
            }
            JarvisForegroundService.ACTION_TOGGLE_MIC -> {
                try {
                    if (JarvisForegroundService.running) {
                        context.startService(svc)
                    } else {
                        svc.putExtra(JarvisForegroundService.EXTRA_MIC_ON, true)
                        svc.action = JarvisForegroundService.ACTION_START
                        ContextCompat.startForegroundService(context, svc)
                    }
                } catch (_: Exception) {
                    /* ignore */
                }
            }
        }
    }

    private fun forceStop(context: Context) {
        JarvisForegroundService.running = false
        JarvisForegroundService.micEnabled = false
        context.stopService(Intent(context, JarvisForegroundService::class.java))
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.cancel(JarvisForegroundService.NOTIF_ID)
        JarvisEventBridge.send("stopped")
    }
}
