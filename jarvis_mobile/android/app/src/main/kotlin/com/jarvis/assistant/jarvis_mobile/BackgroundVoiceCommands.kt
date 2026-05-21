package com.jarvis.assistant.jarvis_mobile

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager

/**
 * Run open-app / call commands from the foreground service without Flutter (works in background).
 */
object BackgroundVoiceCommands {

    private val knownPackages = mapOf(
        "youtube" to listOf("com.google.android.youtube"),
        "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b"),
        "chrome" to listOf("com.android.chrome"),
        "google chrome" to listOf("com.android.chrome"),
        "gmail" to listOf("com.google.android.gm"),
        "maps" to listOf("com.google.android.apps.maps"),
        "google maps" to listOf("com.google.android.apps.maps"),
        "settings" to listOf("com.android.settings"),
        "play store" to listOf("com.android.vending"),
        "playstore" to listOf("com.android.vending"),
        "instagram" to listOf("com.instagram.android"),
        "facebook" to listOf("com.facebook.katana"),
        "netflix" to listOf("com.netflix.mediaclient"),
        "spotify" to listOf("com.spotify.music"),
        "flipkart" to listOf("com.flipkart.android"),
        "amazon" to listOf("in.amazon.mShop.android.shopping", "com.amazon.mShop.android.shopping"),
        "telegram" to listOf("org.telegram.messenger"),
        "snapchat" to listOf("com.snapchat.android"),
        "truecaller" to listOf("com.truecaller"),
        "phone" to listOf("com.google.android.dialer", "com.android.dialer", "com.samsung.android.dialer"),
        "dialer" to listOf("com.google.android.dialer", "com.android.dialer"),
        "contacts" to listOf("com.google.android.contacts", "com.android.contacts"),
        "camera" to listOf("com.google.android.GoogleCamera", "com.android.camera2"),
        "photos" to listOf("com.google.android.apps.photos"),
        "gallery" to listOf("com.google.android.apps.photos"),
    )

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

    /** @return status message if handled, null if not a native open/call command */
    fun tryHandle(context: Context, rawPhrase: String): String? {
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

    private fun tryCallByName(context: Context, name: String): String? {
        val phone = ContactPhoneFinder.findPhone(context.contentResolver, name)
            ?: return "Contact \"$name\" not found, sir."
        val uri = android.net.Uri.parse("tel:$phone")
        val canCall = androidx.core.content.ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.CALL_PHONE
        ) == PackageManager.PERMISSION_GRANTED
        val action = if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
        return try {
            val intent = Intent(action, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            if (canCall) "Calling $name now, sir." else "Opened dialer for $name, sir."
        } catch (_: Exception) {
            "Could not place call, sir."
        }
    }

    fun tryOpenApp(context: Context, target: String): String? {
        val key = target.lowercase().trim()
        val pm = context.packageManager

        knownPackages[key]?.let { pkgs ->
            for (pkg in pkgs) {
                if (launchPackage(context, pkg)) {
                    return "Opening $target, sir."
                }
            }
        }

        for ((alias, pkgs) in knownPackages) {
            if (key == alias || key.startsWith(alias) || alias.startsWith(key)) {
                for (pkg in pkgs) {
                    if (launchPackage(context, pkg)) {
                        return "Opening $target, sir."
                    }
                }
            }
        }

        val entry = InstalledAppFinder.find(pm, target)
        if (entry != null && launchPackage(context, entry.packageName)) {
            return "Opening ${entry.label}, sir."
        }

        return "No installed app found for \"$target\", sir."
    }

    private fun launchPackage(context: Context, packageName: String): Boolean {
        val pm = context.packageManager
        val intent = pm.getLaunchIntentForPackage(packageName) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return try {
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }
}
