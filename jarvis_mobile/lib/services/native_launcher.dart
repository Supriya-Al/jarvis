import 'package:flutter/services.dart';

enum PlaceCallResult { direct, dialer, failed }

enum PlaceCallByNameResult { direct, dialer, notFound, noContactsPermission, failed }

/// Opens apps via Android PackageManager (no "Open with" chooser).
class NativeLauncher {
  static const _channel = MethodChannel('com.jarvis.assistant/app_launcher');

  static Future<bool> isInstalled(String package) async {
    try {
      return await _channel.invokeMethod<bool>('isInstalled', {'package': package}) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> openPackage(String package) async {
    try {
      return await _channel.invokeMethod<bool>('openPackage', {'package': package}) ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> openCamera() async {
    try {
      return await _channel.invokeMethod<bool>('openCamera') ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Try each package until one launches.
  static Future<bool> openFirst(List<String> packages) async {
    for (final pkg in packages) {
      if (await openPackage(pkg)) return true;
    }
    return false;
  }

  /// Search installed apps on the phone and open the best label/package match.
  static Future<InstalledAppOpenResult> openAppByName(String query) async {
    try {
      final r = await _channel.invokeMethod<Map<Object?, Object?>>('openAppByName', {
        'query': query,
      });
      if (r == null) return const InstalledAppOpenResult(opened: false);
      return InstalledAppOpenResult(
        opened: r['opened'] == true,
        package: r['package'] as String?,
        label: r['label'] as String?,
      );
    } catch (_) {
      return const InstalledAppOpenResult(opened: false);
    }
  }

  /// Bring JARVIS activity to front (needed for auto-dial from background voice).
  static Future<void> bringToForeground() async {
    try {
      await _channel.invokeMethod<void>('bringToForeground');
    } catch (_) {}
  }

  /// Find contact by name on device and place call (background voice).
  static Future<PlaceCallByNameResult> placeCallByContactName(String name) async {
    try {
      final r = await _channel.invokeMethod<String>('placeCallByContactName', {
        'name': name,
      });
      switch (r) {
        case 'direct':
          return PlaceCallByNameResult.direct;
        case 'dialer':
          return PlaceCallByNameResult.dialer;
        case 'not_found':
          return PlaceCallByNameResult.notFound;
        case 'no_contacts_permission':
          return PlaceCallByNameResult.noContactsPermission;
        default:
          return PlaceCallByNameResult.failed;
      }
    } catch (_) {
      return PlaceCallByNameResult.failed;
    }
  }

  /// Places a phone call directly (needs CALL_PHONE permission; else opens dialer).
  static Future<PlaceCallResult> placeCall(String phone) async {
    try {
      final r = await _channel.invokeMethod<String>('placeCall', {'phone': phone});
      switch (r) {
        case 'direct':
          return PlaceCallResult.direct;
        case 'dialer':
          return PlaceCallResult.dialer;
        default:
          return PlaceCallResult.failed;
      }
    } catch (_) {
      return PlaceCallResult.failed;
    }
  }

  /// Opens WhatsApp chat; taps Send when accessibility service is enabled.
  static Future<bool> sendWhatsApp({
    required String phone,
    required String text,
    bool autoSend = true,
  }) async {
    try {
      return await _channel.invokeMethod<bool>('sendWhatsApp', {
            'phone': phone,
            'text': text,
            'autoSend': autoSend,
          }) ??
          false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> isAccessibilityEnabled() async {
    try {
      return await _channel.invokeMethod<bool>('isAccessibilityEnabled') ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> isRestrictedSettingsAllowed() async {
    try {
      return await _channel.invokeMethod<bool>('isRestrictedSettingsAllowed') ?? true;
    } catch (_) {
      return true;
    }
  }

  /// Opens App info (restricted APK) or Accessibility list; returns setup steps.
  static Future<String> openAccessibilitySetup() async {
    try {
      return await _channel.invokeMethod<String>('openAccessibilitySetup') ??
          'Settings → Accessibility → JARVIS → ON.';
    } catch (_) {
      return 'Settings → Accessibility → JARVIS → ON.';
    }
  }

  static Future<void> openAccessibilitySettings() async {
    await openAccessibilitySetup();
  }

  /// Collapse the system notification shade (status bar panel).
  static Future<void> collapseNotificationShade() async {
    try {
      await _channel.invokeMethod<void>('collapseNotificationShade');
    } catch (_) {}
  }

  /// Auto-fill login/register in target app (Accessibility must be enabled).
  static Future<bool> armAccountAutomation({
    required String email,
    required String password,
    String? targetPackage,
    String mode = 'auto',
  }) async {
    try {
      return await _channel.invokeMethod<bool>('armAccountAutomation', {
            'email': email,
            'password': password,
            'targetPackage': targetPackage,
            'mode': mode,
          }) ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Open a URL inside a specific app (e.g. Chrome → alibaba.com).
  static Future<bool> openUrlInApp(String package, String url) async {
    try {
      return await _channel.invokeMethod<bool>('openUrlInApp', {
            'package': package,
            'url': url,
          }) ??
          false;
    } catch (_) {
      return false;
    }
  }
}

class InstalledAppOpenResult {
  const InstalledAppOpenResult({required this.opened, this.package, this.label});
  final bool opened;
  final String? package;
  final String? label;
}
