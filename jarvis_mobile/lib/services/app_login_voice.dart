import '../login_config.dart';
import 'app_account_helpers.dart';
import 'jarvis_credentials.dart';
import 'tasker_bridge.dart';

/// "Open [app] and login" — opens app, email + saved/generated password via Tasker.
class AppLoginVoice {
  static final RegExp _openAndLogin = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+(?:log\s*in|sign\s*in)(?:\s+(?:with\s+)?(?:my\s+)?(?:email|e-?mail|mail|gmail))?\s*$',
    caseSensitive: false,
  );

  static bool shouldHandle(String phrase) {
    final t = phrase.trim();
    if (t.isEmpty) return false;
    if (!_openAndLogin.hasMatch(t)) return false;
    return !AppAccountHelpers.isBlockedPhrase(t);
  }

  static Future<String> execute(String phrase) async {
    final appPart = AppAccountHelpers.parseAppPart(_openAndLogin, phrase);
    if (appPart == null) {
      return 'Say: open Alibaba app and login, sir.';
    }

    if (!JarvisLoginConfig.isConfigured) {
      return 'Email not set in login_config.dart, sir.';
    }

    if (!await AppAccountHelpers.requireTasker(TaskerBridge.taskAppLogin)) {
      return 'Install Tasker and create "${TaskerBridge.taskAppLogin}" '
          '(see tasker/TASKER_SETUP.txt), sir.';
    }

    final opened = await AppAccountHelpers.openAppAndWait(appPart);
    if (opened == null) {
      return 'Could not open $appPart, sir.';
    }

    final email = JarvisLoginConfig.email;
    final password = await JarvisCredentials.passwordForApp(opened.appKey);

    final ok = await TaskerBridge.runTask(
      TaskerBridge.taskAppLogin,
      vars: {
        'command': 'login_email',
        'app': opened.appKey,
        'email': email,
        'password': password,
        'login_method': 'email',
      },
    );

    if (!ok) {
      return 'Opened $appPart. Tasker login task failed — check '
          '"${TaskerBridge.taskAppLogin}", sir.';
    }

    return 'Opened $appPart and logging in with $email, sir.';
  }
}
