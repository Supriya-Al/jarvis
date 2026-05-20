package com.jarvis.assistant.jarvis_mobile

import android.accessibilityservice.AccessibilityService
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * WhatsApp Send tap + app login/register form fill (email/password).
 */
class JarvisAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var pendingWhatsAppSend: Boolean = false

        @Volatile
        private var pendingUntilMs: Long = 0L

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
