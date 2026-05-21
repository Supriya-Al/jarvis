package com.jarvis.assistant.jarvis_mobile

import android.content.Context
import android.content.pm.PackageManager

data class BackgroundCommandResult(
    val message: String,
    val openPackage: String? = null,
    val openLabel: String? = null
)

/**
 * Run open-app / call commands from the foreground service without Flutter (works in background).
 */
object BackgroundVoiceCommands {

    fun fixTypos(raw: String): String {
        return raw.trim()
            .replace(Regex("\\boepn\\b", RegexOption.IGNORE_CASE), "open")
            .replace(Regex("\\bplaystore\\b", RegexOption.IGNORE_CASE), "play store")
    }

    fun parseOpenTarget(phrase: String): String? {
        var t = fixTypos(phrase).trim()
        t = t.replace(Regex("^(?:hey|hay|hello)\\s+jarvis[,\\s]*", RegexOption.IGNORE_CASE), "").trim()
        val m = Regex(
            "^(?:open|launch|start|play|go to|visit)\\s+(?:the\\s+)?(.+)$",
            RegexOption.IGNORE_CASE
        ).find(t) ?: return null
        val g = m.groupValues[1].trim().replace(Regex("\\s+app$"), "").trim()
        return g.ifEmpty { null }
    }

    /** @return result if handled, null if not a native open/call command */
    fun tryHandle(context: Context, rawPhrase: String): BackgroundCommandResult? {
        val phrase = fixTypos(rawPhrase)
        val lower = phrase.lowercase()

        if (lower.contains("call") || lower.contains("dial") || lower.contains("ring")) {
            if (!lower.contains("whatsapp")) {
                val callTarget = parseCallTarget(phrase)
                if (callTarget != null) {
                    val result = tryCallByName(context, callTarget)
                    if (result != null) return result
                }
            }
        }

        val target = parseOpenTarget(phrase) ?: return null
        return tryOpenApp(context, target)
    }

    private fun parseCallTarget(phrase: String): String? {
        val t = phrase.trim()
        val patterns = listOf(
            Regex("(?:call|dial|ring)\\s+(?:to\\s+)?(.+?)(?:\\s+on\\s+(?:the\\s+)?(?:phone|mobile))?\\s*$", RegexOption.IGNORE_CASE),
            Regex("open\\s+(?:the\\s+)?(?:phone|dialer)(?:\\s+app)?\\s+and\\s+(?:call|dial)\\s+(?:to\\s+)?(.+)$", RegexOption.IGNORE_CASE),
        )
        for (re in patterns) {
            val m = re.find(t) ?: continue
            val name = m.groupValues[1].trim()
            if (name.isNotEmpty() && name.lowercase() !in setOf("this", "person", "him", "her")) {
                return name
            }
        }
        return null
    }

    private fun tryCallByName(context: Context, name: String): BackgroundCommandResult? {
        val phone = ContactPhoneFinder.findPhone(context.contentResolver, name)
            ?: return BackgroundCommandResult("Contact \"$name\" not found, sir.")
        return if (AppLaunchHelper.launchDialOrCall(context, phone)) {
            BackgroundCommandResult("Calling $name now, sir.")
        } else {
            BackgroundCommandResult("Could not place call, sir.")
        }
    }

    fun tryOpenApp(context: Context, target: String): BackgroundCommandResult {
        val pm = context.packageManager
        val pkg = AppLaunchHelper.resolvePackage(pm, target)
            ?: return BackgroundCommandResult("No installed app found for \"$target\", sir.")

        val launch = AppLaunchHelper.launchAppFromBackground(context, pkg)
        val label = try {
            val info = pm.getApplicationInfo(pkg, 0)
            pm.getApplicationLabel(info).toString().trim()
        } catch (_: Exception) {
            target.replaceFirstChar { if (it.isLowerCase()) it.titlecase() else it.toString() }
        }

        val a11yEnabled = JarvisAccessibilityHelper.isEnabled(context)
        val autoLaunched = launch.usedAccessibility ||
            launch.method == AppLaunchHelper.BackgroundLaunchMethod.HOST_RELAY ||
            launch.method == AppLaunchHelper.BackgroundLaunchMethod.TASKER
        val needsTapButton = !autoLaunched

        val message = when {
            launch.usedAccessibility ->
                "Opening $label, sir."
            !launch.dispatched && !a11yEnabled ->
                "Enable JARVIS in Accessibility + allow Display over other apps for auto-open, sir. Tap \"Open $label\" or the floating button."
            needsTapButton && !JarvisOpenOverlay.canDraw(context) ->
                "Opening $label — allow Display over other apps for JARVIS, or tap \"Open $label\" in the notification."
            !launch.dispatched ->
                "Couldn't auto-open. Tap \"Open $label\" below, sir."
            launch.directStart ->
                "Opening $label, sir."
            else ->
                "Opening $label, sir. Tap \"Open $label\" if it doesn't appear."
        }

        if (needsTapButton) {
            JarvisOpenOverlay.show(context, label, pkg)
        } else {
            JarvisOpenOverlay.dismiss()
        }

        return BackgroundCommandResult(
            message = message,
            openPackage = if (needsTapButton) pkg else null,
            openLabel = if (needsTapButton) label else null
        )
    }
}
