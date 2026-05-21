package com.jarvis.assistant.jarvis_mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.app.NotificationCompat

/**
 * Screen-recorder style foreground service: persistent notification,
 * mic on/off, X to stop. Mic ON = listening for "Hey Jarvis".
 */
class JarvisForegroundService : Service() {

    private var speechRecognizer: SpeechRecognizer? = null
    private var listening = false
    private var pausedForCapture = false
    private var speechThisCycle = false
    private var skipNextCloudCapture = false
    private var lastOpenAppAt = 0L
    private var commandDeliveredThisCycle = false
    private val mainHandler = Handler(Looper.getMainLooper())
    private val notifHandler = Handler(Looper.getMainLooper())
    private var restoreNotifRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        running = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopListening()
                running = false
                micEnabled = false
                pausedForCapture = false
                BackgroundLaunchHostActivity.stop(this)
                JarvisOpenOverlay.dismiss()
                stopForeground(STOP_FOREGROUND_REMOVE)
                getSystemService(NotificationManager::class.java).cancel(NOTIF_ID)
                stopSelf()
                JarvisEventBridge.send("stopped")
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_MIC -> {
                micEnabled = !micEnabled
                pausedForCapture = false
                if (micEnabled) startListening() else stopListening()
                JarvisEventBridge.send(if (micEnabled) "mic_on" else "mic_off")
                startForeground(NOTIF_ID, buildNotification())
                return START_STICKY
            }
            ACTION_PAUSE_MIC -> {
                pauseForCapture()
                startForeground(NOTIF_ID, buildNotification())
                return START_STICKY
            }
            ACTION_RESUME_MIC -> {
                resumeAfterCapture()
                startForeground(NOTIF_ID, buildNotification())
                return START_STICKY
            }
            ACTION_START -> {
                micEnabled = intent.getBooleanExtra(EXTRA_MIC_ON, false)
                pausedForCapture = false
                BackgroundLaunchHostActivity.ensureRunning(this)
                if (micEnabled) startListening()
            }
        }
        if (running || intent?.action == ACTION_START) {
            BackgroundLaunchHostActivity.ensureRunning(this)
        }
        val notification = buildNotification()
        startForeground(NOTIF_ID, notification)
        return START_STICKY
    }

    override fun onDestroy() {
        restoreNotifRunnable?.let { notifHandler.removeCallbacks(it) }
        stopListening()
        running = false
        micEnabled = false
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "JARVIS Assistant",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Background voice — mic on/off from notification"
                    setShowBadge(false)
                }
            )
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_COMMAND_ID,
                    "JARVIS Open App",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Shows when opening an app from voice"
                    setShowBadge(false)
                }
            )
        }
    }

    private fun pendingStop(): PendingIntent {
        return PendingIntent.getBroadcast(
            this,
            PI_STOP,
            Intent(this, JarvisFgStopReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun pendingToggleMic(): PendingIntent {
        return PendingIntent.getBroadcast(
            this,
            PI_TOGGLE_MIC,
            Intent(this, JarvisFgToggleMicReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun pendingOpenAppRelay(packageName: String): PendingIntent {
        val intent = Intent(this, OpenAppRelayActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
            )
            putExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE, packageName)
        }
        return PendingIntent.getActivity(
            this,
            AppLaunchHelper.pendingIntentRequestForPackage(packageName),
            intent,
            PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun buildNotificationBuilder(
        title: String,
        text: String,
        openPackage: String? = null,
        openLabel: String? = null
    ): NotificationCompat.Builder {
        val openApp = PendingIntent.getActivity(
            this,
            PI_OPEN_JARVIS,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val useCommandChannel = !openPackage.isNullOrBlank()
        val builder = NotificationCompat.Builder(
            this,
            if (useCommandChannel) CHANNEL_COMMAND_ID else CHANNEL_ID
        )
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp)

        if (!openPackage.isNullOrBlank()) {
            val label = openLabel?.takeIf { it.isNotBlank() } ?: "App"
            val openPi = pendingOpenAppRelay(openPackage)
            builder.setFullScreenIntent(openPi, true)
            builder.setPriority(NotificationCompat.PRIORITY_HIGH)
            builder.setCategory(NotificationCompat.CATEGORY_CALL)
            builder.addAction(
                android.R.drawable.ic_menu_view,
                "Open $label",
                openPi
            )
        }

        builder
            .addAction(
                android.R.drawable.ic_btn_speak_now,
                if (micEnabled) "Mic OFF" else "Mic ON",
                pendingToggleMic()
            )
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "Stop JARVIS",
                pendingStop()
            )

        return builder
    }

    private fun buildNotification(): Notification {
        val title = if (micEnabled) "JARVIS — Mic ON (listening)" else "JARVIS — Mic OFF"
        val text = if (micEnabled) {
            "Say: open WhatsApp, call Mom. Tip: Battery → Unrestricted for JARVIS"
        } else {
            "Tap mic in notification to turn listening on"
        }
        return buildNotificationBuilder(title, text).build()
    }

    private fun updateNotification() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildNotification())
    }

    /** Release mic for in-app cloud STT only (never used from background voice path). */
    private fun pauseForCapture() {
        pausedForCapture = true
        stopListening()
    }

    /** Resume "Hey Jarvis" wake listening after cloud capture. */
    private fun resumeAfterCapture() {
        pausedForCapture = false
        if (micEnabled && running) startListening()
    }

    /** Wait for speaker/mic to free before Android SpeechRecognizer restarts. */
    private fun scheduleResumeListen(delayMs: Long) {
        mainHandler.postDelayed({
            if (micEnabled && running && !pausedForCapture) {
                resumeAfterCapture()
            }
        }, delayMs)
    }

    private fun scheduleRecognizerRestart(delayMs: Long) {
        mainHandler.postDelayed({
            if (!listening || !micEnabled || pausedForCapture) return@postDelayed
            try {
                speechRecognizer?.cancel()
            } catch (_: Exception) {
            }
            startSpeechCycle()
        }, delayMs)
    }

    private fun showStatusInNotification(message: String) {
        showStatusInNotification(message, null, null)
    }

    private fun showStatusInNotification(
        message: String,
        openPackage: String?,
        openLabel: String?
    ) {
        val nm = getSystemService(NotificationManager::class.java)
        val title = if (micEnabled) "JARVIS — Mic ON" else "JARVIS — Mic OFF"
        val notification = buildNotificationBuilder(title, message, openPackage, openLabel).build()
        nm.notify(NOTIF_ID, notification)
    }

    /** After open-app / call, revert to normal mic notification and close the shade. */
    private fun scheduleRestoreDefaultNotification(delayMs: Long) {
        restoreNotifRunnable?.let { notifHandler.removeCallbacks(it) }
        val collapseDelay = (delayMs * 0.45).toLong().coerceAtLeast(200L)
        notifHandler.postDelayed({
            NotificationShadeController.collapseOnForeground(this)
        }, collapseDelay)
        val restore = Runnable {
            JarvisOpenOverlay.dismiss()
            NotificationShadeController.collapseOnForeground(this)
            updateNotification()
        }
        restoreNotifRunnable = restore
        notifHandler.postDelayed(restore, delayMs)
    }

    private fun isWakeOnly(phrase: String): Boolean {
        val t = BackgroundVoiceCommands.fixTypos(phrase).lowercase()
            .replace(Regex("^(?:hey|hay|hello)\\s+jarvis[,\\s]*"), "")
            .trim()
        return t.isEmpty() || t in setOf("jarvis", "hey jarvis", "hay jarvis", "hello jarvis")
    }

    private fun startListening() {
        if (listening || pausedForCapture) return
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            micEnabled = false
            updateNotification()
            return
        }
        stopListening()
        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this).apply {
            setRecognitionListener(recognitionListener)
        }
        listening = true
        startSpeechCycle()
        updateNotification()
    }

    private fun stopListening() {
        listening = false
        try {
            speechRecognizer?.stopListening()
            speechRecognizer?.cancel()
            speechRecognizer?.destroy()
        } catch (_: Exception) {
        }
        speechRecognizer = null
        updateNotification()
    }

    private fun startSpeechCycle() {
        if (!listening || !micEnabled || pausedForCapture) return
        speechThisCycle = false
        skipNextCloudCapture = false
        commandDeliveredThisCycle = false
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 8)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1800L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1100L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 300L)
        }
        try {
            speechRecognizer?.startListening(intent)
        } catch (_: Exception) {
            scheduleRestart(800)
        }
    }

    private fun scheduleRestart(delayMs: Long) {
        scheduleRecognizerRestart(delayMs)
    }

    private val recognitionListener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {
            speechThisCycle = true
        }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {
            // Commands run in onResults (native). Do not trigger Flutter cloud STT here —
            // it fires before text is ready and fails when the app is in the background.
        }

        override fun onError(error: Int) {
            if (listening && micEnabled) recoverMicListening(450)
        }

        override fun onResults(results: Bundle?) {
            if (!commandDeliveredThisCycle) {
                handleResults(results)
            }
            if (listening && micEnabled) {
                scheduleRestart(if (commandDeliveredThisCycle) 700L else 350L)
            }
        }

        override fun onPartialResults(partialResults: Bundle?) {
            if (commandDeliveredThisCycle) return
            handlePartialResults(partialResults)
        }

        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private fun handlePartialResults(bundle: Bundle?) {
        val list = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return
        for (hypothesis in list) {
            val phrase = hypothesis.trim()
            if (BackgroundVoiceCommands.looksLikeCallPhrase(phrase) && executeNativeCommand(phrase)) {
                return
            }
        }
    }

    private fun handleResults(bundle: Bundle?) {
        val list = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return
        val hypotheses = list.map { it.trim() }.filter { it.isNotEmpty() }
        if (hypotheses.isEmpty()) return

        for (phrase in hypotheses) {
            if (executeNativeCommand(phrase)) return
        }

        val best = hypotheses.first()
        val t = best.lowercase()

        if (t.contains("hey jarvis") || t.contains("hay jarvis") || t.contains("hello jarvis")) {
            skipNextCloudCapture = true
            val hint = if (isWakeOnly(best)) {
                "Listening… say: open YouTube, call Mom"
            } else {
                "Try: open YouTube, call Mom, open WhatsApp"
            }
            showStatusInNotification(hint)
            JarvisEventBridge.send("bg_status:$hint")
            scheduleRestoreDefaultNotification(2200)
            recoverMicListening(500)
            return
        }

        if (!looksLikeVoiceCommand(best)) {
            recoverMicListening(400)
            return
        }
        skipNextCloudCapture = true
        val hint = "Not understood. Say: open YouTube, call Mom"
        showStatusInNotification(hint)
        JarvisEventBridge.send("bg_status:$hint")
        scheduleRestoreDefaultNotification(2000)
        recoverMicListening(500)
    }

    /**
     * Run open/call on main thread (required for accessibility + startActivity).
     * Returns true if a command was handled.
     */
    private fun executeNativeCommand(phrase: String): Boolean {
        if (phrase.length < 3) return false
        val now = System.currentTimeMillis()
        if (BackgroundVoiceCommands.parseOpenTarget(phrase) != null && now - lastOpenAppAt < 1200) {
            return false
        }

        val result = try {
            BackgroundVoiceCommands.tryHandle(this, phrase)
        } catch (e: Exception) {
            android.util.Log.e("JarvisFG", "command failed: ${e.message}", e)
            BackgroundCommandResult("Something went wrong, sir. Try again.")
        } ?: return false

        commandDeliveredThisCycle = true
        skipNextCloudCapture = true
        if (result.isOpenApp) lastOpenAppAt = now

        try {
            speechRecognizer?.stopListening()
        } catch (_: Exception) {
        }

        deliverCommandResult(result)

        val recoverDelay = when {
            result.message.contains("Calling", ignoreCase = true) -> 1400L
            result.isOpenApp && result.openPackage == null -> 1600L
            result.message.contains("not found", ignoreCase = true) -> 700L
            else -> 900L
        }
        recoverMicListening(recoverDelay)
        return true
    }

    /** Reset recognizer and keep listening — no need to toggle notification mic. */
    private fun recoverMicListening(delayMs: Long) {
        commandDeliveredThisCycle = false
        mainHandler.postDelayed({
            if (!micEnabled || !running || pausedForCapture) return@postDelayed
            try {
                speechRecognizer?.cancel()
            } catch (_: Exception) {
            }
            listening = true
            startSpeechCycle()
        }, delayMs)
    }

    private fun deliverCommandResult(nativeResult: BackgroundCommandResult) {
        skipNextCloudCapture = true
        val openPkg = nativeResult.openPackage
        if (!openPkg.isNullOrBlank()) {
            AppLaunchHelper.fireOpenRelayPending(this, openPkg)
        }
        showStatusInNotification(
            nativeResult.message,
            nativeResult.openPackage,
            nativeResult.openLabel
        )
        JarvisEventBridge.send("bg_result:${nativeResult.message}")
        val restoreDelay = if (nativeResult.openPackage.isNullOrBlank()) 900L else 5000L
        scheduleRestoreDefaultNotification(restoreDelay)
        if (nativeResult.isOpenApp && nativeResult.openPackage == null) {
            mainHandler.postDelayed({
                NotificationShadeController.collapseOnForeground(this)
            }, 500)
        }
    }

    private fun looksLikeVoiceCommand(text: String): Boolean {
        val t = BackgroundVoiceCommands.fixTypos(text).lowercase().trim()
        if (t.length < 3) return false
        return t.contains("open") || t.contains("oepn") || t.contains("launch") || t.contains("start") ||
            t.contains("go to") || t.contains("visit") || t.contains("play") ||
            t.contains("call") || t.contains("dial") || t.contains("ring") ||
            t.contains("phone") || t.contains("send") || t.contains("search") ||
            t.contains("whatsapp") || t.contains("youtube") || t.contains("instagram") ||
            t.contains("facebook") || t.contains("chrome") || t.contains("gmail") ||
            t.contains("maps") || t.contains("netflix") || t.contains("spotify") ||
            t.contains("flipkart") || t.contains("amazon") || t.contains("settings") ||
            t.contains("camera") || t.contains("message") || t.contains("email")
    }

    companion object {
        const val CHANNEL_ID = "jarvis_fg_v2"
        const val CHANNEL_COMMAND_ID = "jarvis_fg_command_v1"
        const val NOTIF_ID = 61002
        const val ACTION_START = "com.jarvis.assistant.FG_START"
        const val ACTION_STOP = "com.jarvis.assistant.FG_STOP"
        const val ACTION_TOGGLE_MIC = "com.jarvis.assistant.FG_TOGGLE_MIC"
        const val ACTION_PAUSE_MIC = "com.jarvis.assistant.FG_PAUSE_MIC"
        const val ACTION_RESUME_MIC = "com.jarvis.assistant.FG_RESUME_MIC"
        const val EXTRA_MIC_ON = "mic_on"
        const val EXTRA_WAKE = "wake_word"
        const val EXTRA_VOICE_COMMAND = "voice_command_text"

        private const val PI_STOP = 0x7F000001
        private const val PI_TOGGLE_MIC = 0x7F000002
        private const val PI_OPEN_JARVIS = 0x7F000003

        @Volatile var running = false

        @Volatile var micEnabled = false

        fun stopCompletely(context: android.content.Context) {
            running = false
            micEnabled = false
            BackgroundLaunchHostActivity.stop(context)
            JarvisOpenOverlay.dismiss()
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.cancel(NOTIF_ID)
            val stopIntent = Intent(context, JarvisForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.startService(stopIntent)
            } catch (_: Exception) {
                try {
                    context.stopService(Intent(context, JarvisForegroundService::class.java))
                } catch (_: Exception) {
                }
            }
            JarvisEventBridge.send("stopped")
        }
    }
}
