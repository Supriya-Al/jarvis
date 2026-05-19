import 'app_launcher.dart';
import 'tasker_bridge.dart';

/// Shared open-app + Tasker step for login/register voice flows.
class AppAccountHelpers {
  static bool isBlockedPhrase(String t) {
    return RegExp(r'\b(send|message|call|text|sms)\b', caseSensitive: false).hasMatch(t);
  }

  static String? parseAppPart(RegExp pattern, String phrase) {
    final m = pattern.firstMatch(phrase.trim());
    if (m == null) return null;
    var appPart = _clean(m.group(1)!);
    appPart = appPart.replaceAll(RegExp(r'\s+app$', caseSensitive: false), '').trim();
    return appPart.isEmpty ? null : appPart;
  }

  static Future<({String appKey, String openMsg})?> openAppAndWait(String appPart) async {
    final openPhrase = 'open $appPart';
    final openMsg = await AppLauncher.openByVoice(openPhrase);
    if (openMsg.toLowerCase().contains('could not open')) {
      return null;
    }
    await Future<void>.delayed(const Duration(milliseconds: 2800));
    final appKey = AppLauncher.matchAppName(openPhrase) ?? appPart;
    return (appKey: appKey, openMsg: openMsg);
  }

  static Future<bool> requireTasker(String taskName) async {
    return TaskerBridge.isTaskerInstalled();
  }

  static String _clean(String s) {
    return s
        .replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
  }
}
