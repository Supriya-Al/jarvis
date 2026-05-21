package com.jarvis.assistant.jarvis_mobile

import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.WindowManager
import android.widget.TextView
/**
 * Floating "Open [app]" chip when OEM blocks silent launch — one tap on screen (no notification shade).
 */
object JarvisOpenOverlay {

    private const val TAG = "JarvisOverlay"
    private const val DISMISS_MS = 18_000L

    private val handler = Handler(Looper.getMainLooper())
    private var view: TextView? = null
    private var wm: WindowManager? = null
    private var pendingPackage: String? = null

    fun canDraw(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    fun openOverlaySettings(context: Context) {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}")
        ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
        try {
            context.startActivity(intent)
        } catch (_: Exception) {
        }
    }

    fun show(context: Context, label: String, packageName: String) {
        if (!canDraw(context)) {
            Log.i(TAG, "overlay permission missing")
            return
        }
        handler.post {
            dismiss()
            pendingPackage = packageName
            val app = context.applicationContext
            wm = app.getSystemService(WindowManager::class.java)
            val chip = TextView(app).apply {
                text = "Open $label"
                setTextColor(0xFFFFFFFF.toInt())
                setBackgroundColor(0xE6003A55.toInt())
                setPadding(48, 32, 48, 32)
                textSize = 15f
                setOnClickListener {
                    val pkg = pendingPackage ?: return@setOnClickListener
                    dismiss()
                    val relay = Intent(app, OpenAppRelayActivity::class.java).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                        putExtra(AppLaunchHelper.EXTRA_LAUNCH_PACKAGE, pkg)
                    }
                    try {
                        app.startActivity(relay)
                    } catch (_: Exception) {
                        try {
                            AppLaunchHelper.pendingIntentForOpenApp(app, pkg).send()
                        } catch (_: Exception) {
                        }
                    }
                }
            }
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }
            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                y = 120
            }
            try {
                wm?.addView(chip, params)
                view = chip
                handler.postDelayed({ dismiss() }, DISMISS_MS)
                Log.i(TAG, "overlay shown for $label")
            } catch (e: Exception) {
                Log.w(TAG, "overlay add failed: ${e.message}")
            }
        }
    }

    fun dismiss() {
        handler.post {
            pendingPackage = null
            val v = view ?: return@post
            try {
                wm?.removeView(v)
            } catch (_: Exception) {
            }
            view = null
        }
    }
}
