import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import '../config.dart';

/// Gemini cloud STT — auto-stops when you finish speaking (silence detection).
class JarvisStt {
  JarvisStt({http.Client? client, AudioRecorder? recorder})
      : _client = client ?? http.Client(),
        _recorder = recorder ?? AudioRecorder();

  final http.Client _client;
  final AudioRecorder _recorder;

  bool _recording = false;
  String? _path;
  StreamSubscription<Amplitude>? _ampSub;
  Timer? _maxTimer;
  VoidCallback? _onAutoStop;
  VoidCallback? _onSpeechDetected;

  SttListenMode _mode = SttListenMode.normal;
  int _noSpeechTimeoutMs = 6000;

  static const double _speechDb = -40;
  static const double _silenceDb = -46;
  static const int _tickMs = 50;
  static const int _minSpeechMs = 250;

  // Stop quickly after you finish speaking (~0.4s silence), then transcribe.
  static const int _silenceAfterSpeechMs = 450;
  static const int _maxTotalMs = 30000;

  bool get isRecording => _recording;
  int _speechAccum = 0;
  int _silenceAccum = 0;
  int _noSpeechAccum = 0;
  bool _heardSpeech = false;

  Future<bool> get isAvailable async {
    try {
      final r = await _client.get(Uri.parse('${JarvisConfig.baseUrl}/api/stt/status'));
      if (r.statusCode != 200) return false;
      final d = jsonDecode(r.body) as Map<String, dynamic>;
      return d['available'] == true;
    } catch (_) {
      return false;
    }
  }

  Future<bool> hasMicPermission() => _recorder.hasPermission();

  /// Tap mic once — stops automatically after silence (or wake-mode caps).
  Future<void> startRecordingWithAutoStop({
    required VoidCallback onAutoStop,
    SttListenMode mode = SttListenMode.normal,
    VoidCallback? onSpeechDetected,
    int noSpeechTimeoutMs = 6000,
  }) async {
    if (_recording) return;
    _mode = mode;
    _onAutoStop = onAutoStop;
    _onSpeechDetected = onSpeechDetected;
    _noSpeechTimeoutMs = noSpeechTimeoutMs;
    _heardSpeech = false;
    _speechAccum = 0;
    _silenceAccum = 0;
    _noSpeechAccum = 0;

    final dir = await getTemporaryDirectory();
    _path = '${dir.path}/jarvis_${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _recorder.start(
      const RecordConfig(encoder: AudioEncoder.aacLc, sampleRate: 16000, numChannels: 1, bitRate: 64000),
      path: _path!,
    );
    _recording = true;

    _ampSub = _recorder.onAmplitudeChanged(const Duration(milliseconds: _tickMs)).listen((amp) {
      final db = amp.current;
      if (db >= _speechDb) {
        if (!_heardSpeech) _onSpeechDetected?.call();
        _heardSpeech = true;
        _speechAccum += _tickMs;
        _silenceAccum = 0;
        _noSpeechAccum = 0;
      } else if (_heardSpeech && db < _silenceDb) {
        _silenceAccum += _tickMs;
        if (_speechAccum >= _minSpeechMs && _silenceAccum >= _silenceAfterSpeechMs) {
          _triggerAutoStop();
        }
      } else if (!_heardSpeech) {
        _noSpeechAccum += _tickMs;
        if (_noSpeechAccum >= _noSpeechTimeoutMs) {
          _triggerAutoStop();
        }
      }
    });

    _maxTimer = Timer(const Duration(milliseconds: _maxTotalMs), () {
      if (_recording) _triggerAutoStop();
    });
  }

  void _triggerAutoStop() {
    if (!_recording) return;
    _cleanupListeners();
    final cb = _onAutoStop;
    _onAutoStop = null;
    cb?.call();
  }

  void _cleanupListeners() {
    _ampSub?.cancel();
    _ampSub = null;
    _maxTimer?.cancel();
    _maxTimer = null;
  }

  Future<String?> stopAndTranscribe({String lang = 'en-IN'}) async {
    if (!_recording) return null;
    _recording = false;
    _cleanupListeners();
    final path = await _recorder.stop();
    final filePath = path ?? _path;
    _path = null;
    if (filePath == null || !File(filePath).existsSync()) return null;
    try {
      return await _transcribeFile(filePath, lang: lang);
    } finally {
      try {
        await File(filePath).delete();
      } catch (_) {}
    }
  }

  Future<void> cancel() async {
    _cleanupListeners();
    _onAutoStop = null;
    if (!_recording) return;
    _recording = false;
    final path = await _recorder.stop();
    final p = path ?? _path;
    _path = null;
    if (p != null) {
      try {
        await File(p).delete();
      } catch (_) {}
    }
  }

  /// Reject Gemini noise tags, prompt echo, and other non-commands.
  static String? sanitizeTranscript(String? raw) {
    if (raw == null) return null;
    var t = raw.trim();
    if (t.isEmpty) return null;
    final lower = t.toLowerCase();

    if (RegExp(
            r'^\[(unclear|no speech|vehicle sound|noise|silence|inaudible|music|background noise)\]\.?$',
            caseSensitive: false)
        .hasMatch(lower)) {
      return null;
    }
    if (lower == 'no speech' || lower == '[no speech detected]') return null;
    if (lower.contains('speech-to-text engine') ||
        lower.contains('transcribe the audio verbatim') ||
        lower.startsWith('you are a speech-to-text')) {
      return null;
    }
    if (lower == 'vehicle sound detected.' || lower == 'vehicle sound detected') {
      return null;
    }
    return t;
  }

  Future<String?> _transcribeFile(String path, {required String lang}) async {
    final bytes = await File(path).readAsBytes();
    if (bytes.length < 500) return null;
    final b64 = base64Encode(bytes);
    final res = await _client
        .post(
          Uri.parse('${JarvisConfig.baseUrl}/api/stt/transcribe'),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({
            'audio': b64,
            'mimeType': 'audio/mp4',
            'lang': lang,
            'emailHint': true,
          }),
        )
        .timeout(const Duration(seconds: 90));
    if (res.statusCode != 200) {
      final err = jsonDecode(res.body);
      throw Exception(err is Map ? (err['error'] ?? res.body) : res.body);
    }
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final t = (data['transcript'] as String? ?? '').trim();
    return sanitizeTranscript(t.isEmpty ? null : t);
  }

  Future<void> dispose() async {
    await cancel();
    await _recorder.dispose();
    _client.close();
  }
}

enum SttListenMode { normal, wake }
