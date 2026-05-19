package com.jarvis.assistant.jarvis_mobile

import android.content.Intent
import android.content.pm.PackageManager

/**
 * Finds installed apps by spoken name — handles "book my show" → BookMyShow,
 * "alibaba.com" → Alibaba.com, partial and compact matching.
 */
object InstalledAppFinder {

    data class AppEntry(val packageName: String, val label: String)

    private var cachedApps: List<AppEntry>? = null
    private var cacheAtMs: Long = 0
    private const val CACHE_MS = 60_000

    fun find(pm: PackageManager, rawQuery: String): AppEntry? {
        val query = rawQuery.trim()
        if (query.isBlank()) return null

        val tokens = tokenize(query)
        if (tokens.isEmpty()) return null

        val qCompact = compact(query)
        var best: AppEntry? = null
        var bestScore = 0

        for (app in loadLaunchableApps(pm)) {
            val score = scoreApp(app, query, qCompact, tokens)
            if (score > bestScore) {
                bestScore = score
                best = app
            }
        }

        return if (bestScore >= 40) best else null
    }

    private fun scoreApp(
        app: AppEntry,
        rawQuery: String,
        qCompact: String,
        tokens: List<String>
    ): Int {
        val label = app.label
        val labelLower = label.lowercase()
        val queryLower = rawQuery.lowercase().trim()
        val lCompact = compact(label)
        val pkgCompact = compact(app.packageName)
        var score = 0

        // Exact / compact — BookMyShow vs "book my show", alibaba.com vs "alibaba.com"
        if (lCompact == qCompact) score = maxOf(score, 100)
        if (labelLower == queryLower) score = maxOf(score, 100)

        if (qCompact.length >= 4 && lCompact.contains(qCompact)) score = maxOf(score, 92)
        if (qCompact.length >= 4 && qCompact.contains(lCompact) && lCompact.length >= 4) score = maxOf(score, 88)

        if (labelLower.contains(queryLower)) score = maxOf(score, 85)
        if (queryLower.contains(labelLower) && labelLower.length >= 4) score = maxOf(score, 82)

        // Spaced words → camel app name: "book my show" in BookMyShow
        if (tokensInOrder(lCompact, tokens)) score = maxOf(score, 90)

        val allInCompact = tokens.all { t ->
            lCompact.contains(t) || pkgCompact.contains(t)
        }
        if (allInCompact && tokens.size >= 2) score = maxOf(score, 78)

        for (t in tokens) {
            if (t.length >= 2 && lCompact.contains(t)) score = maxOf(score, 52)
            if (t.length >= 3 && labelLower.contains(t)) score = maxOf(score, 48)
            if (t.length >= 3 && pkgCompact.contains(t)) score = maxOf(score, 44)
        }

        // alibaba ↔ alibaba.com (one contains the other compact)
        val qCore = qCompact.removeSuffix("com").removeSuffix("in")
        val lCore = lCompact.removeSuffix("com").removeSuffix("in")
        if (qCore.length >= 4 && (lCore.contains(qCore) || qCore.contains(lCore))) {
            score = maxOf(score, 86)
        }

        return score
    }

    /** "book my show" → [book, my, show] */
    private fun tokenize(raw: String): List<String> {
        return raw.lowercase().trim()
            .replace(Regex("""\s+app$"""), "")
            .replace(Regex("""[^a-z0-9\s.]"""), " ")
            .split(Regex("""\s+|\."))
            .map { it.trim() }
            .filter { it.length >= 2 }
    }

    private fun tokensInOrder(compact: String, tokens: List<String>): Boolean {
        if (tokens.size < 2) return false
        var idx = 0
        for (t in tokens) {
            val pos = compact.indexOf(t, idx)
            if (pos < 0) return false
            idx = pos + t.length
        }
        return true
    }

    private fun compact(s: String): String =
        s.lowercase().replace(Regex("[^a-z0-9]"), "")

    /** All installed apps that can be launched (broader than launcher-only query). */
    private fun loadLaunchableApps(pm: PackageManager): List<AppEntry> {
        val now = System.currentTimeMillis()
        cachedApps?.let {
            if (now - cacheAtMs < CACHE_MS) return it
        }

        val seen = mutableSetOf<String>()
        val list = mutableListOf<AppEntry>()

        @Suppress("DEPRECATION")
        val installed = pm.getInstalledApplications(PackageManager.GET_META_DATA)
        for (info in installed) {
            val pkg = info.packageName ?: continue
            if (pkg == "com.jarvis.assistant.jarvis_mobile") continue
            if (!seen.add(pkg)) continue
            val launch = pm.getLaunchIntentForPackage(pkg) ?: continue
            if (launch.action == null) continue
            val label = try {
                pm.getApplicationLabel(info)?.toString()?.trim() ?: pkg
            } catch (_: Exception) {
                pkg
            }
            list.add(AppEntry(pkg, label))
        }

        cachedApps = list
        cacheAtMs = now
        return list
    }
}
