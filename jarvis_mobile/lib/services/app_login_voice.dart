import 'app_account_auto_voice.dart';

/// "Open [app] and login" — delegates to [AppAccountAutoVoice].
class AppLoginVoice {
  static bool shouldHandle(String phrase) =>
      AppAccountAutoVoice.shouldHandleLogin(phrase);

  static Future<String> execute(String phrase) =>
      AppAccountAutoVoice.executeLogin(phrase);
}
