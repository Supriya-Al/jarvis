import 'dart:io';

import 'package:flutter/services.dart';

import 'jarvis_stt.dart';

/// One-shot Android speech recognition (in-app fast path).
class JarvisAndroidStt {
  static const _channel = MethodChannel('com.jarvis.assistant/speech');

  static Future<bool> get isAvailable async {
    if (!Platform.isAndroid) return false;
    try {
      return await _channel.invokeMethod<bool>('isAvailable') ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<void> cancel() async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<void>('cancel');
    } catch (_) {}
  }

  /// Returns sanitized transcript or failure (caller should fall back to Gemini STT).
  static Future<AndroidListenResult> listenOnce({
    String lang = 'en-IN',
    int timeoutMs = 12000,
  }) async {
    if (!Platform.isAndroid) {
      return const AndroidListenResult(ok: false, error: 'not_android');
    }
    try {
      final r = await _channel.invokeMethod<Map<Object?, Object?>>('listenOnce', {
        'lang': lang,
        'timeoutMs': timeoutMs,
      });
      if (r == null) {
        return const AndroidListenResult(ok: false, error: 'null_response');
      }
      final ok = r['ok'] == true;
      if (!ok) {
        return AndroidListenResult(ok: false, error: r['error'] as String? ?? 'failed');
      }
      final raw = (r['transcript'] as String? ?? '').trim();
      final text = JarvisStt.sanitizeTranscript(raw.isEmpty ? null : raw);
      if (text == null || text.isEmpty) {
        return const AndroidListenResult(ok: false, error: 'empty_transcript');
      }
      return AndroidListenResult(ok: true, transcript: text);
    } catch (e) {
      return AndroidListenResult(ok: false, error: e.toString());
    }
  }
}

class AndroidListenResult {
  const AndroidListenResult({required this.ok, this.transcript, this.error});
  final bool ok;
  final String? transcript;
  final String? error;
}
