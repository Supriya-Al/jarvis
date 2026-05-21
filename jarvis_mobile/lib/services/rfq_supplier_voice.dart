import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:webview_flutter/webview_flutter.dart';

import '../config.dart';
import 'app_launcher.dart';
import 'browser_intent.dart';
import 'native_launcher.dart';

/// Voice RFQ: search Alibaba/IndiaMART/etc., find emails, send quotations (server pipeline).
class RfqSupplierVoice {
  RfqSupplierVoice({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;

  static bool shouldHandle(String phrase) {
    final t = phrase.toLowerCase().trim();
    if (t.length < 12) return false;

    // Browser: open X website in chrome and search for Y (no full RFQ pipeline).
    if (BrowserIntent.isWebsiteChromeSearchCommand(phrase)) return false;

    if (RegExp(
      r'\b(workflow|rpa|full\s+process|login.*register|register.*login|collect\s+email|communicat.*seller|chat.*seller|seller.*chat)\b',
      caseSensitive: false,
    ).hasMatch(t)) {
      return false;
    }

    final hasProduct = RegExp(
      r'\b(water\s*bottles?|bottles?|pet\s*bottle|packaging|product|goods|item)\b',
      caseSensitive: false,
    ).hasMatch(t);
    final hasQty = RegExp(
      r'\b(\d+)\s*(units?|pieces?|pcs|qty|quantit(?:y|ies)|bottles?)\b',
      caseSensitive: false,
    ).hasMatch(t);
    final hasBudget = RegExp(
      r'\b(budget|\$|dollar|usd|inr|rupee)\b',
      caseSensitive: false,
    ).hasMatch(t) ||
        RegExp(r'\b\d+\s*dollars?\b', caseSensitive: false).hasMatch(t);
    final hasSourcing = RegExp(
      r'\b(rfq|quotation|quatation|quote|supplier|sourcing|distribut|manufacturer|vendor|indiamart|alibaba|made.in.china)\b',
      caseSensitive: false,
    ).hasMatch(t);
    final hasSearch = RegExp(
      r'\b(search|find|look(?:ing)?\s+for)\b',
      caseSensitive: false,
    ).hasMatch(t);
    final openWeb = RegExp(
      r'\bopen\b.*\b(website|site|web)\b',
      caseSensitive: false,
    ).hasMatch(t);

    if (hasProduct && (hasQty || hasBudget) && (hasSourcing || hasSearch)) return true;
    if (openWeb && hasSourcing && (hasProduct || hasSearch)) return true;
    if (RegExp(r'\bsend\b.*\b(quotation|quatation|quote)\b', caseSensitive: false).hasMatch(t) &&
        (hasProduct || hasSourcing)) {
      return true;
    }
    return hasSourcing && hasProduct && (hasQty || hasBudget);
  }

  /// Strip "open alibaba website" prefix; keep product/qty/budget/quotation for Gemini RFQ parser.
  static String normalizeForPipeline(String phrase) {
    var s = phrase.trim();
    s = s.replaceAll(
      RegExp(
        r'^(?:open|launch|start)\s+(?:alibaba|indiamart|made\s*in\s*china)\s+(?:website|site|web)\s+',
        caseSensitive: false,
      ),
      '',
    );
    s = s.replaceAll(
      RegExp(
        r'^(?:open|launch|start)\s+(?:the\s+)?(?:alibaba|indiamart)\s+(?:website|site|web)\s+and\s+',
        caseSensitive: false,
      ),
      '',
    );
    return s.trim().isEmpty ? phrase.trim() : s.trim();
  }

  Future<String> execute(
    String phrase, {
    WebViewController? web,
    void Function(String status)? onStatus,
  }) async {
    final lower = phrase.toLowerCase();
    final pipelineMsg = normalizeForPipeline(phrase);

    onStatus?.call('Opening Alibaba website…');
    if (RegExp(r'\bopen\b.*\b(website|site|web)\b', caseSensitive: false).hasMatch(lower) &&
        RegExp(r'\balibaba\b', caseSensitive: false).hasMatch(lower)) {
      await BrowserIntent.tryOpen('open alibaba website') ??
          await NativeLauncher.openUrlInApp(
            'com.android.chrome',
            AppLauncher.resolveUrl('alibaba.com'),
          );
      await Future<void>.delayed(const Duration(milliseconds: 800));
    }

    onStatus?.call('Searching suppliers and sending quotations…');

    try {
      final chatRes = await _client
          .post(
            Uri.parse(JarvisConfig.chatUrl),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'message': pipelineMsg, 'context': ''}),
          )
          .timeout(const Duration(seconds: 45));

      if (chatRes.statusCode != 200) {
        return 'RFQ failed (${chatRes.statusCode}). Check server and GEMINI_API_KEY, sir.';
      }

      final chat = jsonDecode(chatRes.body) as Map<String, dynamic>;
      final jobId = chat['rfqJobId'] as String?;
      if (jobId == null || jobId.isEmpty) {
        final reply = (chat['reply'] as String? ?? '').trim();
        if (reply.isNotEmpty) {
          await _syncWeb(web, phrase, reply);
          return reply;
        }
        return 'Could not start supplier search. Try: search water bottle suppliers quantity 100 budget 50 dollars send quotation, sir.';
      }

      await _syncWeb(web, phrase, chat['reply'] as String? ?? 'Supplier sourcing started, sir.');

      final result = await _pollJob(jobId, onStatus: onStatus);
      if (result == null) {
        return 'Supplier search is still running on the server, sir. Open the chat below for results.';
      }

      if (result['status'] == 'error') {
        return 'RFQ error: ${result['error'] ?? 'unknown'}, sir.';
      }

      final summary = (result['reply'] as String? ?? '').trim();
      final rfq = result['rfq'];
      await _syncWebRfq(web, phrase, summary, rfq);

      if (summary.isEmpty) {
        return 'Supplier sourcing finished. See details in chat, sir.';
      }
      return _shortSummary(summary, rfq);
    } catch (e) {
      return 'RFQ connection failed: $e. Check internet and Render server, sir.';
    }
  }

  Future<Map<String, dynamic>?> _pollJob(
    String jobId, {
    void Function(String status)? onStatus,
    int maxAttempts = 90,
  }) async {
    const stages = [
      'Searching Alibaba…',
      'Searching Made-in-China…',
      'Searching IndiaMART…',
      'Finding supplier emails…',
      'Sending quotations…',
    ];
    var tick = 0;

    for (var i = 0; i < maxAttempts; i++) {
      onStatus?.call(stages[tick % stages.length]);
      tick++;
      await Future<void>.delayed(const Duration(seconds: 2));
      try {
        final r = await _client
            .get(Uri.parse(JarvisConfig.jobUrl(jobId)))
            .timeout(const Duration(seconds: 20));
        if (r.statusCode != 200) continue;
        final d = jsonDecode(r.body) as Map<String, dynamic>;
        if (d['status'] == 'done' || d['status'] == 'error') return d;
      } catch (_) {}
    }
    return null;
  }

  String _shortSummary(String full, dynamic rfq) {
    if (rfq is! Map) return full.length > 400 ? '${full.substring(0, 400)}…' : full;
    final counts = rfq['counts'];
    if (counts is Map) {
      final wa = counts['withWhatsApp'] ?? 0;
      final em = counts['withEmail'] ?? 0;
      final emailed = counts['emailsSent'] ?? 0;
      return 'Supplier RFQ complete, sir. $em with email, $wa with WhatsApp, '
          '$emailed quotations emailed where possible. Full report is in chat.';
    }
    return full.length > 350 ? '${full.substring(0, 350)}…' : full;
  }

  Future<void> _syncWeb(WebViewController? web, String userPhrase, String reply) async {
    if (web == null) return;
    final u = jsonEncode(userPhrase);
    final r = jsonEncode(reply);
    await web.runJavaScript('''
      try {
        if (typeof addMsg === 'function') {
          addMsg('user', $u);
          addMsg('jarvis', $r);
          var cm = document.getElementById('chat-msgs');
          if (cm) cm.scrollTop = cm.scrollHeight;
        }
      } catch(e) {}
    ''');
  }

  Future<void> _syncWebRfq(
    WebViewController? web,
    String userPhrase,
    String reply,
    dynamic rfq,
  ) async {
    if (web == null || rfq == null) return;
    final payload = jsonEncode({'reply': reply, 'rfq': rfq, 'user': userPhrase});
    await web.runJavaScript('''
      try {
        var d = $payload;
        if (typeof addMsg === 'function') {
          var row = addMsg('jarvis', d.reply || 'Done');
          if (typeof appendRfqDetailsToBubble === 'function' && d.rfq) {
            appendRfqDetailsToBubble(row, d.rfq);
          }
          if (typeof maybeAutoSendRfqWhatsApp === 'function' && d.rfq) {
            maybeAutoSendRfqWhatsApp(d.rfq);
          }
          var cm = document.getElementById('chat-msgs');
          if (cm) cm.scrollTop = cm.scrollHeight;
        }
      } catch(e) {}
    ''');
  }

  void dispose() => _client.close();
}
