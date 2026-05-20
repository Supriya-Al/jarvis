import 'app_account_auto_voice.dart';

/// "Open [app] and register" — delegates to [AppAccountAutoVoice].
class AppRegisterVoice {
  static bool shouldHandle(String phrase) =>
      AppAccountAutoVoice.shouldHandleRegister(phrase);

  static Future<String> execute(String phrase) =>
      AppAccountAutoVoice.executeRegister(phrase);
}
