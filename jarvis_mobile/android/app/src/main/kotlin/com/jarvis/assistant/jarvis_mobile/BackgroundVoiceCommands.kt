package com.jarvis.assistant.jarvis_mobile

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import androidx.core.content.ContextCompat

data class BackgroundCommandResult(
    val message: String,
    val openPackage: String? = null,
    val openLabel: String? = null,
    val isOpenApp: Boolean = false
)

/**
 * Run open-app / call commands from the foreground service without Flutter (works in background).
 */
object BackgroundVoiceCommands {

    private const val TAG = "BgVoiceCmd"

    fun fixTypos(raw: String): String {
        return raw.trim()
            .replace(Regex("\\boepn\\b", RegexOption.IGNORE_CASE), "open")
            .replace(Regex("\\bplaystore\\b", RegexOption.IGNORE_CASE), "play store")
    }

    fun parseOpenTarget(phrase: String): String? {
        var t = fixTypos(phrase).trim()
        t = t.replace(Regex("^(?:hey|hay|hello)\\s+jarvis[,\\s]*", RegexOption.IGNORE_CASE), "").trim()
        val anchored = Regex(
            "^(?:open|launch|start|play|go to|visit)\\s+(?:the\\s+)?(.+)$",
            RegexOption.IGNORE_CASE
        ).find(t)
        if (anchored != null) {
            val g = anchored.groupValues[1].trim().replace(Regex("\\s+app$"), "").trim()
            if (g.isNotEmpty()) return g
        }
        val anywhere = Regex(
            "(?:open|launch|start|play|go to|visit)\\s+(?:the\\s+)?([a-zA-Z0-9][\\w\\s]{0,48})",
            RegexOption.IGNORE_CASE
        ).find(t) ?: return null
        val g = anywhere.groupValues[1].trim().replace(Regex("\\s+app$"), "").trim()
        return g.ifEmpty { null }
    }

    fun looksLikeCallPhrase(phrase: String): Boolean {
        val lower = fixTypos(phrase).lowercase()
        return (lower.contains("call") || lower.contains("dial") || lower.contains("ring")) &&
            !lower.contains("whatsapp")
    }

    /** Call-only handler — must run before open-app parsing. */
    fun tryCallOnly(context: Context, rawPhrase: String): BackgroundCommandResult? {
        if (!looksLikeCallPhrase(rawPhrase)) return null
        val phrase = fixTypos(rawPhrase)
        if (isVagueCallTarget(phrase)) {
            return BackgroundCommandResult("Say who to call, for example call Mom, sir.")
        }
        val callTarget = parseCallTarget(phrase)
            ?: return BackgroundCommandResult("Say who to call, for example call Mom, sir.")
        return tryCallByName(context, callTarget)
    }

    /** @return result if handled, null if not a native open/call command */
    fun tryHandle(context: Context, rawPhrase: String): BackgroundCommandResult? {
        tryCallOnly(context, rawPhrase)?.let { return it }
        val target = parseOpenTarget(rawPhrase) ?: return null
        return tryOpenApp(context, target)
    }

    private fun isVagueName(name: String): Boolean {
        return name.lowercase().trim() in setOf(
            "this", "this person", "that person", "person", "him", "her", "them", "someone"
        )
    }

    private fun isVagueCallTarget(phrase: String): Boolean {
        val target = parseCallTarget(phrase) ?: return false
        return isVagueName(target)
    }

    private fun parseCallTarget(phrase: String): String? {
        val t = phrase.trim()
        val patterns = listOf(
            Regex("(?:call|dial|ring)\\s+(?:to\\s+)?(.+?)(?:\\s+on\\s+(?:the\\s+)?(?:phone|mobile))?\\s*$", RegexOption.IGNORE_CASE),
            Regex("(?:call|dial|ring)\\s+(?:to\\s+)?(.+)", RegexOption.IGNORE_CASE),
            Regex("open\\s+(?:the\\s+)?(?:phone|dialer)(?:\\s+app)?\\s+and\\s+(?:call|dial)\\s+(?:to\\s+)?(.+)$", RegexOption.IGNORE_CASE),
        )
        for (re in patterns) {
            val m = re.find(t) ?: continue
            var name = m.groupValues[1].trim()
            name = name.split(Regex("[.,!?;]")).first().trim()
            if (name.isNotEmpty() && !isVagueName(name)) {
                return name
            }
        }
        return null
    }

    private fun tryCallByName(context: Context, name: String): BackgroundCommandResult? {
        return try {
            val hasContacts = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_CONTACTS
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasContacts) {
                return BackgroundCommandResult("Allow Contacts permission for JARVIS to call by name, sir.")
            }
            val phone = ContactPhoneFinder.findPhone(context.contentResolver, name)
                ?: return BackgroundCommandResult("Contact \"$name\" not found, sir.")
            if (AppLaunchHelper.launchDialOrCall(context, phone)) {
                BackgroundCommandResult("Calling $name now, sir.")
            } else {
                BackgroundCommandResult("Could not place call, sir.")
            }
        } catch (e: Exception) {
            Log.e(TAG, "tryCallByName failed: ${e.message}", e)
            BackgroundCommandResult("Could not place call from background, sir. Say the contact name, e.g. call Mom.")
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
        val autoLaunched = launch.dispatched && (
            launch.usedAccessibility ||
                launch.directStart ||
                launch.method == AppLaunchHelper.BackgroundLaunchMethod.TASKER ||
                launch.method == AppLaunchHelper.BackgroundLaunchMethod.OPEN_RELAY ||
                launch.method == AppLaunchHelper.BackgroundLaunchMethod.PENDING_RELAY
            )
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
            openLabel = if (needsTapButton) label else null,
            isOpenApp = true
        )
    }
}
