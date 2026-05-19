package com.jarvis.assistant.jarvis_mobile

import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val launcherChannel = "com.jarvis.assistant/app_launcher"
    private val foregroundChannel = "com.jarvis.assistant/foreground"
    private val foregroundEvents = "com.jarvis.assistant/foreground_events"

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
                    else -> result.notImplemented()
                }
            }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(JarvisForegroundService.EXTRA_WAKE, false)) {
            JarvisEventBridge.send("wake")
        }
    }

    private fun startForegroundService(micOn: Boolean) {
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

    private fun isInstalled(packageName: String): Boolean {
        return try {
            packageManager.getPackageInfo(packageName, 0)
            true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
    }

    private fun openPackage(packageName: String): Boolean {
        val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        startActivity(intent)
        return true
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
