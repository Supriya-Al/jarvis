import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;

/// Background "Hey Jarvis" wake word (while app minimized — needs foreground service on Android).
class JarvisWakeService {
  JarvisWakeService();

  final stt.SpeechToText _speech = stt.SpeechToText();
  bool _enabled = false;
  bool _listening = false;
  bool _activated = false;
  Timer? _idleTimer;
  VoidCallback? _onWake;

  bool get isEnabled => _enabled;

  Future<bool> init() async {
    return _speech.initialize(
      onError: (_) {},
      onStatus: (s) {
        if (s == 'done' || s == 'notListening') {
          _listening = false;
          if (_enabled && !_activated) _scheduleListenRestart();
        }
      },
    );
  }

  Future<void> setEnabled(bool on, {required VoidCallback onWake}) async {
    _onWake = onWake;
    if (on) {
      final ok = await init();
      if (!ok) return;
      _enabled = true;
      _activated = false;
      await _startWakeListen();
    } else {
      _enabled = false;
      _activated = false;
      _idleTimer?.cancel();
      try {
        await _speech.stop();
      } catch (_) {}
      _listening = false;
    }
  }

  void _resetIdleTimer() {
    _idleTimer?.cancel();
    _idleTimer = Timer(const Duration(minutes: 1), () {
      if (_enabled && !_activated) {
        _enabled = false;
        try {
          _speech.stop();
        } catch (_) {}
      }
    });
  }

  void _scheduleListenRestart() {
    if (!_enabled || _activated) return;
    Future<void>.delayed(const Duration(milliseconds: 400), () {
      if (_enabled && !_listening && !_activated) _startWakeListen();
    });
  }

  Future<void> _startWakeListen() async {
    if (!_enabled || _listening || _activated) return;
    _listening = true;
    _resetIdleTimer();
    await _speech.listen(
      onResult: (r) {
        final t = r.recognizedWords.toLowerCase();
        if (t.contains('hey jarvis') || t.contains('hay jarvis') || t.contains('hello jarvis')) {
          _activated = true;
          _enabled = false;
          try {
            _speech.stop();
          } catch (_) {}
          _listening = false;
          _onWake?.call();
        }
      },
      listenFor: const Duration(minutes: 2),
      pauseFor: const Duration(seconds: 3),
      localeId: 'en_IN',
      listenOptions: stt.SpeechListenOptions(
        partialResults: true,
        cancelOnError: false,
      ),
    );
  }

  void markCommandDone() {
    _activated = false;
    if (_enabled) _scheduleListenRestart();
  }
}
