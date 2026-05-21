package com.jarvis.assistant.jarvis_mobile

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import io.flutter.plugin.common.MethodChannel

/**
 * One-shot Android STT for in-app mic (fast path). Caller must fall back to cloud on failure.
 */
object InAppSpeechRecognizer {

    private var speechRecognizer: SpeechRecognizer? = null
    private var pendingResult: MethodChannel.Result? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var timeoutRunnable: Runnable? = null
    private var finished = false

    fun isAvailable(activity: Activity): Boolean {
        return SpeechRecognizer.isRecognitionAvailable(activity)
    }

    fun cancel() {
        finished = true
        clearTimeout()
        try {
            speechRecognizer?.stopListening()
            speechRecognizer?.cancel()
            speechRecognizer?.destroy()
        } catch (_: Exception) {
        }
        speechRecognizer = null
        pendingResult = null
    }

    fun listenOnce(
        activity: Activity,
        lang: String,
        timeoutMs: Long,
        result: MethodChannel.Result
    ) {
        cancel()
        finished = false
        pendingResult = result

        if (!isAvailable(activity)) {
            finish(mapOf("ok" to false, "error" to "Speech recognition not available"))
            return
        }

        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(activity).apply {
            setRecognitionListener(recognitionListener)
        }

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang.ifBlank { "en-IN" })
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, activity.packageName)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 800L)
        }

        timeoutRunnable = Runnable {
            if (!finished) {
                finish(mapOf("ok" to false, "error" to "timeout"))
            }
        }
        mainHandler.postDelayed(timeoutRunnable!!, timeoutMs.coerceIn(3000L, 30_000L))

        try {
            speechRecognizer?.startListening(intent)
        } catch (e: Exception) {
            finish(mapOf("ok" to false, "error" to (e.message ?: "startListening failed")))
        }
    }

    private val recognitionListener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}

        override fun onError(error: Int) {
            if (finished) return
            finish(mapOf("ok" to false, "error" to "recognition_error_$error"))
        }

        override fun onResults(results: Bundle?) {
            if (finished) return
            val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            val best = list?.firstOrNull()?.trim().orEmpty()
            if (best.isEmpty()) {
                finish(mapOf("ok" to false, "error" to "empty"))
                return
            }
            finish(mapOf("ok" to true, "transcript" to best, "source" to "android"))
        }

        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private fun clearTimeout() {
        timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        timeoutRunnable = null
    }

    private fun finish(payload: Map<String, Any?>) {
        if (finished) return
        finished = true
        clearTimeout()
        try {
            speechRecognizer?.destroy()
        } catch (_: Exception) {
        }
        speechRecognizer = null
        val r = pendingResult
        pendingResult = null
        mainHandler.post {
            r?.success(payload)
        }
    }
}
