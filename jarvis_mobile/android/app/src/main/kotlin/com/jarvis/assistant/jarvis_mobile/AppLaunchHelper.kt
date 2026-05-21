package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri

/**
 * Launch apps from background (foreground service) via a transparent trampoline activity.
 * Direct startActivity from Service is blocked on many Android 10+ devices (BAL).
 */
object AppLaunchHelper {

    private val knownPackages = mapOf(
        "youtube" to listOf("com.google.android.youtube"),
        "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b"),
        "chrome" to listOf("com.android.chrome", "com.chrome.beta"),
        "google chrome" to listOf("com.android.chrome"),
        "gmail" to listOf("com.google.android.gm"),
        "maps" to listOf("com.google.android.apps.maps"),
        "google maps" to listOf("com.google.android.apps.maps"),
        "settings" to listOf("com.android.settings"),
        "play store" to listOf("com.android.vending"),
        "playstore" to listOf("com.android.vending"),
        "instagram" to listOf("com.instagram.android"),
        "facebook" to listOf("com.facebook.katana"),
        "netflix" to listOf("com.netflix.mediaclient"),
        "spotify" to listOf("com.spotify.music"),
        "flipkart" to listOf("com.flipkart.android"),
        "amazon" to listOf("in.amazon.mShop.android.shopping", "com.amazon.mShop.android.shopping"),
        "telegram" to listOf("org.telegram.messenger"),
        "snapchat" to listOf("com.snapchat.android"),
        "truecaller" to listOf("com.truecaller"),
        "phone" to listOf("com.google.android.dialer", "com.android.dialer", "com.samsung.android.dialer"),
        "dialer" to listOf("com.google.android.dialer", "com.android.dialer"),
        "contacts" to listOf("com.google.android.contacts", "com.android.contacts"),
        "camera" to listOf("com.google.android.GoogleCamera", "com.android.camera2"),
        "photos" to listOf("com.google.android.apps.photos"),
        "gallery" to listOf("com.google.android.apps.photos"),
    )

    fun resolvePackage(pm: PackageManager, target: String): String? {
        val key = target.lowercase().trim()
        knownPackages[key]?.forEach { pkg ->
            if (isInstalled(pm, pkg)) return pkg
        }
        for ((alias, pkgs) in knownPackages) {
            if (key == alias || key.startsWith(alias) || alias.startsWith(key)) {
                for (pkg in pkgs) {
                    if (isInstalled(pm, pkg)) return pkg
                }
            }
        }
        return InstalledAppFinder.find(pm, target)?.packageName
    }

    fun launchApp(context: Context, packageName: String): Boolean {
        if (!isInstalled(context.packageManager, packageName)) return false
        val appContext = context.applicationContext
        return if (context is Activity) {
            launchPackageDirect(context, packageName) ||
                launchViaTrampoline(appContext, packageName)
        } else {
            launchViaTrampoline(appContext, packageName)
        }
    }

    fun launchViaTrampoline(context: Context, packageName: String): Boolean {
        return try {
            val trampoline = Intent(context, LaunchTrampolineActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_NO_ANIMATION
                )
                putExtra(LaunchTrampolineActivity.EXTRA_PACKAGE, packageName)
            }
            context.startActivity(trampoline)
            true
        } catch (_: Exception) {
            false
        }
    }

    /** Called from LaunchTrampolineActivity on the UI thread (foreground). */
    fun launchPackageDirect(context: Context, packageName: String): Boolean {
        val pm = context.packageManager
        val launch = buildLaunchIntent(pm, packageName) ?: return false
        launch.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
        )
        return try {
            context.startActivity(launch)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun launchDialOrCall(context: Context, phone: String): Boolean {
        val uri = Uri.parse("tel:${phone.replace(Regex("[^+0-9]"), "")}")
        val canCall = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.CALL_PHONE
        ) == PackageManager.PERMISSION_GRANTED
        val action = if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
        val intent = Intent(action, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            if (context is Activity) {
                context.startActivity(intent)
            } else {
                launchViaTrampolineForIntent(context.applicationContext, intent)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun launchViaTrampolineForIntent(context: Context, target: Intent): Boolean {
        return try {
            val trampoline = Intent(context, LaunchTrampolineActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
                putExtra(LaunchTrampolineActivity.EXTRA_FORWARD_INTENT, target)
            }
            context.startActivity(trampoline)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun buildLaunchIntent(pm: PackageManager, packageName: String): Intent? {
        pm.getLaunchIntentForPackage(packageName)?.let { return it }
        return Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_LAUNCHER)
            setPackage(packageName)
        }
    }

    private fun isInstalled(pm: PackageManager, packageName: String): Boolean {
        return try {
            pm.getPackageInfo(packageName, 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
    }
}
