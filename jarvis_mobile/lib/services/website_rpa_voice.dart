import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:webview_flutter/webview_flutter.dart';

import '../config.dart';
import '../login_config.dart';
import 'app_launcher.dart';
import 'browser_intent.dart';
import 'native_launcher.dart';
import 'tasker_bridge.dart';
import 'voice_credentials_parser.dart';

/// Full website RPA: Chrome → login/register → search → chat → email → quotation (any B2B site).
class WebsiteRpaVoice {
  WebsiteRpaVoice({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;
  static const _chromePkg = 'com.android.chrome';

  static bool shouldHandle(String phrase) {
    final t = phrase.toLowerCase().trim();
    if (t.length < 12) return false;
    if (BrowserIntent.isWebsiteChromeSearchCommand(phrase)) return false;

    final voiceCreds = VoiceCredentialsParser.parse(phrase);
    if (voiceCreds.isComplete &&
        RegExp(r'\b(alibaba|indiamart|amazon|workflow|register|login|rpa)\b').hasMatch(t)) {
      return true;
    }

    if (RegExp(r'\b(workflow|rpa|full\s+process|complete\s+process|end\s+to\s+end)\b').hasMatch(t)) {
      return true;
    }

    final hasSite = RegExp(
      r'\b(alibaba|indiamart|made.in.china|amazon|flipkart|ebay|website|\.com)\b',
    ).hasMatch(t);
    final hasChain = RegExp(
      r'\b(login|register|sign\s*up|search|chat|communicat|collect\s+email|send\s+quotation|quotation|rfq|open)\b',
    ).hasMatch(t);

    if (RegExp(r'\bopen\b.*\balibab\w*\b.*\bsearch\b').hasMatch(t) &&
        RegExp(r'\b(supplier|chat|quotation)').hasMatch(t)) {
      return true;
    }

    if (!hasSite || !hasChain) return false;

    final multiStep =
        RegExp(r'\b(and|then)\b').hasMatch(t) &&
        (RegExp(r'\b(login|register)\b').hasMatch(t) ||
            RegExp(r'\b(search|chat|email|quotation)\b').hasMatch(t));

    return multiStep ||
        RegExp(
          r'\b(source|sourcing)\b.+\b(alibaba|indiamart|website)\b.+\b(quotation|email|chat)\b',
        ).hasMatch(t);
  }

  Future<String> execute(
    String phrase, {
    WebViewController? web,
    void Function(String status)? onProgress,
  }) async {
    final voiceCreds = VoiceCredentialsParser.parse(phrase);
    final workflowPhrase = voiceCreds.isComplete
        ? VoiceCredentialsParser.stripFromCommand(phrase)
        : phrase;

    if (!voiceCreds.isComplete) {
      return 'Say email, first name, last name, and password in your command, sir. Example: '
          'email you@gmail.com first name supriya last name AL password YourPass '
          'Alibaba workflow login search water bottles.';
    }

    if (voiceCreds.isComplete) {
      onProgress?.call('Saving voice credentials for RPA…');
      await _saveVoiceSession(phrase, voiceCreds);
    }

    onProgress?.call('Planning website RPA workflow…');

    final plan = await _fetchPlan(workflowPhrase, voiceCreds: voiceCreds);
    if (plan == null) {
      return 'Website workflow plan failed. Check GEMINI_API_KEY and server, sir.';
    }

    final summary = plan['summary'] as String? ?? 'Website RPA';
    final steps = plan['steps'];
    if (steps is! List || steps.isEmpty) {
      return 'No workflow steps in plan, sir.';
    }

    final hasTasker = await TaskerBridge.isTaskerInstalled();
    if (!hasTasker) {
      onProgress?.call('Queueing UiPath desktop workflow…');
      final uipathMsg = await _startUiPathJob(workflowPhrase, web, voiceCreds: voiceCreds);
      if (uipathMsg != null) return uipathMsg;
      return 'Full workflow needs UiPath on your Windows PC (see docs/UIPATH_WORKFLOW.md) '
          'or install Tasker on this phone (tasker/TASKER_SETUP.txt), sir.';
    }

    final email = voiceCreds.email!;
    final password = voiceCreds.password!;

    var ok = 0;
    String? collectedEmail;
    String? profileUrl;

    for (final raw in steps) {
      if (raw is! Map) continue;
      final step = Map<String, dynamic>.from(raw);
      final type = (step['type'] as String? ?? '').toLowerCase();
      final label = step['label'] as String? ?? type;

      try {
        switch (type) {
          case 'open_chrome':
            onProgress?.call(label.isNotEmpty ? label : 'Opening website in Chrome…');
            final url = step['url'] as String? ?? plan['homeUrl'] as String? ?? '';
            if (url.isNotEmpty && await NativeLauncher.openUrlInApp(_chromePkg, url)) {
              ok++;
            }
            break;

          case 'open_url':
            onProgress?.call(label.isNotEmpty ? label : 'Opening page…');
            final url = step['url'] as String? ?? '';
            if (url.isNotEmpty && await NativeLauncher.openUrlInApp(_chromePkg, url)) {
              ok++;
              profileUrl ??= url;
            }
            break;

          case 'wait':
            final ms = (step['ms'] as num?)?.toInt() ?? 2000;
            onProgress?.call('Waiting…');
            await Future<void>.delayed(Duration(milliseconds: ms.clamp(300, 20000)));
            ok++;
            break;

          case 'login_or_register':
            onProgress?.call('Auto login or register…');
            if (!await NativeLauncher.isAccessibilityEnabled()) {
              await NativeLauncher.openAccessibilitySettings();
              return 'Enable JARVIS Accessibility once, then run the workflow again, sir.';
            }
            await NativeLauncher.armAccountAutomation(
              email: email,
              password: password,
              targetPackage: _chromePkg,
              mode: step['mode'] as String? ?? 'auto',
            );
            await _taskerLoginRegister(step['mode'] as String? ?? 'auto', email, password);
            ok++;
            break;

          case 'tasker':
            onProgress?.call('Tasker UI: ${step['task'] ?? TaskerBridge.taskWebsiteWorkflow}…');
            final task = step['task'] as String? ?? TaskerBridge.taskWebsiteWorkflow;
            final varsRaw = step['vars'];
            final vars = <String, String>{};
            if (varsRaw is Map) {
              varsRaw.forEach((k, v) => vars[k.toString()] = v.toString());
            }
            vars.putIfAbsent('command', () => phrase);
            if (plan['query'] != null) vars.putIfAbsent('query', () => plan['query'].toString());
            if (plan['siteName'] != null) vars.putIfAbsent('site_name', () => plan['siteName'].toString());
            if (await TaskerBridge.runTask(task, vars: vars)) ok++;
            break;

          case 'server_enrich_profile':
            onProgress?.call('Collecting seller email from profile…');
            final url = profileUrl ??
                plan['searchUrl'] as String? ??
                plan['homeUrl'] as String?;
            if (url != null && url.isNotEmpty) {
              collectedEmail = await _enrichEmail(url);
              if (collectedEmail != null) ok++;
            }
            break;

          case 'server_send_quotation':
            onProgress?.call('Sending quotation email…');
            if (collectedEmail != null && collectedEmail.isNotEmpty) {
              final sent = await _sendQuotation(collectedEmail, phrase);
              if (sent) {
                ok++;
                await _syncWeb(
                  web,
                  phrase,
                  'Quotation email sent to $collectedEmail, sir.\n\n$summary',
                );
                return 'Website RPA complete, sir. Quotation sent to $collectedEmail. '
                    'Complete OTP on screen if login asked.';
              }
            }
            break;

          default:
            break;
        }
      } catch (e) {
        onProgress?.call('Step error: $e');
      }
    }

    await _syncWeb(
      web,
      phrase,
      collectedEmail != null
          ? 'Workflow ran. Seller email: $collectedEmail. $summary'
          : summary,
    );

    if (ok == 0) {
      return 'Website RPA could not run. Check Tasker tasks and Accessibility, sir.';
    }
    if (collectedEmail == null) {
      return 'Website RPA ran ($ok steps), sir. Open seller chat and share email manually, '
          'or run server RFQ for bulk emails. Complete OTP if shown.';
    }
    return 'Website RPA finished, sir. Email: $collectedEmail. Complete OTP on screen if needed.';
  }

  /// No Tasker on phone → queue UiPath job on server (robot runs on Windows).
  Future<void> _saveVoiceSession(String phrase, VoiceCredentials creds) async {
    try {
      await _client
          .post(
            Uri.parse(JarvisConfig.voiceSessionUrl),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'command': phrase,
              'credentials': creds.toJson(),
            }),
          )
          .timeout(const Duration(seconds: 20));
    } catch (_) {}
  }

  Future<String?> _startUiPathJob(
    String phrase,
    WebViewController? web, {
    VoiceCredentials? voiceCreds,
  }) async {
    try {
      final body = <String, dynamic>{'command': phrase};
      if (voiceCreds != null && voiceCreds.isComplete) {
        body['credentials'] = voiceCreds.toJson();
      }
      final res = await _client
          .post(
            Uri.parse(JarvisConfig.uipathStartUrl),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 45));
      if (res.statusCode != 200) return null;
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      final jobId = data['jobId'] as String? ?? '';
      final summary = data['planSummary'] as String? ?? 'UiPath workflow queued';
      final msg =
          'UiPath workflow started on server, sir. Job $jobId. '
          'Run your UiPath robot on Windows with Chrome — login, search, chat, email, quotation. '
          'Guide: docs/UIPATH_WORKFLOW.md on the JARVIS repo.';
      await _syncWeb(web, phrase, msg);
      return msg;
    } catch (_) {
      return null;
    }
  }

  Future<Map<String, dynamic>?> _fetchPlan(
    String phrase, {
    VoiceCredentials? voiceCreds,
  }) async {
    try {
      final body = <String, dynamic>{'command': phrase};
      if (voiceCreds != null && voiceCreds.isComplete) {
        body['credentials'] = voiceCreds.toJson();
      }
      final res = await _client
          .post(
            Uri.parse(JarvisConfig.websiteWorkflowUrl),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 45));
      if (res.statusCode != 200) return _localPlan(phrase);
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      if (data['error'] != null) return _localPlan(phrase);
      return data;
    } catch (_) {
      return _localPlan(phrase);
    }
  }

  Map<String, dynamic>? _localPlan(String phrase) {
    final lower = phrase.toLowerCase();
    String site = 'alibaba';
    if (lower.contains('indiamart')) site = 'indiamart';
    if (lower.contains('amazon')) site = 'amazon';
    if (lower.contains('flipkart')) site = 'flipkart';

    final home = AppLauncher.resolveSiteHomeUrl(site) ?? 'https://www.alibaba.com';
    final query = RegExp(r'search(?:\s+for)?\s+(.+?)(?:\s+and|\s+on|\s+in|$)', caseSensitive: false)
            .firstMatch(phrase)
            ?.group(1)
            ?.trim() ??
        'suppliers';
    final searchUrl = AppLauncher.tradeSearchUrlForResolvedSite(site, query);

    return {
      'summary': '$site RPA workflow',
      'siteName': site,
      'homeUrl': home,
      'searchUrl': searchUrl,
      'query': query,
      'steps': [
        {'type': 'open_chrome', 'url': home, 'label': 'Open $site in Chrome'},
        {'type': 'wait', 'ms': 3500},
        {'type': 'login_or_register', 'mode': 'auto'},
        {'type': 'wait', 'ms': 5000},
        {'type': 'open_url', 'url': searchUrl, 'label': 'Search $query'},
        {'type': 'wait', 'ms': 4000},
        {
          'type': 'tasker',
          'task': TaskerBridge.taskWebsiteWorkflow,
          'vars': {'step': 'search_and_open_seller', 'query': query},
        },
        {'type': 'wait', 'ms': 6000},
        {
          'type': 'tasker',
          'task': TaskerBridge.taskWebsiteWorkflow,
          'vars': {'step': 'open_chat_and_message'},
        },
        {'type': 'wait', 'ms': 5000},
        {'type': 'tasker', 'task': TaskerBridge.taskWebsiteWorkflow, 'vars': {'step': 'collect_email'}},
        {'type': 'server_enrich_profile'},
        {'type': 'server_send_quotation'},
      ],
    };
  }

  Future<void> _taskerLoginRegister(String mode, String email, String password) async {
    if (!await TaskerBridge.isTaskerInstalled()) return;
    final task = mode == 'register' ? TaskerBridge.taskAppRegister : TaskerBridge.taskAppLogin;
    await TaskerBridge.runTask(
      task,
      vars: {
        'command': mode == 'register' ? 'register_email' : 'login_email',
        'app': 'chrome',
        'email': email,
        'password': password,
        'login_method': 'email',
      },
    );
  }

  Future<String?> _enrichEmail(String url) async {
    try {
      final res = await _client
          .post(
            Uri.parse(JarvisConfig.enrichProfileUrl),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'url': url}),
          )
          .timeout(const Duration(seconds: 60));
      if (res.statusCode != 200) return null;
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      return data['email'] as String?;
    } catch (_) {
      return null;
    }
  }

  Future<bool> _sendQuotation(String email, String phrase) async {
    try {
      final res = await _client
          .post(
            Uri.parse(JarvisConfig.sendQuotationUrl),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'email': email, 'message': phrase}),
          )
          .timeout(const Duration(seconds: 45));
      if (res.statusCode != 200) return false;
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      final send = data['sendResult'];
      if (send is Map) return (send['sent'] as num? ?? 0) > 0;
      return data['ok'] == true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _syncWeb(WebViewController? web, String user, String reply) async {
    if (web == null) return;
    final u = jsonEncode(user);
    final r = jsonEncode(reply);
    await web.runJavaScript('''
      try {
        if (typeof addMsg === 'function') {
          addMsg('user', $u);
          addMsg('jarvis', $r);
        }
      } catch(e) {}
    ''');
  }

  void dispose() => _client.close();
}
