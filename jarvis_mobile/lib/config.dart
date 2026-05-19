/// JARVIS backend — same server as web (Render or local).
class JarvisConfig {
  /// Production Render URL. For local dev on emulator use http://10.0.2.2:3000
  static const String baseUrl = String.fromEnvironment(
    'JARVIS_URL',
    defaultValue: 'https://jarvis-yzvc.onrender.com',
  );

  static String get chatUrl => '$baseUrl/api/jarvis/chat';
  static String jobUrl(String id) => '$baseUrl/api/rfq/job/$id';
  static String get sttUrl => '$baseUrl/api/stt/transcribe';
  static String get ttsUrl => '$baseUrl/api/tts/speak';
  static String get homeUrl => baseUrl;
}
