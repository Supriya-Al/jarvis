import '../login_config.dart';
import 'app_account_helpers.dart';
import 'jarvis_credentials.dart';
import 'native_launcher.dart';
import 'tasker_bridge.dart';
import 'voice_credentials_parser.dart';

/// Auto login or register: opens app, fills email/password via Accessibility (Tasker fallback).
class AppAccountAutoVoice {
  static final RegExp _openAndLogin = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+(?:log\s*in|sign\s*in)(?:\s+(?:with\s+)?(?:my\s+)?(?:email|e-?mail|mail|gmail))?\s*$',
    caseSensitive: false,
  );

  static final RegExp _openAndRegister = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+(?:register|sign\s*up|create\s+(?:an?\s+)?account)\s*$',
    caseSensitive: false,
  );

  static final RegExp _openAutoAccount = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+(?:auto\s+)?(?:log\s*in\s+or\s+register|register\s+or\s+log\s*in|sign\s*in\s+or\s+sign\s*up)\s*$',
    caseSensitive: false,
  );

  static bool shouldHandleLogin(String phrase) =>
      _openAndLogin.hasMatch(phrase.trim()) && !AppAccountHelpers.isBlockedPhrase(phrase);

  static bool shouldHandleRegister(String phrase) =>
      _openAndRegister.hasMatch(phrase.trim()) && !AppAccountHelpers.isBlockedPhrase(phrase);

  static bool shouldHandleAuto(String phrase) =>
      _openAutoAccount.hasMatch(phrase.trim()) && !AppAccountHelpers.isBlockedPhrase(phrase);

  static bool shouldHandle(String phrase) =>
      shouldHandleLogin(phrase) || shouldHandleRegister(phrase) || shouldHandleAuto(phrase);

  static Future<String> executeLogin(String phrase) =>
      _run(phrase, _openAndLogin, 'login');

  static Future<String> executeRegister(String phrase) =>
      _run(phrase, _openAndRegister, 'register');

  static Future<String> executeAuto(String phrase) =>
      _run(phrase, _openAutoAccount, 'auto');

  static Future<String> _run(
    String phrase,
    RegExp pattern,
    String mode,
  ) async {
    final appPart = AppAccountHelpers.parseAppPart(pattern, phrase);
    if (appPart == null) {
      return 'Say: open Alibaba app and login, or open Alibaba and register, sir.';
    }

    final voiceCreds = VoiceCredentialsParser.parse(phrase);
    if (!voiceCreds.isComplete && !JarvisLoginConfig.isConfigured) {
      return 'Say email and password in your command, or set kLoginEmail in login_config.dart, sir.';
    }

    if (!await NativeLauncher.isAccessibilityEnabled()) {
      await NativeLauncher.openAccessibilitySettings();
      return 'Enable JARVIS in Accessibility once — then login and register run automatically, sir.';
    }

    final openResult = await AppAccountHelpers.openAppWithPackage(appPart);
    if (openResult == null) {
      return 'Could not open $appPart, sir.';
    }

    final email = voiceCreds.email ?? JarvisLoginConfig.email;
    final password = voiceCreds.password ??
        (JarvisLoginConfig.hasConfiguredPassword
            ? JarvisLoginConfig.configuredPassword
            : await JarvisCredentials.passwordForApp(openResult.appKey));

    await NativeLauncher.armAccountAutomation(
      email: email,
      password: password,
      targetPackage: openResult.package,
      mode: mode,
    );

    await _taskerFallback(mode, openResult.appKey, email, password);

    const otp =
        'Complete OTP or captcha on screen if asked — credentials are typed automatically, sir.';

    if (mode == 'register') {
      return 'Opened ${openResult.label}. Registering with $email. $otp';
    }
    if (mode == 'auto') {
      return 'Opened ${openResult.label}. Logging in or registering with $email automatically. $otp';
    }
    return 'Opened ${openResult.label}. Logging in with $email automatically. $otp';
  }

  static Future<void> _taskerFallback(
    String mode,
    String appKey,
    String email,
    String password,
  ) async {
    if (!await TaskerBridge.isTaskerInstalled()) return;
    final task = mode == 'register'
        ? TaskerBridge.taskAppRegister
        : TaskerBridge.taskAppLogin;
    await TaskerBridge.runTask(
      task,
      vars: {
        'command': mode == 'register' ? 'register_email' : 'login_email',
        'app': appKey,
        'email': email,
        'password': password,
        'login_method': 'email',
      },
    );
  }
}
