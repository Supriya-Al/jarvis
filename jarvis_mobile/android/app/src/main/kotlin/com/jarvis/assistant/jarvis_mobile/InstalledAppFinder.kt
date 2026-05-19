package com.jarvis.assistant.jarvis_mobile

import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build

/**
 * Finds installed launcher apps by spoken name (e.g. "alibaba.com" → Alibaba app).
 */
object InstalledAppFinder {

    data class AppEntry(val packageName: String, val label: String)

    private var cachedApps: List<AppEntry>? = null
    private var cacheAtMs: Long = 0
    private const val CACHE_MS = 60_000

    fun find(pm: PackageManager, rawQuery: String): AppEntry? {
        val query = normalizeQuery(rawQuery)
        if (query.isBlank()) return null
        val tokens = query.split(Regex("\\s+")).filter { it.length >= 2 }
        if (tokens.isEmpty()) return null

        var best: AppEntry? = null
        var bestScore = 0

        for (app in loadLauncherApps(pm)) {
            val score = scoreApp(app, query, tokens)
            if (score > bestScore) {
                bestScore = score
                best = app
            }
        }

        return if (bestScore >= 45) best else null
    }

    private fun scoreApp(app: AppEntry, query: String, tokens: List<String>): Int {
        val label = normalizeQuery(app.label)
        val pkg = app.packageName.lowercase()
        var score = 0

        if (label == query) score = maxOf(score, 100)
        if (label.startsWith(query)) score = maxOf(score, 85)
        if (label.contains(query)) score = maxOf(score, 75)
        if (pkg.contains(query.replace(" ", ""))) score = maxOf(score, 70)

        val allTokensInLabel = tokens.all { label.contains(it) || pkg.contains(it) }
        if (allTokensInLabel) score = maxOf(score, 65)

        for (t in tokens) {
            if (label.contains(t)) score = maxOf(score, 50)
            if (pkg.contains(t)) score = maxOf(score, 45)
        }

        return score
    }

    private fun normalizeQuery(raw: String): String {
        var s = raw.lowercase().trim()
        s = s.replace(Regex("""\s+app$"""), "")
        s = s.replace(Regex("""^the\s+"""), "")
        s = s.replace(".com", " ")
        s = s.replace(".in", " ")
        s = s.replace(".", " ")
        s = s.replace(Regex("""[^a-z0-9\s]"""), " ")
        return s.replace(Regex("""\s+"""), " ").trim()
    }

    private fun loadLauncherApps(pm: PackageManager): List<AppEntry> {
        val now = System.currentTimeMillis()
        cachedApps?.let {
            if (now - cacheAtMs < CACHE_MS) return it
        }

        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PackageManager.MATCH_DEFAULT_ONLY
        } else {
            0
        }
        val activities = pm.queryIntentActivities(intent, flags)
        val seen = mutableSetOf<String>()
        val list = mutableListOf<AppEntry>()

        for (ri in activities) {
            val pkg = ri.activityInfo.packageName ?: continue
            if (pkg == "com.jarvis.assistant.jarvis_mobile") continue
            if (!seen.add(pkg)) continue
            val label = try {
                ri.loadLabel(pm)?.toString()?.trim() ?: pkg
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
