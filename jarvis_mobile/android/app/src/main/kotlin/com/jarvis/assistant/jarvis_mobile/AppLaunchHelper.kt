package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.app.ActivityOptions
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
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
        ACCESSIBILITY,
        HOST_RELAY,
        PENDING_RELAY,
        TASKER,
        OPEN_RELAY,
        MAIN_RELAY,
        TRAMPOLINE_PENDING,
        TRAMPOLINE_DIRECT
    }

    data class BackgroundLaunchResult(
        val method: BackgroundLaunchMethod,
        val dispatched: Boolean,
        /** True when launch is expected to appear without tapping the notification. */
        val directStart: Boolean = false,
        val usedAccessibility: Boolean = false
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
        "instagram" to listOf("com.instagram.android", "com.instagram.lite"),
        "insta" to listOf("com.instagram.android", "com.instagram.lite"),
        "gpay" to listOf("com.google.android.apps.nbu.paisa.user"),
        "google pay" to listOf("com.google.android.apps.nbu.paisa.user"),
        "googlepay" to listOf("com.google.android.apps.nbu.paisa.user"),
        "tez" to listOf("com.google.android.apps.nbu.paisa.user"),
        "phonepe" to listOf("com.phonepe.app"),
        "paytm" to listOf("net.one97.paytm"),
        "jio hotstar" to listOf(
            "in.startv.hotstar",
            "com.disney.disneyplus",
            "com.jio.media.ondemand"
        ),
        "jiohotstar" to listOf(
            "in.startv.hotstar",
            "com.disney.disneyplus",
            "com.jio.media.ondemand"
        ),
        "hotstar" to listOf(
            "in.startv.hotstar",
            "com.disney.disneyplus",
            "com.jio.media.ondemand"
        ),
        "jio cinema" to listOf("com.jio.media.ondemand"),
        "jiocinema" to listOf("com.jio.media.ondemand"),
        "disney hotstar" to listOf("in.startv.hotstar", "com.disney.disneyplus"),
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
        resolveFromAliasList(pm, knownPackages[key])?.let { return it }

        // Longest alias first — avoids "jio hotstar" matching a shorter "jio*" wrong app via fuzzy finder.
        val aliasHits = knownPackages.entries
            .filter { (alias, _) -> aliasMatches(key, alias) }
            .sortedByDescending { it.key.length }
        for ((_, pkgs) in aliasHits) {
            resolveFromAliasList(pm, pkgs)?.let { return it }
        }

        return InstalledAppFinder.find(pm, target)?.packageName
    }

    private fun aliasMatches(key: String, alias: String): Boolean {
        if (key == alias) return true
        if (alias.length >= 5 && key.contains(alias)) return true
        if (key.length >= 5 && alias.contains(key)) return true
        return false
    }

    private fun resolveFromAliasList(pm: PackageManager, pkgs: List<String>?): String? {
        if (pkgs == null) return null
        for (pkg in pkgs) {
            if (isInstalled(pm, pkg)) return pkg
        }
        return null
    }

    fun launchApp(context: Context, packageName: String): Boolean {
        if (!isInstalled(context.packageManager, packageName)) return false
        if (context is Activity) {
            return launchPackageDirect(context, packageName)
        }
        return launchAppFromBackground(context, packageName).dispatched
    }

    /**
     * Background bell mic: direct startActivity from FGS first (OxygenOS blocks PendingIntent-only).
     */
    fun launchAppFromBackground(context: Context, packageName: String): BackgroundLaunchResult {
        if (!isInstalled(context.packageManager, packageName)) {
            return BackgroundLaunchResult(BackgroundLaunchMethod.NONE, false)
        }
        val appContext = context.applicationContext

        if (tryAccessibilityLaunch(appContext, packageName)) {
            Log.i(TAG, "auto launch ACCESSIBILITY pkg=$packageName")
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                launchViaOpenAppRelayDirect(context, packageName)
            }, 350)
            return BackgroundLaunchResult(
                BackgroundLaunchMethod.ACCESSIBILITY,
                dispatched = true,
                directStart = true,
                usedAccessibility = true
            )
        }

        if (launchViaOpenAppRelayDirect(context, packageName)) {
            Log.i(TAG, "auto launch OPEN_RELAY direct pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.OPEN_RELAY, true, directStart = true)
        }

        BackgroundLaunchHostActivity.ensureRunning(context)
        if (BackgroundLaunchHostActivity.instance != null &&
            BackgroundLaunchHostActivity.launchPackage(context, packageName)
        ) {
            Log.i(TAG, "auto launch HOST_RELAY pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.HOST_RELAY, true, directStart = true)
        }

        if (fireOpenRelayPending(appContext, packageName)) {
            Log.i(TAG, "auto launch PENDING_RELAY pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.PENDING_RELAY, true, directStart = true)
        }

        if (launchViaTasker(appContext, packageName)) {
            Log.i(TAG, "auto launch TASKER pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.TASKER, true, directStart = true)
        }
        if (launchViaTrampolineDirect(context, packageName)) {
            Log.i(TAG, "auto launch TRAMPOLINE direct pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.TRAMPOLINE_DIRECT, true, directStart = false)
        }
        if (launchViaMainActivityRelayDirect(context, packageName)) {
            Log.i(TAG, "auto launch MAIN_RELAY direct pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.MAIN_RELAY, true, directStart = false)
        }
        if (launchViaMainActivityRelayPending(appContext, packageName)) {
            Log.i(TAG, "launch pending MAIN_RELAY pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.MAIN_RELAY, true, directStart = false)
        }
        if (launchViaPendingTrampoline(appContext, packageName)) {
            Log.i(TAG, "launch pending TRAMPOLINE pkg=$packageName")
            return BackgroundLaunchResult(BackgroundLaunchMethod.TRAMPOLINE_PENDING, true, directStart = false)
        }
        Log.w(TAG, "all background launch paths failed pkg=$packageName")
        return BackgroundLaunchResult(BackgroundLaunchMethod.NONE, false)
    }

    /** Programmatically trigger the same path as tapping "Open app" on the notification. */
    fun fireOpenRelayPending(context: Context, packageName: String): Boolean {
        return try {
            val pi = pendingIntentForOpenApp(context.applicationContext, packageName)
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
            Log.w(TAG, "fireOpenRelayPending failed: ${e.message}")
            false
        }
    }

    private fun tryAccessibilityLaunch(appContext: Context, packageName: String): Boolean {
        if (!JarvisAccessibilityHelper.isEnabled(appContext)) return false
        val ok = JarvisAccessibilityService.launchPackage(packageName, 2400L)
        if (!ok) Log.w(TAG, "accessibility launch failed pkg=$packageName")
        return ok
    }

    private fun launchViaTasker(context: Context, packageName: String): Boolean {
        if (!TaskerBridge.isTaskerInstalled(context.packageManager)) return false
        return TaskerBridge.runTask(
            context,
            "Jarvis_Open_App",
            mapOf("package" to packageName, "app" to packageName)
        )
    }

    private fun balOptions(): Bundle? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return null
        val opts = ActivityOptions.makeBasic()
        opts.pendingIntentBackgroundActivityStartMode =
            ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
        return opts.toBundle()
    }

    private fun startActivityFromBackground(context: Context, intent: Intent): Boolean {
        return try {
            val opts = balOptions()
            if (opts != null) {
                context.startActivity(intent, opts)
            } else {
                context.startActivity(intent)
            }
            true
        } catch (e: Exception) {
            Log.w(TAG, "startActivityFromBackground failed: ${e.message}")
            false
        }
    }

    /** Fast path: tiny relay activity (no Flutter) — best on OxygenOS/OnePlus. */
    private fun launchViaOpenAppRelayDirect(context: Context, packageName: String): Boolean {
        val intent = Intent(context.applicationContext, OpenAppRelayActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                    Intent.FLAG_ACTIVITY_NO_ANIMATION
            )
            putExtra(EXTRA_LAUNCH_PACKAGE, packageName)
            data = Uri.parse("jarvis://relay/${Uri.encode(packageName)}")
        }
        return startActivityFromBackground(context, intent)
    }

    fun launchViaMainActivityRelayDirect(context: Context, packageName: String): Boolean {
        val intent = Intent(context.applicationContext, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                    Intent.FLAG_ACTIVITY_NO_ANIMATION
            )
            putExtra(EXTRA_LAUNCH_PACKAGE, packageName)
            data = Uri.parse("jarvis://open/${Uri.encode(packageName)}")
        }
        return startActivityFromBackground(context, intent)
    }

    private fun launchViaTrampolineDirect(context: Context, packageName: String): Boolean {
        val intent = Intent(context.applicationContext, LaunchTrampolineActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS or
                    Intent.FLAG_ACTIVITY_NO_ANIMATION
            )
            putExtra(LaunchTrampolineActivity.EXTRA_PACKAGE, packageName)
        }
        return startActivityFromBackground(context, intent)
    }

    private fun launchViaMainActivityRelayPending(context: Context, packageName: String): Boolean {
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

    /** Unique request code per package — never use low IDs (they collided with Stop/Mic PI). */
    fun pendingIntentRequestForPackage(packageName: String): Int {
        return 0x710000 + abs(packageName.hashCode() % 0x0FFF0)
    }

    fun pendingIntentForOpenApp(context: Context, packageName: String): PendingIntent {
        val intent = Intent(context, OpenAppRelayActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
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
        if (launch.resolveActivity(pm) == null) {
            Log.w(TAG, "launchPackageDirect: no activity for $packageName")
            return false
        }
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
        val normalized = phone.replace(Regex("[^+0-9]"), "")
        if (normalized.length < 8) {
            Log.w(TAG, "launchDialOrCall: number too short")
            return false
        }
        val uri = Uri.parse("tel:$normalized")
        val canCall = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.CALL_PHONE
        ) == PackageManager.PERMISSION_GRANTED
        val action = if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
        val dialIntent = Intent(action, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        if (context is Activity) {
            return try {
                context.startActivity(dialIntent)
                true
            } catch (e: Exception) {
                Log.w(TAG, "launchDialOrCall activity failed: ${e.message}")
                launchDialViaPendingIntent(context.applicationContext, dialIntent)
            }
        }
        return launchDialViaPendingIntent(context.applicationContext, dialIntent)
    }

    /** Direct dial PendingIntent — avoids nested Intent extras that crash on some phones. */
    private fun launchDialViaPendingIntent(context: Context, dialIntent: Intent): Boolean {
        return try {
            val requestCode = (dialIntent.dataString?.hashCode() ?: 0) and 0xffff
            val pi = PendingIntent.getActivity(
                context,
                requestCode,
                dialIntent,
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
            Log.w(TAG, "launchDialViaPendingIntent failed: ${e.message}")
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
