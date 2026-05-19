import 'package:url_launcher/url_launcher.dart';

import 'app_launcher.dart';
import 'jarvis_automation.dart';
import 'native_launcher.dart';
import 'whatsapp_voice.dart';

/// "Open [app] and [do task]" — WhatsApp messages, calls, search, then Tasker for UI.
class AppTaskVoice {
  static final RegExp _openAnd = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+(.+)$',
    caseSensitive: false,
  );

  static bool hasOpenAndTask(String phrase) {
    return _openAnd.hasMatch(phrase.trim());
  }

  static Future<String> execute(String phrase) async {
    final parsed = _parse(phrase);
    if (parsed == null) {
      return 'Say: open WhatsApp and send hello to Rahul, sir.';
    }

    switch (parsed.kind) {
      case _Kind.whatsappMessage:
        return WhatsAppVoice.sendToContact(
          contact: parsed.contact!,
          message: parsed.message ?? '',
        );
      case _Kind.phoneCall:
        return _callContact(parsed.contact!);
      case _Kind.sms:
        return _smsContact(parsed.contact!, parsed.message ?? '');
      case _Kind.searchInApp:
        return _openAppThenSearch(parsed.appKey!, parsed.query!);
      case _Kind.openUrlInApp:
        return AppLauncher.openByVoice(
          'open ${parsed.appKey} and go to ${parsed.url}',
        );
      case _Kind.generic:
        return _openAppThenAutomate(phrase, parsed);
    }
  }

  static _Parsed? _parse(String phrase) {
    final m = _openAnd.firstMatch(phrase.trim());
    if (m == null) return null;

    var appPart = m.group(1)!.trim();
    final taskPart = m.group(2)!.trim();
    appPart = _clean(appPart);
    final appKey =
        AppLauncher.matchAppName('open $appPart') ?? appPart;

    // open whatsapp and send message to X saying Y
    final waMsg1 = RegExp(
      r'^(?:send\s+)?(?:a\s+)?message\s+to\s+(.+?)(?:\s+(?:saying|with|that|message)\s+(.+))?$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (waMsg1 != null && _isWhatsApp(appKey)) {
      return _Parsed(
        kind: _Kind.whatsappMessage,
        appKey: 'whatsapp',
        contact: _clean(waMsg1.group(1)!),
        message: waMsg1.group(2)?.trim(),
      );
    }

    // send hello to Rahul / send message hello to Rahul
    final sendTo = RegExp(
      r'^(?:send\s+)?(?:a\s+)?message\s+(.+?)\s+to\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (sendTo != null && _isWhatsApp(appKey)) {
      return _Parsed(
        kind: _Kind.whatsappMessage,
        appKey: 'whatsapp',
        contact: _clean(sendTo.group(2)!),
        message: _clean(sendTo.group(1)!),
      );
    }

    final sendTo2 = RegExp(
      r'^send\s+(.+?)\s+to\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (sendTo2 != null && _isWhatsApp(appKey)) {
      return _Parsed(
        kind: _Kind.whatsappMessage,
        appKey: 'whatsapp',
        contact: _clean(sendTo2.group(2)!),
        message: _clean(sendTo2.group(1)!),
      );
    }

    // message Rahul hello
    final msgContact = RegExp(
      r'^message\s+(.+?)\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (msgContact != null && _isWhatsApp(appKey)) {
      return _Parsed(
        kind: _Kind.whatsappMessage,
        appKey: 'whatsapp',
        contact: _clean(msgContact.group(1)!),
        message: _clean(msgContact.group(2)!),
      );
    }

    // call Rahul
    final call = RegExp(r'^call\s+(.+)$', caseSensitive: false).firstMatch(taskPart);
    if (call != null) {
      return _Parsed(
        kind: _Kind.phoneCall,
        appKey: appKey,
        contact: _clean(call.group(1)!),
      );
    }

    // text / sms Rahul hello
    final sms = RegExp(
      r'^(?:text|sms)\s+(.+?)(?:\s+(.+))?$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (sms != null) {
      return _Parsed(
        kind: _Kind.sms,
        appKey: appKey,
        contact: _clean(sms.group(1)!),
        message: sms.group(2)?.trim(),
      );
    }

    // search for bottles / search bottles
    final search = RegExp(
      r'^search(?:\s+for)?\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (search != null) {
      return _Parsed(
        kind: _Kind.searchInApp,
        appKey: appKey,
        query: _clean(search.group(1)!),
      );
    }

    // go to alibaba.com
    final goTo = RegExp(
      r'^(?:go to|visit|navigate to|open)\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(taskPart);
    if (goTo != null) {
      return _Parsed(
        kind: _Kind.openUrlInApp,
        appKey: appKey,
        url: _clean(goTo.group(1)!),
      );
    }

    return _Parsed(
      kind: _Kind.generic,
      appKey: appKey,
      taskText: taskPart,
    );
  }

  static bool _isWhatsApp(String appKey) {
    final k = appKey.toLowerCase();
    return k == 'whatsapp' || k.contains('whatsapp');
  }

  static String _clean(String s) {
    var t = s.trim();
    if ((t.startsWith('"') && t.endsWith('"')) ||
        (t.startsWith("'") && t.endsWith("'"))) {
      t = t.substring(1, t.length - 1).trim();
    }
    return t.replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
  }

  static Future<String> _callContact(String contact) async {
    final phone = await WhatsAppVoice.findPhoneForName(contact);
    if (phone == null) {
      return 'Contact "$contact" not found in phone book, sir.';
    }
    final uri = Uri.parse('tel:$phone');
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
      return 'Calling $contact, sir.';
    }
    return 'Could not open dialer, sir.';
  }

  static Future<String> _smsContact(String contact, String message) async {
    final phone = await WhatsAppVoice.findPhoneForName(contact);
    if (phone == null) {
      return 'Contact "$contact" not found, sir.';
    }
    final digits = phone.replaceAll(RegExp(r'\D'), '');
    final uri = Uri.parse(
      'sms:$digits${message.isNotEmpty ? '?body=${Uri.encodeComponent(message)}' : ''}',
    );
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
      return message.isEmpty
          ? 'Messages opened for $contact, sir.'
          : 'Messages opened to $contact — tap Send, sir.';
    }
    return 'Could not open Messages, sir.';
  }

  static Future<String> _openAppFirst(String appKey) async {
    final pkgs = AppLauncher.packagesFor(appKey);
    if (pkgs != null && await NativeLauncher.openFirst(pkgs)) {
      return '';
    }
    final r = await NativeLauncher.openAppByName(appKey);
    if (r.opened) return '';
    return 'Could not open $appKey. ';
  }

  static Future<String> _openAppThenSearch(String appKey, String query) async {
    final prefix = await _openAppFirst(appKey);
    if (prefix.isNotEmpty) return prefix;
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    final url = AppLauncher.resolveUrl(query, isSearch: true);
    final pkgs = AppLauncher.packagesFor(appKey);
    if (pkgs != null) {
      for (final pkg in pkgs) {
        if (await NativeLauncher.openUrlInApp(pkg, url)) {
          return 'Opening $appKey and searching for $query, sir.';
        }
      }
    }
    if (await canLaunchUrl(Uri.parse(url))) {
      await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      return 'Searching for $query, sir.';
    }
    return 'Opened $appKey. Search may need a manual step, sir.';
  }

  static Future<String> _openAppThenAutomate(String phrase, _Parsed parsed) async {
    final prefix = await _openAppFirst(parsed.appKey!);
    if (prefix.isNotEmpty) return prefix;
    await Future<void>.delayed(const Duration(milliseconds: 1500));
    final automation = JarvisAutomation();
    try {
      final tail = await automation.executeFromVoice(
        '${parsed.taskText} in ${parsed.appKey}',
      );
      return 'Opened ${parsed.appKey}. $tail';
    } finally {
      automation.dispose();
    }
  }
}

enum _Kind {
  whatsappMessage,
  phoneCall,
  sms,
  searchInApp,
  openUrlInApp,
  generic,
}

class _Parsed {
  _Parsed({
    required this.kind,
    this.appKey,
    this.contact,
    this.message,
    this.query,
    this.url,
    this.taskText,
  });
  final _Kind kind;
  final String? appKey;
  final String? contact;
  final String? message;
  final String? query;
  final String? url;
  final String? taskText;
}
