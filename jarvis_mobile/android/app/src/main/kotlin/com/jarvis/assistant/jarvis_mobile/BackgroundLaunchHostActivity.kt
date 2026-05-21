package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.WindowManager
/**
 * Invisible activity kept alive while the bell mic runs. Launching from an Activity context
 * bypasses Background Activity Launch blocks that block startActivity from a Service.
 */
class BackgroundLaunchHostActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private var launchReceiver: BroadcastReceiver? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        @Suppress("DEPRECATION")
        window.addFlags(
            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        )
        window.setGravity(Gravity.START or Gravity.TOP)
        val params = window.attributes
        params.width = 1
        params.height = 1
        params.alpha = 0.01f
        window.attributes = params

        instance = this
        registerLaunchReceiver()
        Log.i(TAG, "host ready")
        handler.post { moveTaskToBack(true) }
    }

    override fun onDestroy() {
        unregisterLaunchReceiver()
        if (instance === this) instance = null
        super.onDestroy()
    }

    private fun registerLaunchReceiver() {
        if (launchReceiver != null) return
        launchReceiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                val pkg = intent?.getStringExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE)?.trim().orEmpty()
                if (pkg.isNotEmpty()) launchFromHost(pkg)
            }
        }
        val filter = IntentFilter(ACTION_LAUNCH_PACKAGE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(launchReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(launchReceiver, filter)
        }
    }

    private fun unregisterLaunchReceiver() {
        launchReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (_: Exception) {
            }
        }
        launchReceiver = null
    }

    private fun launchFromHost(packageName: String) {
        handler.post {
            val relay = Intent(this, OpenAppRelayActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE, packageName)
            }
            try {
                startActivity(relay)
                Log.i(TAG, "relay from host pkg=$packageName")
            } catch (e: Exception) {
                Log.w(TAG, "relay failed, direct launch: ${e.message}")
                AppLaunchHelper.launchPackageDirect(this, packageName)
            }
        }
    }

    companion object {
        private const val TAG = "BgLaunchHost"
        const val ACTION_LAUNCH_PACKAGE = "com.jarvis.assistant.LAUNCH_PACKAGE"

        @Volatile
        var instance: BackgroundLaunchHostActivity? = null

        fun ensureRunning(context: Context) {
            if (instance != null) return
            val intent = Intent(context.applicationContext, BackgroundLaunchHostActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS)
            }
            try {
                context.applicationContext.startActivity(intent)
            } catch (e: Exception) {
                Log.w(TAG, "ensureRunning failed: ${e.message}")
            }
        }

        fun stop(context: Context) {
            instance?.finish()
            instance = null
        }

        fun launchPackage(context: Context, packageName: String): Boolean {
            ensureRunning(context)
            val host = instance
            if (host != null) {
                host.launchFromHost(packageName)
                return true
            }
            val app = context.applicationContext
            val intent = Intent(ACTION_LAUNCH_PACKAGE).apply {
                setPackage(app.packageName)
                putExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE, packageName)
            }
            app.sendBroadcast(intent)
            return true
        }
    }
}
