package com.jarvis.assistant.jarvis_mobile

import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Fills login/register forms via Accessibility (email + password, login or sign-up).
 */
object JarvisAccountAutomation {
    enum class Mode { LOGIN, REGISTER, AUTO }

    @Volatile
    var active: Boolean = false

    @Volatile
    var email: String = ""

    @Volatile
    var password: String = ""

    @Volatile
    var mode: Mode = Mode.AUTO

    @Volatile
    var targetPackage: String? = null

    @Volatile
    private var untilMs: Long = 0L

    @Volatile
    private var lastRunMs: Long = 0L

    private const val DEBOUNCE_MS = 450L
    private const val FLOW_TIMEOUT_MS = 45000L

    fun arm(
        email: String,
        password: String,
        targetPackage: String?,
        mode: Mode = Mode.AUTO
    ) {
        this.email = email.trim()
        this.password = password
        this.mode = mode
        this.targetPackage = targetPackage?.trim()?.takeIf { it.isNotEmpty() }
        active = this.email.isNotEmpty() && this.password.isNotEmpty()
        untilMs = SystemClock.elapsedRealtime() + FLOW_TIMEOUT_MS
        lastRunMs = 0L
    }

    fun disarm() {
        active = false
        untilMs = 0L
    }

    fun onWindow(root: AccessibilityNodeInfo, packageName: String): Boolean {
        if (!active || SystemClock.elapsedRealtime() > untilMs) {
            if (active) disarm()
            return false
        }
        val target = targetPackage
        if (!target.isNullOrBlank() && packageName != target) return false

        val now = SystemClock.elapsedRealtime()
        if (now - lastRunMs < DEBOUNCE_MS) return false
        lastRunMs = now

        return runStep(root)
    }

    private fun runStep(root: AccessibilityNodeInfo): Boolean {
        if (mode == Mode.AUTO || mode == Mode.REGISTER) {
            clickAnyText(root, registerEntryLabels)
        }
        clickAnyText(root, emailEntryLabels)

        val edits = collectEditableFields(root)
        if (edits.isEmpty()) {
            clickAnyText(root, continueLabels)
            return false
        }

        var emailFilled = false
        var passwordCount = 0
        for (field in edits) {
            val hint = field.hint()?.lowercase() ?: ""
            val desc = field.contentDescription?.toString()?.lowercase() ?: ""
            val current = field.text?.toString() ?: ""
            val label = "$hint $desc"

            when {
                !emailFilled && (label.contains("email") || label.contains("e-mail") ||
                    label.contains("mail") || label.contains("phone") || label.contains("mobile") ||
                    (current.isEmpty() && passwordCount == 0 && mode != Mode.REGISTER)) -> {
                    if (setText(field, email)) emailFilled = true
                }
                label.contains("confirm") || label.contains("again") || label.contains("re-enter") -> {
                    setText(field, password)
                    passwordCount++
                }
                label.contains("password") || passwordCount > 0 || current.isEmpty() -> {
                    if (setText(field, password)) passwordCount++
                }
            }
            field.recycle()
        }

        val submit = if (mode == Mode.REGISTER) registerSubmitLabels else loginSubmitLabels
        if (clickAnyText(root, submit)) return true
        if (mode == Mode.AUTO) {
            if (clickAnyText(root, registerSubmitLabels)) return true
            if (clickAnyText(root, loginSubmitLabels)) return true
        }
        clickAnyText(root, continueLabels)
        return emailFilled && passwordCount > 0
    }

    private fun collectEditableFields(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
        val out = mutableListOf<AccessibilityNodeInfo>()
        collectEditableRecursive(root, out)
        return out
    }

    private fun collectEditableRecursive(
        node: AccessibilityNodeInfo,
        out: MutableList<AccessibilityNodeInfo>
    ) {
        if (node.isEditable || node.className?.toString()?.contains("EditText") == true) {
            out.add(AccessibilityNodeInfo.obtain(node))
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            collectEditableRecursive(child, out)
            child.recycle()
        }
    }

    private fun AccessibilityNodeInfo.hint(): String? =
        hintText?.toString() ?: contentDescription?.toString()

    private fun setText(node: AccessibilityNodeInfo, text: String): Boolean {
        if (text.isEmpty()) return false
        node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle()
        args.putCharSequence(
            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
            text
        )
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    private fun clickAnyText(root: AccessibilityNodeInfo, labels: List<String>): Boolean {
        for (label in labels) {
            val nodes = root.findAccessibilityNodeInfosByText(label)
            for (node in nodes) {
                if (clickNodeOrParent(node)) {
                    nodes.forEach { it.recycle() }
                    return true
                }
                node.recycle()
            }
        }
        return false
    }

    private fun clickNodeOrParent(node: AccessibilityNodeInfo): Boolean {
        var current: AccessibilityNodeInfo? = node
        var depth = 0
        while (current != null && depth < 6) {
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

    private val emailEntryLabels = listOf(
        "Sign in", "Log in", "Login", "Email", "Continue with Email",
        "Use email", "Sign in with email"
    )

    private val registerEntryLabels = listOf(
        "Sign up", "Register", "Create account", "Create an account", "Join now", "New user"
    )

    private val continueLabels = listOf(
        "Continue", "Next", "OK", "Proceed", "Get started"
    )

    private val loginSubmitLabels = listOf(
        "Sign in", "Log in", "Login", "Submit"
    )

    private val registerSubmitLabels = listOf(
        "Register", "Sign up", "Create account", "Join", "Done"
    )
}
