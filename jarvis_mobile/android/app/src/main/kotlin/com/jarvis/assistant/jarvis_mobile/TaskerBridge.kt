package com.jarvis.assistant.jarvis_mobile

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager

/**
 * Runs exported Tasker tasks (user must enable "Allow External Access" in Tasker).
 * AutoInput steps live inside those Tasker tasks.
 */
object TaskerBridge {
    private val TASKER_PKGS = listOf(
        "net.dinglisch.android.taskerm",
        "net.dinglisch.android.tasker"
    )

    fun isTaskerInstalled(pm: PackageManager): Boolean =
        TASKER_PKGS.any { pkg -> isInstalled(pm, pkg) }

    fun isAutoInputInstalled(pm: PackageManager): Boolean =
        isInstalled(pm, "com.joaomgcd.autoinput")

    private fun isInstalled(pm: PackageManager, pkg: String): Boolean =
        try {
            pm.getPackageInfo(pkg, 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }

    fun runTask(context: Context, taskName: String, vars: Map<String, String>): Boolean {
        if (taskName.isBlank()) return false
        for (pkg in TASKER_PKGS) {
            if (!isInstalled(context.packageManager, pkg)) continue
            if (runViaBroadcast(context, pkg, taskName, vars)) return true
            if (runViaComponent(context, pkg, taskName, vars)) return true
        }
        return false
    }

    private fun runViaBroadcast(
        context: Context,
        pkg: String,
        taskName: String,
        vars: Map<String, String>
    ): Boolean {
        return try {
            val intent = Intent("net.dinglisch.android.tasker.ACTION_RUN").apply {
                setPackage(pkg)
                putExtra("task_name", taskName)
                putExtra("net.dinglisch.android.tasker.extra.TASK_NAME", taskName)
                vars.forEach { (k, v) ->
                    putExtra("var:$k", v)
                    putExtra(k, v)
                }
            }
            context.sendBroadcast(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun runViaComponent(
        context: Context,
        pkg: String,
        taskName: String,
        vars: Map<String, String>
    ): Boolean {
        val components = listOf(
            ComponentName(pkg, "net.dinglisch.android.tasker.ExternalTools\$RunTask"),
            ComponentName(pkg, "net.dinglisch.android.taskerm.ExternalTools\$RunTask")
        )
        for (cn in components) {
            try {
                val intent = Intent().apply {
                    component = cn
                    putExtra("net.dinglisch.android.tasker.extra.TASK_NAME", taskName)
                    putExtra("task_name", taskName)
                    vars.forEach { (k, v) ->
                        putExtra("var:$k", v)
                        putExtra(k, v)
                    }
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                return true
            } catch (_: Exception) {
            }
        }
        return false
    }
}
