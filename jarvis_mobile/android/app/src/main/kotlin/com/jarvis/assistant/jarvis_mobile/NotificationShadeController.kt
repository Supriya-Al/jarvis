package com.jarvis.assistant.jarvis_mobile

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper

/**
 * Collapses the system notification shade (status bar panel).
 * Uses accessibility when enabled; falls back to CLOSE_SYSTEM_DIALOGS.
 */
object NotificationShadeController {

    private val handler = Handler(Looper.getMainLooper())
    private val collapseDelaysMs = longArrayOf(0L, 60L, 180L, 400L)

    fun collapseOnForeground(context: Context) {
        val app = context.applicationContext
        collapseDelaysMs.forEach { delay ->
            handler.postDelayed({ collapseOnce(app) }, delay)
        }
    }

    fun collapseOnce(context: Context) {
        if (JarvisAccessibilityHelper.isEnabled(context)) {
            JarvisAccessibilityService.dismissNotificationShade()
        }
        try {
            @Suppress("DEPRECATION")
            context.sendBroadcast(
                Intent(Intent.ACTION_CLOSE_SYSTEM_DIALOGS).apply {
                    addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
                }
            )
        } catch (_: Exception) {
        }
    }
}
