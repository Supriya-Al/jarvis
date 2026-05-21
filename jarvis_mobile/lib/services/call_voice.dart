import 'package:permission_handler/permission_handler.dart';
import 'package:url_launcher/url_launcher.dart';

import 'native_launcher.dart';
import 'whatsapp_voice.dart';

/// Voice phone calls — in-app and background (background uses native contact + dial).
class CallVoice {
  static final RegExp _standalone = RegExp(
    r'^(?:hey\s+jarvis[,\s]*)?(?:please\s+)?(?:make\s+a\s+)?(?:call|dial|phone)\s+(?:to\s+)?(.+?)(?:\s+on\s+(?:the\s+)?(?:phone|mobile))?\s*$',
    caseSensitive: false,
  );

  static final RegExp _openPhoneAndCall = RegExp(
    r'^(?:open|launch|start)\s+(?:the\s+)?(?:phone|dialer|mobile)(?:\s+app)?\s+and\s+(?:call|dial)\s+(.+)$',
    caseSensitive: false,
  );

  static final RegExp _callLoose = RegExp(
    r'(?:hey\s+jarvis[,\s]*)?(?:open\s+(?:the\s+)?(?:phone|dialer)(?:\s+app)?\s+and\s+)?(?:please\s+)?(?:make\s+a\s+)?(?:phone\s+)?(?:call|dial|ring)\s+(?:to\s+)?(.+?)(?:\s+on\s+(?:the\s+)?(?:phone|mobile))?\s*$',
    caseSensitive: false,
  );

  static bool shouldHandle(String phrase) {
    final t = phrase.trim().toLowerCase();
    if (t.contains('whatsapp') && t.contains('call')) return false;
    if (_standalone.hasMatch(phrase.trim())) return true;
    if (_openPhoneAndCall.hasMatch(phrase.trim())) return true;
    if (!RegExp(r'\b(call|dial|ring)\b').hasMatch(t)) return false;
    final target = extractCallTarget(phrase);
    if (target != null && target.isNotEmpty) return true;
    return RegExp(r'\b(call|dial|ring)\s+(this|that|him|her|person)\b').hasMatch(t);
  }

  static String? extractCallTarget(String phrase) {
    final t = phrase.trim();
    for (final re in [_standalone, _openPhoneAndCall, _callLoose]) {
      final m = re.firstMatch(t);
      if (m == null) continue;
      var name = m.group(1)?.trim() ?? '';
      name = name.split(RegExp(r'[.,!?;]')).first.trim();
      if (name.isNotEmpty && !_isVaguePerson(name)) return name;
    }
    return null;
  }

  static bool _isVaguePerson(String target) {
    final t = target.toLowerCase().trim();
    return t == 'this' ||
        t == 'this person' ||
        t == 'that person' ||
        t == 'person' ||
        t == 'him' ||
        t == 'her' ||
        t == 'them' ||
        t == 'someone';
  }

  static String normalizeContactQuery(String name) {
    final t = name.trim().toLowerCase();
    const aliases = {
      'moms': 'mom',
      'mum': 'mom',
      'mummy': 'mom',
      'mother': 'mom',
      'dads': 'dad',
      'daddy': 'dad',
      'papa': 'dad',
      'father': 'dad',
    };
    return aliases[t] ?? name.trim();
  }

  /// In-app mic path (unchanged behaviour — Flutter contacts + placeCall).
  static Future<String> execute(String phrase) async {
    final t = phrase.trim();
    String? target;
    final m1 = _standalone.firstMatch(t);
    final m2 = _openPhoneAndCall.firstMatch(t);
    if (m1 != null) target = m1.group(1)!.trim();
    if (m2 != null) target = m2.group(1)!.trim();
    if (target == null) {
      target = extractCallTarget(phrase);
    }
    if (target == null || target.isEmpty) {
      return 'Say call Rahul or dial a number, sir.';
    }
    return placeToTarget(normalizeContactQuery(target));
  }

  /// Background bell / notification voice — native contact lookup + auto-dial.
  static Future<String> executeFromBackground(String phrase) async {
    final target = extractCallTarget(phrase);
    if (target == null || target.isEmpty) {
      return 'Say who to call, for example call mom, sir.';
    }
    final name = normalizeContactQuery(target);

    await Permission.contacts.request();
    await Permission.phone.request();

    await NativeLauncher.bringToForeground();
    await Future<void>.delayed(const Duration(milliseconds: 280));

    final native = await NativeLauncher.placeCallByContactName(name);
    switch (native) {
      case PlaceCallByNameResult.direct:
        return 'Calling $name now, sir.';
      case PlaceCallByNameResult.dialer:
        return 'Opened dialer for $name — allow Phone permission for auto-call, sir.';
      case PlaceCallByNameResult.notFound:
        return 'Contact "$name" not found in phone book, sir.';
      case PlaceCallByNameResult.noContactsPermission:
        return 'Allow Contacts permission for JARVIS to call by name, sir.';
      case PlaceCallByNameResult.failed:
        break;
    }

    return await placeToTarget(name);
  }

  static Future<String> placeToTarget(String target) async {
    final looksLikeNumber = RegExp(r'^[\d+\s()-]{8,}$').hasMatch(target);
    String? phone;
    if (looksLikeNumber) {
      phone = target.replaceAll(RegExp(r'[^\d+]'), '');
    } else {
      await Permission.contacts.request();
      phone = await WhatsAppVoice.findPhoneForName(target);
      if (phone == null) {
        return 'Contact "$target" not found in phone book, sir.';
      }
    }

    await Permission.phone.request();
    final result = await NativeLauncher.placeCall(phone);
    if (result == PlaceCallResult.direct) {
      return 'Calling $target now, sir.';
    }
    if (result == PlaceCallResult.dialer) {
      return 'Opened dialer for $target — allow Phone permission for auto-call, sir.';
    }
    final uri = Uri.parse('tel:$phone');
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
      return 'Could not dial — tap Call for $target, sir.';
    }
    return 'Could not place call, sir.';
  }
}
