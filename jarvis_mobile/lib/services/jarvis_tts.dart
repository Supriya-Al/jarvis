import 'dart:convert';

import 'package:audioplayers/audioplayers.dart';
import 'package:http/http.dart' as http;

import '../config.dart';

/// Same Edge TTS as the website (`/api/tts/speak`).
class JarvisTts {
  JarvisTts({http.Client? client, AudioPlayer? player})
      : _client = client ?? http.Client(),
        _player = player ?? AudioPlayer();

  final http.Client _client;
  final AudioPlayer _player;

  String summarizeForSpeech(String text) {
    final t = text.replaceAll('\n', ' ').replaceAll(RegExp(r'[*_#`~]'), '').trim();
    if (t.isEmpty) return 'Done, sir.';
    if (t.length <= 280) return t;
    if (t.toLowerCase().contains('supplier sourcing complete')) {
      return 'Supplier sourcing complete, sir. Scroll for full details.';
    }
    return '${t.substring(0, 277)}…';
  }

  Future<void> stop() async {
    try {
      await _player.stop();
    } catch (_) {}
  }

  Future<void> speak(String text, {String lang = 'en'}) async {
    final line = summarizeForSpeech(text);
    if (line.isEmpty) return;
    try {
      final res = await _client
          .post(
            Uri.parse('${JarvisConfig.baseUrl}/api/tts/speak'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'text': line, 'lang': lang}),
          )
          .timeout(const Duration(seconds: 45));
      if (res.statusCode != 200) return;
      await _player.stop();
      await _player.play(BytesSource(res.bodyBytes));
    } catch (_) {}
  }

  Future<void> dispose() async {
    await stop();
    await _player.dispose();
    _client.close();
  }
}
