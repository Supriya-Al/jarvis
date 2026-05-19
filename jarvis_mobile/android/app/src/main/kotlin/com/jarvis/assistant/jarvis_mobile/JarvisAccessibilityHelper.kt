package com.jarvis.assistant.jarvis_mobile

import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.text.TextUtils

object JarvisAccessibilityHelper {
    fun isEnabled(context: Context): Boolean {
        val enabled = Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ) ?: return false
        val service = "${context.packageName}/${JarvisAccessibilityService::class.java.name}"
        val colonService = "${context.packageName}/${JarvisAccessibilityService::class.java.canonicalName}"
        return TextUtils.SimpleStringSplitter(':').let { splitter ->
            splitter.setString(enabled)
            var found = false
            while (splitter.hasNext()) {
                val s = splitter.next()
                if (s.equals(service, ignoreCase = true) || s.equals(colonService, ignoreCase = true)) {
                    found = true
                    break
                }
            }
            found
        }
    }

    fun openSettings(context: Context) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }
}
