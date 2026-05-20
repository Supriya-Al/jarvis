import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../login_config.dart';

/// Per-app passwords — configured password or auto-generated (device-only, encrypted).
class JarvisCredentials {
  static const _storage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  static String _key(String appKey) =>
      'jarvis_pwd_${appKey.toLowerCase().replaceAll(RegExp(r'[^a-z0-9]+'), '_')}';

  /// Configured password, else saved per-app, else new strong password.
  static Future<String> passwordForApp(String appKey) async {
    if (JarvisLoginConfig.hasConfiguredPassword) {
      return JarvisLoginConfig.configuredPassword;
    }
    final storageKey = _key(appKey);
    final existing = await _storage.read(key: storageKey);
    if (existing != null && existing.isNotEmpty) return existing;

    final generated = generateStrongPassword();
    await _storage.write(key: storageKey, value: generated);
    return generated;
  }

  static String generateStrongPassword({int length = 18}) {
    const lower = 'abcdefghijklmnopqrstuvwxyz';
    const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const digits = '0123456789';
    const special = r'!@#$%&*-_=+';
    final all = '$lower$upper$digits$special';
    final rand = Random.secure();

    final chars = <String>[
      lower[rand.nextInt(lower.length)],
      upper[rand.nextInt(upper.length)],
      digits[rand.nextInt(digits.length)],
      special[rand.nextInt(special.length)],
    ];
    for (var i = chars.length; i < length; i++) {
      chars.add(all[rand.nextInt(all.length)]);
    }
    chars.shuffle(rand);
    return chars.join();
  }
}
