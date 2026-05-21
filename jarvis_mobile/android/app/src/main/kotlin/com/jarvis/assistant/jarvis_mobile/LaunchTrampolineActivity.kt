package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager

/**
 * Transparent activity so background voice can start other apps (Android BAL workaround).
 */
class LaunchTrampolineActivity : Activity() {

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
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        )
    }

    override fun onResume() {
        super.onResume()
        if (launched) return
        launched = true

        @Suppress("DEPRECATION")
        val forward = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_FORWARD_INTENT, Intent::class.java)
        } else {
            intent.getParcelableExtra(EXTRA_FORWARD_INTENT)
        }
        NotificationShadeController.collapseOnForeground(this)
        if (forward != null) {
            forward.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                startActivity(forward)
            } catch (_: Exception) {
                /* ignore */
            }
        } else {
            val pkg = intent.getStringExtra(EXTRA_PACKAGE)
            if (!pkg.isNullOrBlank()) {
                AppLaunchHelper.launchPackageDirect(this, pkg)
            }
        }
        NotificationShadeController.collapseOnForeground(this)

        handler.postDelayed({
            finish()
            overridePendingTransition(0, 0)
        }, 900)
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_PACKAGE = "launch_package"
        const val EXTRA_FORWARD_INTENT = "forward_intent"
    }
}
