import 'dart:async';

import 'package:flutter/services.dart';

/// Native foreground service — notification with Mic ON/OFF and Close (X).
class JarvisFgService {
  static const _method = MethodChannel('com.jarvis.assistant/foreground');
  static const _events = EventChannel('com.jarvis.assistant/foreground_events');

  static Stream<String>? _stream;

  static Stream<String> get events {
    _stream ??= _events.receiveBroadcastStream().map((e) => e.toString());
    return _stream!;
  }

  static Future<void> start({bool micOn = true}) async {
    await _method.invokeMethod<void>('start', {'micOn': micOn});
  }

  static Future<void> stop() async {
    await _method.invokeMethod<void>('stop');
  }

  static Future<void> toggleMic() async {
    await _method.invokeMethod<void>('toggleMic');
  }

  static Future<bool> isRunning() async {
    return await _method.invokeMethod<bool>('isRunning') ?? false;
  }

  static Future<bool> isMicOn() async {
    return await _method.invokeMethod<bool>('isMicOn') ?? false;
  }

  /// Free the mic for Gemini cloud STT (avoids clash with wake-word recognizer).
  static Future<void> pauseMic() async {
    try {
      await _method.invokeMethod<void>('pauseMic');
    } catch (_) {}
  }

  static Future<void> resumeMic() async {
    try {
      await _method.invokeMethod<void>('resumeMic');
    } catch (_) {}
  }
}
