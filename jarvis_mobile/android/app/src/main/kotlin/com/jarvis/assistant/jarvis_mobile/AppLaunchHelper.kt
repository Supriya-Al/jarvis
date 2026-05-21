package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.util.Log
import kotlin.math.abs

/**
 * Launch apps from background (foreground service) via MainActivity relay first (OxygenOS-friendly).
 */
object AppLaunchHelper {

    private const val TAG = "AppLaunchHelper"

    const val EXTRA_LAUNCH_PACKAGE = "com.jarvis.assistant.LAUNCH_PACKAGE"

    enum class BackgroundLaunchMethod {
        NONE,
        MAIN_RELAY,
        TRAMPOLINE_PENDING,
        TRAMPOLINE_DIRECT
    }

    data class BackgroundLaunchResult(
        val method: BackgroundLaunchMethod,
        val dispatched: Boolean
    )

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
        if (context is Activity) {
            return launchPackageDirect(context, packageName)
        }
        return launchAppFromBackground(context, packageName).dispatched
    }

    /**
     * Background bell mic: relay-first (best on OxygenOS), then trampoline fallbacks.
     */
    fun launchAppFromBackground(context: Context, packageName: String): BackgroundLaunchResult {
        if (!isInstalled(context.packageManager, packageName)) {
            return BackgroundLaunchResult(BackgroundLaunchMethod.NONE, false)
        }
        val appContext = context.applicationContext

        if (launchViaMainActivityRelay(appContext, packageName)) {
            Log.i(TAG, "launch dispatched via MAIN_RELAY pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.MAIN_RELAY, true)
        }
        if (launchViaPendingTrampoline(appContext, packageName)) {
            Log.i(TAG, "launch dispatched via TRAMPOLINE_PENDING pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.TRAMPOLINE_PENDING, true)
        }
        if (launchViaTrampolineStart(appContext, packageName)) {
            Log.i(TAG, "launch dispatched via TRAMPOLINE_DIRECT pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.TRAMPOLINE_DIRECT, true)
        }
        Log.w(TAG, "all background launch paths failed pkg=$packageName")
        return BackgroundLaunchResult(BackgroundLaunchMethod.NONE, false)
    }

    /** Unique request code per package — never use low IDs (they collided with Stop/Mic PI). */
    fun pendingIntentRequestForPackage(packageName: String): Int {
        return 0x710000 + abs(packageName.hashCode() % 0x0FFF0)
    }

    fun pendingIntentForOpenApp(context: Context, packageName: String): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            )
            putExtra(EXTRA_LAUNCH_PACKAGE, packageName)
            data = Uri.parse("jarvis://open/${Uri.encode(packageName)}")
        }
        return PendingIntent.getActivity(
            context,
            pendingIntentRequestForPackage(packageName),
            intent,
            PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun launchViaMainActivityRelay(context: Context, packageName: String): Boolean {
        val intent = Intent(context, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            )
            putExtra(EXTRA_LAUNCH_PACKAGE, packageName)
        }
        return sendLaunchPendingIntent(context, intent, packageName.hashCode() xor 0x7a11)
    }

    private fun launchViaPendingTrampoline(context: Context, packageName: String): Boolean {
        val intent = Intent(context, LaunchTrampolineActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
            )
            putExtra(LaunchTrampolineActivity.EXTRA_PACKAGE, packageName)
        }
        return sendLaunchPendingIntent(context, intent, packageName.hashCode())
    }

    private fun launchViaTrampolineStart(context: Context, packageName: String): Boolean {
        val intent = Intent(context, LaunchTrampolineActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_NO_ANIMATION
            )
            putExtra(LaunchTrampolineActivity.EXTRA_PACKAGE, packageName)
        }
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val opts = ActivityOptions.makeBasic()
                opts.pendingIntentBackgroundActivityStartMode =
                    ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                context.startActivity(intent, opts.toBundle())
            } else {
                context.startActivity(intent)
            }
            true
        } catch (e: Exception) {
            Log.w(TAG, "trampoline direct start failed: ${e.message}")
            false
        }
    }

    private fun sendLaunchPendingIntent(context: Context, intent: Intent, requestCode: Int): Boolean {
        return try {
            val pi = PendingIntent.getActivity(
                context,
                requestCode and 0xffff,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val opts = ActivityOptions.makeBasic()
                opts.pendingIntentBackgroundActivityStartMode =
                    ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                pi.send(null, 0, null, null, null, null, opts.toBundle())
            } else {
                pi.send()
            }
            true
        } catch (e: Exception) {
            Log.w(TAG, "PendingIntent send failed: ${e.message}")
            false
        }
    }

    fun launchPackageDirect(context: Context, packageName: String): Boolean {
        val pm = context.packageManager
        val launch = buildLaunchIntent(pm, packageName) ?: return false
        launch.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
        )
        return try {
            context.startActivity(launch)
            true
        } catch (e: Exception) {
            Log.w(TAG, "launchPackageDirect failed: ${e.message}")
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
        if (context is Activity) {
            return try {
                context.startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }
        val trampoline = Intent(context.applicationContext, LaunchTrampolineActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS)
            putExtra(LaunchTrampolineActivity.EXTRA_FORWARD_INTENT, intent)
        }
        return sendLaunchPendingIntent(context.applicationContext, trampoline, phone.hashCode())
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
