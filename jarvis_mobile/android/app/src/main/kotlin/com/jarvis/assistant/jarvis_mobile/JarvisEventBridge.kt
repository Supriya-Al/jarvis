package com.jarvis.assistant.jarvis_mobile

import io.flutter.plugin.common.EventChannel

/** Forwards foreground service events to Flutter EventChannel. */
object JarvisEventBridge {
    private var sink: EventChannel.EventSink? = null

    fun setSink(eventSink: EventChannel.EventSink?) {
        sink = eventSink
    }

    fun send(event: String) {
        sink?.success(event)
    }
}
