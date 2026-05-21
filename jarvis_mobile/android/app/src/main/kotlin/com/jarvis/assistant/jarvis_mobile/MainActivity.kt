package com.jarvis.assistant.jarvis_mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.view.WindowManager
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {

    private var relayHandled = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        relayHandled = handleBackgroundLaunchRelay()
        collapseNotificationShade()
    }

    override fun onStart() {
        super.onStart()
        collapseNotificationShade()
    }

    private val launcherChannel = "com.jarvis.assistant/app_launcher"
    private val foregroundChannel = "com.jarvis.assistant/foreground"
    private val foregroundEvents = "com.jarvis.assistant/foreground_events"
    private val speechChannel = "com.jarvis.assistant/speech"

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, foregroundEvents)
            .setStreamHandler(object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    JarvisEventBridge.setSink(events)
                }
                override fun onCancel(arguments: Any?) {
                    JarvisEventBridge.setSink(null)
                }
            })

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, foregroundChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "start" -> {
                        val micOn = call.argument<Boolean>("micOn") ?: false
                        startForegroundService(micOn)
                        result.success(true)
                    }
                    "stop" -> {
                        stopForegroundService()
                        result.success(true)
                    }
                    "toggleMic" -> {
                        val intent = Intent(this, JarvisForegroundService::class.java).apply {
                            action = JarvisForegroundService.ACTION_TOGGLE_MIC
                        }
                        ContextCompat.startForegroundService(this, intent)
                        result.success(JarvisForegroundService.micEnabled)
                    }
                    "isRunning" -> result.success(JarvisForegroundService.running)
                    "isMicOn" -> result.success(JarvisForegroundService.micEnabled)
                    "pauseMic" -> {
                        sendFgAction(JarvisForegroundService.ACTION_PAUSE_MIC)
                        result.success(true)
                    }
                    "resumeMic" -> {
                        sendFgAction(JarvisForegroundService.ACTION_RESUME_MIC)
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, speechChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "isAvailable" -> result.success(InAppSpeechRecognizer.isAvailable(this))
                    "cancel" -> {
                        InAppSpeechRecognizer.cancel()
                        result.success(true)
                    }
                    "listenOnce" -> {
                        val lang = call.argument<String>("lang") ?: "en-IN"
                        val timeoutMs = (call.argument<Number>("timeoutMs") ?: 12000).toLong()
                        InAppSpeechRecognizer.listenOnce(this, lang, timeoutMs, result)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, launcherChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "isInstalled" -> {
                        val pkg = call.argument<String>("package")
                        result.success(!pkg.isNullOrBlank() && isInstalled(pkg))
                    }
                    "openPackage" -> {
                        val pkg = call.argument<String>("package")
                        result.success(!pkg.isNullOrBlank() && openPackage(pkg))
                    }
                    "openCamera" -> result.success(openCamera())
                    "openUrlInApp" -> {
                        val pkg = call.argument<String>("package")
                        val url = call.argument<String>("url")
                        result.success(!url.isNullOrBlank() && openUrlInApp(pkg, url))
                    }
                    "openAppByName" -> {
                        val query = call.argument<String>("query") ?: ""
                        val entry = InstalledAppFinder.find(packageManager, query)
                        if (entry != null && openPackage(entry.packageName)) {
                            result.success(
                                hashMapOf(
                                    "opened" to true,
                                    "package" to entry.packageName,
                                    "label" to entry.label
                                )
                            )
                        } else {
                            result.success(hashMapOf("opened" to false))
                        }
                    }
                    "placeCall" -> {
                        val phone = call.argument<String>("phone") ?: ""
                        result.success(placeCall(phone))
                    }
                    "placeCallByContactName" -> {
                        val name = call.argument<String>("name") ?: ""
                        result.success(placeCallByContactName(name))
                    }
                    "bringToForeground" -> {
                        bringToForeground()
                        result.success(true)
                    }
                    "collapseNotificationShade" -> {
                        collapseNotificationShade()
                        result.success(true)
                    }
                    "sendWhatsApp" -> {
                        val phone = call.argument<String>("phone") ?: ""
                        val text = call.argument<String>("text") ?: ""
                        val autoSend = call.argument<Boolean>("autoSend") ?: true
                        result.success(sendWhatsApp(phone, text, autoSend))
                    }
                    "isAccessibilityEnabled" -> {
                        result.success(JarvisAccessibilityHelper.isEnabled(this))
                    }
                    "isRestrictedSettingsAllowed" -> {
                        result.success(JarvisAccessibilityHelper.isRestrictedSettingsAllowed(this))
                    }
                    "openAccessibilitySettings" -> {
                        JarvisAccessibilityHelper.openSetup(this)
                        result.success(JarvisAccessibilityHelper.setupHint(this))
                    }
                    "openAccessibilitySetup" -> {
                        JarvisAccessibilityHelper.openSetup(this)
                        result.success(JarvisAccessibilityHelper.setupHint(this))
                    }
                    "armAccountAutomation" -> {
                        val email = call.argument<String>("email") ?: ""
                        val password = call.argument<String>("password") ?: ""
                        val pkg = call.argument<String>("targetPackage")
                        val modeStr = (call.argument<String>("mode") ?: "auto").lowercase()
                        val mode = when (modeStr) {
                            "login" -> JarvisAccountAutomation.Mode.LOGIN
                            "register" -> JarvisAccountAutomation.Mode.REGISTER
                            else -> JarvisAccountAutomation.Mode.AUTO
                        }
                        JarvisAccountAutomation.arm(email, password, pkg, mode)
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "com.jarvis.assistant/tasker")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "isTaskerInstalled" -> result.success(TaskerBridge.isTaskerInstalled(packageManager))
                    "isAutoInputInstalled" -> result.success(TaskerBridge.isAutoInputInstalled(packageManager))
                    "runTask" -> {
                        val taskName = call.argument<String>("taskName") ?: ""
                        @Suppress("UNCHECKED_CAST")
                        val rawVars = call.argument<Map<String, Any>>("vars") ?: emptyMap()
                        val vars = rawVars.mapValues { it.value?.toString() ?: "" }
                        result.success(TaskerBridge.runTask(this, taskName, vars))
                    }
                    else -> result.notImplemented()
                }
            }
    }

    override fun onDestroy() {
        InAppSpeechRecognizer.cancel()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        relayHandled = false
        if (handleBackgroundLaunchRelay()) {
            relayHandled = true
            return
        }
        if (intent.getBooleanExtra(JarvisForegroundService.EXTRA_WAKE, false)) {
            JarvisEventBridge.send("wake")
        }
        intent.getStringExtra(JarvisForegroundService.EXTRA_VOICE_COMMAND)?.trim()?.let { cmd ->
            if (cmd.isNotEmpty()) {
                JarvisEventBridge.send("voice_command:$cmd")
            }
        }
    }

    override fun onResume() {
        super.onResume()
        collapseNotificationShade()
        if (!relayHandled) {
            relayHandled = handleBackgroundLaunchRelay()
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) collapseNotificationShade()
    }

    private fun collapseNotificationShade() {
        NotificationShadeController.collapseOnForeground(this)
    }

    /**
     * Foreground service brings JARVIS here to open the target app (BAL-safe), then goes to back.
     */
    private fun handleBackgroundLaunchRelay(): Boolean {
        val pkg = intent?.getStringExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE)?.trim().orEmpty()
        if (pkg.isEmpty()) return false
        intent.removeExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        @Suppress("DEPRECATION")
        window.addFlags(
            WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        )

        AppLaunchHelper.launchPackageDirect(this, pkg)
        NotificationShadeController.collapseOnForeground(this)
        Handler(Looper.getMainLooper()).postDelayed({
            try {
                moveTaskToBack(true)
            } catch (_: Exception) {
            }
        }, 1000)
        return true
    }

    private fun startForegroundService(micOn: Boolean) {
        if (!JarvisOpenOverlay.canDraw(this)) {
            JarvisOpenOverlay.openOverlaySettings(this)
        }
        val intent = Intent(this, JarvisForegroundService::class.java).apply {
            action = JarvisForegroundService.ACTION_START
            putExtra(JarvisForegroundService.EXTRA_MIC_ON, micOn)
        }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun stopForegroundService() {
        val intent = Intent(this, JarvisForegroundService::class.java).apply {
            action = JarvisForegroundService.ACTION_STOP
        }
        startService(intent)
    }

    private fun sendFgAction(action: String) {
        val intent = Intent(this, JarvisForegroundService::class.java).apply { this.action = action }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun isInstalled(packageName: String): Boolean {
        return try {
            packageManager.getPackageInfo(packageName, 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
    }

    private fun openPackage(packageName: String): Boolean {
        return AppLaunchHelper.launchApp(this, packageName)
    }

    private fun openUrlInApp(packageName: String?, url: String): Boolean {
        val uri = try {
            Uri.parse(url)
        } catch (_: Exception) {
            return false
        }
        val view = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (!packageName.isNullOrBlank()) setPackage(packageName)
        }
        return try {
            startActivity(view)
            true
        } catch (_: Exception) {
            if (!packageName.isNullOrBlank()) {
                val generic = Intent(Intent.ACTION_VIEW, uri).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                return try {
                    startActivity(generic)
                    true
                } catch (_: Exception) {
                    false
                }
            }
            false
        }
    }

    private fun bringToForeground() {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        startActivity(intent)
        Handler(Looper.getMainLooper()).postDelayed({
            collapseNotificationShade()
        }, 120)
    }

    /** Background voice: find contact on device and auto-dial. */
    private fun placeCallByContactName(name: String): String {
        val hasContacts = ActivityCompat.checkSelfPermission(
            this,
            Manifest.permission.READ_CONTACTS
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasContacts) return "no_contacts_permission"

        val phone = ContactPhoneFinder.findPhone(contentResolver, name)
            ?: return "not_found"

        bringToForeground()
        return placeCall(phone)
    }

    private fun placeCall(phone: String): String {
        val normalized = phone.replace(Regex("[^+0-9]"), "")
        if (normalized.length < 8) return "failed"
        val uri = Uri.parse("tel:$normalized")
        val canCall = ActivityCompat.checkSelfPermission(
            this,
            Manifest.permission.CALL_PHONE
        ) == PackageManager.PERMISSION_GRANTED
        val action = if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
        return try {
            val intent = Intent(action, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            if (canCall) "direct" else "dialer"
        } catch (_: Exception) {
            "failed"
        }
    }

    private fun sendWhatsApp(phone: String, text: String, autoSend: Boolean): Boolean {
        val digits = phone.replace(Regex("[^0-9]"), "")
        if (digits.length < 10) return false
        val pkg = when {
            isInstalled("com.whatsapp") -> "com.whatsapp"
            isInstalled("com.whatsapp.w4b") -> "com.whatsapp.w4b"
            else -> null
        } ?: return false

        if (autoSend && JarvisAccessibilityHelper.isEnabled(this)) {
            JarvisAccessibilityService.armWhatsAppSend()
        }

        val uri = Uri.parse(
            if (text.isBlank()) "https://wa.me/$digits"
            else "https://wa.me/$digits?text=${Uri.encode(text)}"
        )
        val view = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            setPackage(pkg)
        }
        return try {
            startActivity(view)
            true
        } catch (_: Exception) {
            JarvisAccessibilityService.disarmWhatsApp()
            false
        }
    }

    private fun openCamera(): Boolean {
        val cameraPkgs = listOf(
            "com.sec.android.app.camera",
            "com.google.android.GoogleCamera",
            "com.android.camera2",
            "com.android.camera",
            "org.codeaurora.snapcam",
            "com.miui.camera",
            "com.oppo.camera",
            "com.oneplus.camera",
            "com.vivo.camera",
            "com.huawei.camera"
        )
        for (pkg in cameraPkgs) {
            if (openPackage(pkg)) return true
        }
        return try {
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (intent.resolveActivity(packageManager) != null) {
                startActivity(intent)
                true
            } else false
        } catch (_: Exception) {
            false
        }
    }
}
