package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.WindowManager

/**
 * Lightweight relay (no Flutter) — opens target app from background voice on OxygenOS/OnePlus.
 */
class OpenAppRelayActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private var launched = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        @Suppress("DEPRECATION")
        window.addFlags(
            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        )
    }

    override fun onResume() {
        super.onResume()
        if (launched) return
        launched = true

        val pkg = intent.getStringExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE)?.trim().orEmpty()
        if (pkg.isEmpty()) {
            finish()
            return
        }

        NotificationShadeController.collapseOnForeground(this)
        handler.post {
            val ok = AppLaunchHelper.launchPackageDirect(this@OpenAppRelayActivity, pkg)
            NotificationShadeController.collapseOnForeground(this@OpenAppRelayActivity)
            Log.i(TAG, "open pkg=$pkg ok=$ok")
            handler.postDelayed({
                finish()
                overridePendingTransition(0, 0)
            }, if (ok) 600L else 250L)
        }
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    companion object {
        private const val TAG = "OpenAppRelay"
    }
}
