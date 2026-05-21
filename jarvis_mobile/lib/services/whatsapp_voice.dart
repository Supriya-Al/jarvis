import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:permission_handler/permission_handler.dart';

import 'native_launcher.dart';

/// "Send message to contact on WhatsApp" — opens chat with text pre-filled.
class WhatsAppVoice {
  static final List<RegExp> _patterns = [
    RegExp(
      r'(?:open\s+)?whatsapp\s+(?:and\s+)?(?:send|message)\s+(.+?)\s+to\s+(.+)$',
      caseSensitive: false,
    ),
    RegExp(
      r'(?:send|message)\s+(.+?)\s+to\s+(.+?)\s+(?:on\s+)?whatsapp$',
      caseSensitive: false,
    ),
    RegExp(
      r'whatsapp\s+(.+?)\s+(?:saying|message|send)\s+(.+)$',
      caseSensitive: false,
    ),
    RegExp(
      r'open\s+whatsapp\s+and\s+(?:send\s+)?(?:a\s+)?message\s+to\s+(.+?)(?:\s+(?:saying|with|that)\s+(.+))?$',
      caseSensitive: false,
    ),
    RegExp(
      r'open\s+whatsapp\s+and\s+send\s+(.+?)\s+to\s+(.+)$',
      caseSensitive: false,
    ),
    RegExp(
      r'open\s+whatsapp\s+and\s+message\s+(.+?)\s+(.+)$',
      caseSensitive: false,
    ),
  ];

  static bool isSendCommand(String phrase) {
    final t = phrase.toLowerCase();
    if (RegExp(r'open\s+.+\s+and\s+').hasMatch(t) && t.contains('whatsapp')) return true;
    if (!t.contains('whatsapp') && !t.contains('whats app')) return false;
    return RegExp(r'\b(send|message|saying|tell)\b').hasMatch(t);
  }

  static ({String message, String contact})? parse(String phrase) {
    final t = phrase.trim();
    for (final re in _patterns) {
      final m = re.firstMatch(t);
      if (m == null) continue;
      var message = m.group(1)?.trim() ?? '';
      var contact = m.group(2)?.trim() ?? '';
      if (re.pattern.startsWith('whatsapp')) {
        contact = m.group(1)?.trim() ?? '';
        message = m.group(2)?.trim() ?? '';
      }
      message = _stripQuotes(message);
      contact = _stripQuotes(contact);
      if (message.isNotEmpty && contact.isNotEmpty) {
        return (message: message, contact: contact);
      }
    }
    return null;
  }

  static String _stripQuotes(String s) {
    var t = s.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      t = t.substring(1, t.length - 1).trim();
    }
    return t;
  }

  static Future<String> sendFromVoice(String phrase) async {
    final parsed = parse(phrase);
    if (parsed == null) {
      return 'Say: open WhatsApp and send hello to Rahul, sir.';
    }
    return sendToContact(contact: parsed.contact, message: parsed.message);
  }

  static Future<String> sendToContact({
    required String contact,
    required String message,
  }) async {
    final perm = await Permission.contacts.request();
    if (!perm.isGranted) {
      return 'Contacts permission needed to find $contact, sir.';
    }

    final phone = await findPhoneForName(contact);
    if (phone == null) {
      return 'Contact "$contact" not found in phone book, sir.';
    }

    final digits = phone.replaceAll(RegExp(r'\D'), '');
    if (digits.length < 10) {
      return 'Invalid phone number for $contact, sir.';
    }

    if (message.isNotEmpty) {
      final a11y = await NativeLauncher.isAccessibilityEnabled();
      if (!a11y) {
        await NativeLauncher.openAccessibilitySettings();
        return 'Enable JARVIS in Accessibility settings once, then send again — '
            'after that messages send automatically, sir.';
      }
    }

    final ok = await NativeLauncher.sendWhatsApp(
      phone: digits,
      text: message,
      autoSend: message.isNotEmpty,
    );
    if (!ok) {
      return 'Could not open WhatsApp, sir.';
    }
    if (message.isEmpty) {
      return 'WhatsApp opened to $contact, sir.';
    }
    return 'Message sent to $contact on WhatsApp, sir.';
  }

  static Future<String?> findPhoneForName(String nameQuery) async {
    return _findPhone(nameQuery);
  }

  static Future<String?> _findPhone(String nameQuery) async {
    final q = nameQuery.toLowerCase();
    final contacts = await FlutterContacts.getContacts(withProperties: true);
    Contact? best;
    int bestScore = -1;

    for (final c in contacts) {
      if (c.phones.isEmpty) continue;
      final display = c.displayName.toLowerCase();
      int score = 0;
      if (display == q) {
        score = 100;
      } else if (q.endsWith('s') && q.length > 3) {
        final singular = q.substring(0, q.length - 1);
        if (display == singular || display.startsWith(singular)) {
          score = 95;
        }
      } else if (display.contains(q) || q.contains(display)) {
        score = 60;
      } else {
        final parts = q.split(RegExp(r'\s+'));
        if (parts.every((p) => p.length > 1 && display.contains(p))) score = 40;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    if (best == null || best.phones.isEmpty) return null;
    return best.phones.first.number;
  }
}
