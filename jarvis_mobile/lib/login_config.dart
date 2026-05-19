/// Email used for "open [app] and login" voice commands (Tasker types it via AutoInput).
///
/// Option A — set here (do not commit real email if repo is public):
///   static const kLoginEmail = 'you@example.com';
///
/// Option B — build flag:
///   flutter build apk --dart-define=JARVIS_LOGIN_EMAIL=you@example.com
///
/// Passwords are auto-generated per app and stored encrypted on the phone (not in git).
class JarvisLoginConfig {
  static const String _fromDefine = String.fromEnvironment(
    'JARVIS_LOGIN_EMAIL',
    defaultValue: '',
  );

  /// Fill this if you are not using --dart-define.
  static const String kLoginEmail = 'avinashmani2003@gmail.com';

  static String get email {
    final a = _fromDefine.trim();
    if (a.isNotEmpty) return a;
    return kLoginEmail.trim();
  }

  static bool get isConfigured => email.isNotEmpty;
}
