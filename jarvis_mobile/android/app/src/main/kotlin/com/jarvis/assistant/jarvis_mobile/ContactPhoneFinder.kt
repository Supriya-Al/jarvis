package com.jarvis.assistant.jarvis_mobile

import android.content.ContentResolver
import android.provider.ContactsContract

/** Resolve contact display name → phone (background-safe, no Flutter needed). */
object ContactPhoneFinder {

    private val nameAliases = mapOf(
        "moms" to "mom",
        "mum" to "mom",
        "mummy" to "mom",
        "mother" to "mom",
        "dads" to "dad",
        "daddy" to "dad",
        "papa" to "dad",
        "father" to "dad",
    )

    fun normalizeQuery(raw: String): String {
        val t = raw.trim().lowercase()
        return nameAliases[t] ?: t
    }

    fun findPhone(resolver: ContentResolver, nameQuery: String): String? {
        val q = normalizeQuery(nameQuery)
        if (q.isBlank()) return null

        val qCompact = q.replace(Regex("[^a-z0-9]"), "")
        var bestNumber: String? = null
        var bestScore = 0

        val cursor = resolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER
            ),
            null,
            null,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC"
        ) ?: return null

        cursor.use {
            val nameIdx = it.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val numIdx = it.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
            if (nameIdx < 0 || numIdx < 0) return null

            while (it.moveToNext()) {
                val display = it.getString(nameIdx)?.trim() ?: continue
                val number = it.getString(numIdx)?.trim() ?: continue
                val digits = number.replace(Regex("[^+0-9]"), "")
                if (digits.length < 8) continue

                val score = scoreName(display, q, qCompact)
                if (score > bestScore) {
                    bestScore = score
                    bestNumber = digits
                }
            }
        }

        return if (bestScore >= 40) bestNumber else null
    }

    private fun scoreName(display: String, q: String, qCompact: String): Int {
        val d = display.lowercase().trim()
        val dCompact = d.replace(Regex("[^a-z0-9]"), "")
        var score = 0

        if (d == q) score = maxOf(score, 100)
        if (dCompact == qCompact) score = maxOf(score, 100)
        if (d.startsWith(q) || q.startsWith(d)) score = maxOf(score, 88)
        if (d.contains(q) || q.contains(d)) score = maxOf(score, 72)

        if (q.endsWith("s") && q.length > 3) {
            val singular = q.dropLast(1)
            if (d == singular || d.startsWith(singular) || dCompact == singular.replace(Regex("[^a-z0-9]"), "")) {
                score = maxOf(score, 95)
            }
        }

        val tokens = q.split(Regex("\\s+")).filter { it.length > 1 }
        if (tokens.isNotEmpty() && tokens.all { d.contains(it) }) score = maxOf(score, 65)

        if (qCompact.length >= 3 && !q.contains(" ")) {
            val first = d.split(Regex("\\s+")).firstOrNull()?.replace(Regex("[^a-z0-9]"), "") ?: ""
            if (first.isNotEmpty() && (first == qCompact || first.startsWith(qCompact) || qCompact.startsWith(first))) {
                score = maxOf(score, 92)
            }
        }

        return score
    }
}
