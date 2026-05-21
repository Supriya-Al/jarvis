package com.jarvis.assistant.jarvis_mobile

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * WhatsApp Send tap + app login/register form fill (email/password).
 */
class JarvisAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "JarvisA11y"

        @Volatile
        private var instance: JarvisAccessibilityService? = null

        @Volatile
        var pendingWhatsAppSend: Boolean = false

        @Volatile
        private var pendingUntilMs: Long = 0L

        /**
         * Opens an app from background (bell mic). Works on OxygenOS/Samsung/etc. when FGS startActivity is blocked.
         */
        fun launchPackage(packageName: String, timeoutMs: Long = 2400L): Boolean {
            val deadline = SystemClock.elapsedRealtime() + timeoutMs
            waitLoop@ while (SystemClock.elapsedRealtime() < deadline) {
                val svc = instance
                if (svc == null) {
                    Thread.sleep(60)
                    continue@waitLoop
                }
                val latch = CountDownLatch(1)
                var ok = false
                Handler(Looper.getMainLooper()).post {
                    ok = svc.launchPackageOnMainThread(packageName)
                    latch.countDown()
                }
                val waitMs = (deadline - SystemClock.elapsedRealtime()).coerceIn(200L, 1000L)
                latch.await(waitMs, TimeUnit.MILLISECONDS)
                if (ok) return true
            }
            return false
        }

        /** Collapse the notification shade so the opened app is fully visible (needs accessibility ON). */
        fun dismissNotificationShade(): Boolean {
            val svc = instance ?: return false
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                svc.performGlobalAction(GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE)
            } else {
                svc.performGlobalAction(GLOBAL_ACTION_BACK)
            }
        }

        fun armWhatsAppSend(timeoutMs: Long = 15000L) {
            pendingWhatsAppSend = true
            pendingUntilMs = SystemClock.elapsedRealtime() + timeoutMs
        }

        fun disarmWhatsApp() {
            pendingWhatsAppSend = false
            pendingUntilMs = 0L
        }

        private val whatsappPackages = setOf("com.whatsapp", "com.whatsapp.w4b")

        private val sendViewIds = listOf(
            "com.whatsapp:id/send",
            "com.whatsapp:id/conversation_entry_action_button",
            "com.whatsapp:id/conversation_entry_action_button_send",
            "com.whatsapp.w4b:id/send",
            "com.whatsapp.w4b:id/conversation_entry_action_button"
        )

        private val sendTexts = listOf("Send", "SEND", "send")
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    private fun launchPackageOnMainThread(packageName: String): Boolean {
        val pm = packageManager
        var intent = pm.getLaunchIntentForPackage(packageName)
        if (intent == null) {
            intent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
                setPackage(packageName)
            }
        }
        if (intent.resolveActivity(pm) == null) {
            Log.w(TAG, "no launch activity for $packageName")
            return false
        }
        intent.addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
        )
        return try {
            startActivity(intent)
            NotificationShadeController.collapseOnForeground(this)
            Handler(Looper.getMainLooper()).postDelayed({
                NotificationShadeController.collapseOnForeground(this)
            }, 350)
            Log.i(TAG, "launched $packageName from accessibility")
            true
        } catch (e: Exception) {
            Log.w(TAG, "launch failed $packageName: ${e.message}")
            false
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString() ?: return
        val root = rootInActiveWindow ?: return
        try {
            if (JarvisAccountAutomation.active) {
                JarvisAccountAutomation.onWindow(root, pkg)
            }
            if (pendingWhatsAppSend && SystemClock.elapsedRealtime() <= pendingUntilMs) {
                if (pkg in whatsappPackages && tryClickSend(root)) {
                    disarmWhatsApp()
                }
            } else if (pendingWhatsAppSend) {
                disarmWhatsApp()
            }
        } finally {
            root.recycle()
        }
    }

    override fun onInterrupt() {}

    private fun tryClickSend(root: AccessibilityNodeInfo): Boolean {
        for (id in sendViewIds) {
            val nodes = root.findAccessibilityNodeInfosByViewId(id)
            for (node in nodes) {
                if (clickNodeOrParent(node)) {
                    nodes.forEach { it.recycle() }
                    return true
                }
                node.recycle()
            }
        }
        for (label in sendTexts) {
            val nodes = root.findAccessibilityNodeInfosByText(label)
            for (node in nodes) {
                if (clickNodeOrParent(node)) {
                    nodes.forEach { it.recycle() }
                    return true
                }
                node.recycle()
            }
        }
        return clickSendRecursive(root)
    }

    private fun clickSendRecursive(node: AccessibilityNodeInfo): Boolean {
        val desc = node.contentDescription?.toString()?.lowercase() ?: ""
        val text = node.text?.toString() ?: ""
        if ((desc.contains("send") || sendTexts.contains(text)) && clickNodeOrParent(node)) {
            return true
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val clicked = clickSendRecursive(child)
            child.recycle()
            if (clicked) return true
        }
        return false
    }

    private fun clickNodeOrParent(node: AccessibilityNodeInfo): Boolean {
        var current: AccessibilityNodeInfo? = node
        var depth = 0
        while (current != null && depth < 5) {
            if (current.isClickable && current.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                if (current !== node) current.recycle()
                return true
            }
            val parent = current.parent
            if (current !== node) current.recycle()
            current = parent
            depth++
        }
        return false
    }
}
