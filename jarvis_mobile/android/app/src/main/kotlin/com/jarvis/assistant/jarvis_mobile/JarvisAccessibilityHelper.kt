package com.jarvis.assistant.jarvis_mobile

import android.app.AppOpsManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Process
import android.provider.Settings
import android.text.TextUtils

object JarvisAccessibilityHelper {

    const val RESTRICTED_SETTINGS_OP = "android:access_restricted_settings"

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

    /** False when Android 13+ blocks sideloaded APK from using Accessibility until user allows it. */
    fun isRestrictedSettingsAllowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
            ?: return true
        val mode = appOps.unsafeCheckOpNoThrow(
            RESTRICTED_SETTINGS_OP,
            Process.myUid(),
            context.packageName
        )
        return mode == AppOpsManager.MODE_ALLOWED
    }

    fun setupHint(context: Context): String {
        if (isEnabled(context)) return "JARVIS accessibility is ON."
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isRestrictedSettingsAllowed(context)) {
            return "APK install: open App info (opened for you) → ⋮ menu → Allow restricted settings → Allow. " +
                "Then Settings → Accessibility → Downloaded apps → JARVIS → ON."
        }
        return "Settings → Accessibility → Downloaded apps → JARVIS → ON."
    }

    /** Opens App info first when restricted; otherwise Accessibility list. */
    fun openSetup(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isRestrictedSettingsAllowed(context)) {
            openAppInfo(context)
            return
        }
        openAccessibilityList(context)
    }

    fun openAppInfo(context: Context) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:${context.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    fun openAccessibilityList(context: Context) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    /** @deprecated Use [openSetup] */
    fun openSettings(context: Context) = openSetup(context)

    fun collapseNotificationShade(context: Context) {
        NotificationShadeController.collapseOnForeground(context)
    }
}
