package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle

/**
 * Transparent activity so background voice can start other apps (Android BAL workaround).
 * Opens target app then finishes immediately.
 */
class LaunchTrampolineActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        @Suppress("DEPRECATION")
        val forward = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_FORWARD_INTENT, Intent::class.java)
        } else {
            intent.getParcelableExtra(EXTRA_FORWARD_INTENT)
        }
        if (forward != null) {
            forward.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                startActivity(forward)
            } catch (_: Exception) {
                /* ignore */
            }
            finish()
            overridePendingTransition(0, 0)
            return
        }

        val pkg = intent.getStringExtra(EXTRA_PACKAGE)
        if (!pkg.isNullOrBlank()) {
            AppLaunchHelper.launchPackageDirect(this, pkg)
        }
        finish()
        overridePendingTransition(0, 0)
    }

    companion object {
        const val EXTRA_PACKAGE = "launch_package"
        const val EXTRA_FORWARD_INTENT = "forward_intent"
    }
}
