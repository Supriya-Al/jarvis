import 'package:flutter/services.dart';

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
}
