import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:url_launcher/url_launcher.dart';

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
  ];

  static bool isSendCommand(String phrase) {
    final t = phrase.toLowerCase();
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
      return 'Say: send hello to Rahul on whatsapp, sir.';
    }

    final perm = await Permission.contacts.request();
    if (!perm.isGranted) {
      return 'Contacts permission needed to find ${parsed.contact}, sir.';
    }

    final phone = await _findPhone(parsed.contact);
    if (phone == null) {
      return 'Contact "${parsed.contact}" not found in phone book, sir.';
    }

    final digits = phone.replaceAll(RegExp(r'\D'), '');
    if (digits.length < 10) {
      return 'Invalid phone number for ${parsed.contact}, sir.';
    }

    final waPhone = digits.length > 10 && digits.startsWith('91') ? digits : digits;
    final uri = Uri.parse(
      'https://wa.me/$waPhone?text=${Uri.encodeComponent(parsed.message)}',
    );

    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok) {
      return 'Could not open WhatsApp, sir.';
    }
    return 'WhatsApp opened to ${parsed.contact} with your message — tap Send, sir.';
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
