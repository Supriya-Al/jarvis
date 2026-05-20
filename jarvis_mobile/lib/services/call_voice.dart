import 'package:permission_handler/permission_handler.dart';
import 'package:url_launcher/url_launcher.dart';

import 'native_launcher.dart';
import 'whatsapp_voice.dart';

/// Voice phone calls — "call Rahul", "open phone and call Rahul", "dial 9876543210".
class CallVoice {
  static final RegExp _standalone = RegExp(
    r'^(?:hey\s+jarvis[,\s]*)?(?:please\s+)?(?:make\s+a\s+)?(?:call|dial|phone)\s+(?:to\s+)?(.+?)(?:\s+on\s+(?:the\s+)?(?:phone|mobile))?\s*$',
    caseSensitive: false,
  );

  static final RegExp _openPhoneAndCall = RegExp(
    r'^(?:open|launch|start)\s+(?:the\s+)?(?:phone|dialer|mobile)(?:\s+app)?\s+and\s+(?:call|dial)\s+(.+)$',
    caseSensitive: false,
  );

  static bool shouldHandle(String phrase) {
    final t = phrase.trim();
    if (_standalone.hasMatch(t)) return true;
    if (_openPhoneAndCall.hasMatch(t)) return true;
    return false;
  }

  static Future<String> execute(String phrase) async {
    final t = phrase.trim();
    String? target;
    final m1 = _standalone.firstMatch(t);
    final m2 = _openPhoneAndCall.firstMatch(t);
    if (m1 != null) target = m1.group(1)!.trim();
    if (m2 != null) target = m2.group(1)!.trim();
    if (target == null || target.isEmpty) {
      return 'Say call Rahul or dial a number, sir.';
    }
    return placeToTarget(target);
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
