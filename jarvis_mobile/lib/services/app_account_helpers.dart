import 'app_launcher.dart';
import 'native_launcher.dart';

/// Shared open-app helpers for login/register voice flows.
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

  /// Opens app and returns package name for accessibility targeting.
  static Future<({String appKey, String label, String? package})?> openAppWithPackage(
    String appPart,
  ) async {
    final openPhrase = 'open $appPart';
    final byName = await NativeLauncher.openAppByName(appPart);
    if (byName.opened) {
      final appKey = AppLauncher.matchAppName(openPhrase) ?? appPart;
      return (
        appKey: appKey,
        label: byName.label ?? appPart,
        package: byName.package,
      );
    }

    final msg = await AppLauncher.openByVoice(openPhrase);
    if (msg.toLowerCase().contains('could not open')) return null;

    await Future<void>.delayed(const Duration(milliseconds: 2800));
    final appKey = AppLauncher.matchAppName(openPhrase) ?? appPart;
    final pkgs = AppLauncher.packagesFor(appKey);
    return (
      appKey: appKey,
      label: appPart,
      package: pkgs?.isNotEmpty == true ? pkgs!.first : null,
    );
  }

  static String _clean(String s) {
    return s
        .replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
  }
}
