package com.jarvis.assistant.jarvis_mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Notification "Stop JARVIS" — fully stops foreground service and removes notification. */
class JarvisFgStopReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        JarvisForegroundService.stopCompletely(context)
    }
}
