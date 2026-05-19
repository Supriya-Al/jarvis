import '../login_config.dart';
import 'app_account_helpers.dart';
import 'jarvis_credentials.dart';
import 'tasker_bridge.dart';

/// "Open [app] and register" — opens app, strong password, Tasker+AutoInput signup UI.
class AppRegisterVoice {
  static final RegExp _openAndRegister = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+(?:register|sign\s*up|create\s+(?:an?\s+)?account)\s*$',
    caseSensitive: false,
  );

  static bool shouldHandle(String phrase) {
    final t = phrase.trim();
    if (t.isEmpty) return false;
    if (!_openAndRegister.hasMatch(t)) return false;
    return !AppAccountHelpers.isBlockedPhrase(t);
  }

  static Future<String> execute(String phrase) async {
    final appPart = AppAccountHelpers.parseAppPart(_openAndRegister, phrase);
    if (appPart == null) {
      return 'Say: open Alibaba app and register, sir.';
    }

    if (!JarvisLoginConfig.isConfigured) {
      return 'Email not set in login_config.dart, sir.';
    }

    if (!await AppAccountHelpers.requireTasker(TaskerBridge.taskAppRegister)) {
      return 'Install Tasker and create "${TaskerBridge.taskAppRegister}" '
          '(see tasker/TASKER_SETUP.txt), sir.';
    }

    final opened = await AppAccountHelpers.openAppAndWait(appPart);
    if (opened == null) {
      return 'Could not open $appPart, sir.';
    }

    final email = JarvisLoginConfig.email;
    final password = await JarvisCredentials.passwordForApp(opened.appKey);

    final ok = await TaskerBridge.runTask(
      TaskerBridge.taskAppRegister,
      vars: {
        'command': 'register_email',
        'app': opened.appKey,
        'email': email,
        'password': password,
        'login_method': 'email',
      },
    );

    const otpNote =
        'If the app asks for SMS or email OTP or captcha, complete that step yourself, sir.';

    if (!ok) {
      return 'Opened $appPart. Tasker register task failed — check '
          '"${TaskerBridge.taskAppRegister}". $otpNote';
    }

    return 'Opened $appPart, register started with $email. '
        'A strong password is saved on this phone for ${opened.appKey}. $otpNote';
  }
}
