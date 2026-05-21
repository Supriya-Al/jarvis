/// Email used for "open [app] and login" voice commands (Tasker types it via AutoInput).
///
/// Option A — set here (do not commit real email if repo is public):
///   static const kLoginEmail = 'you@example.com';
///
/// Option B — build flag:
///   flutter build apk --dart-define=JARVIS_LOGIN_EMAIL=you@example.com
///
/// Password: leave empty to auto-generate per app (encrypted on device).
/// Or set kLoginPassword / --dart-define=JARVIS_LOGIN_PASSWORD for your real app password.
class JarvisLoginConfig {
  static const String _fromDefine = String.fromEnvironment(
    'JARVIS_LOGIN_EMAIL',
    defaultValue: '',
  );

  static const String _passDefine = String.fromEnvironment(
    'JARVIS_LOGIN_PASSWORD',
    defaultValue: '',
  );

  /// Fill this if you are not using --dart-define.
  /// Prefer --dart-define=JARVIS_LOGIN_EMAIL=... for builds; do not commit passwords here.
  static const String kLoginEmail = 'supriyaarivumani2002@gmail.com';

  /// Optional: your existing app password (Alibaba etc.). Empty = auto-generate on register.
  static const String kLoginPassword = '';

  static String get email {
    final a = _fromDefine.trim();
    if (a.isNotEmpty) return a;
    return kLoginEmail.trim();
  }

  static String get configuredPassword {
    final p = _passDefine.trim();
    if (p.isNotEmpty) return p;
    return kLoginPassword.trim();
  }

  static bool get hasConfiguredPassword => configuredPassword.isNotEmpty;

  static bool get isConfigured => email.isNotEmpty;
}
