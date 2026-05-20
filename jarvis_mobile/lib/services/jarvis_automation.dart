import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config.dart';
import 'app_launcher.dart';
import 'native_launcher.dart';
import 'tasker_bridge.dart';

/// Gemini → JSON action plan → Intents + Tasker/AutoInput tasks.
class JarvisAutomation {
  JarvisAutomation({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;

  static bool needsAutomation(String lower) {
    if (RegExp(r'\band\s+(?:log\s*in|sign\s*in)\b').hasMatch(lower)) return false;
    if (RegExp(r'\band\s+(?:register|sign\s*up|create\s+(?:an?\s+)?account)\b').hasMatch(lower)) {
      return false;
    }
    if (RegExp(r'\b(log\s*in\s+or\s+register|register\s+or\s+log\s*in)\b').hasMatch(lower)) {
      return false;
    }
    if (RegExp(r'\bopen\s+.+\s+and\s+').hasMatch(lower)) return false;
    if (RegExp(r'\b(click|tap|type|scroll|select|press|swipe|login|sign in|add to cart|checkout|submit)\b')
        .hasMatch(lower)) {
      return true;
    }
    if (RegExp(r'\b(open|launch|start).+\band.+\band\b').hasMatch(lower)) return true;
    if (RegExp(r'\bsearch .+\b(in|inside|on)\b').hasMatch(lower)) return true;
    if (RegExp(r'\b(go to .+ and (search|find|click|type))\b').hasMatch(lower)) return true;
    return false;
  }

  Future<String> executeFromVoice(String phrase) async {
    final plan = await _fetchPlan(phrase);
    if (plan == null) {
      return 'Automation plan failed. Check GEMINI_API_KEY on server, sir.';
    }
    return _executePlan(plan);
  }

  Future<Map<String, dynamic>?> _fetchPlan(String phrase) async {
    try {
      final res = await _client
          .post(
            Uri.parse('${JarvisConfig.baseUrl}/api/jarvis/automation-plan'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'command': phrase}),
          )
          .timeout(const Duration(seconds: 45));
      if (res.statusCode != 200) return _localFallbackPlan(phrase);
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      if (data['error'] != null) return _localFallbackPlan(phrase);
      return data;
    } catch (_) {
      return _localFallbackPlan(phrase);
    }
  }

  Map<String, dynamic>? _localFallbackPlan(String phrase) {
    final task = AppLauncher.parseTask(phrase);
    final appKey = task?.appKey ?? AppLauncher.matchAppName(phrase);
    if (appKey == null) return null;
    final actions = <Map<String, dynamic>>[
      {'type': 'open_app', 'app': appKey},
    ];
    if (task != null) {
      actions.add({
        'type': 'open_url',
        'app': appKey,
        'url': AppLauncher.resolveUrl(task.task, isSearch: task.isSearch),
      });
    }
    return {'summary': phrase, 'actions': actions};
  }

  Future<String> _executePlan(Map<String, dynamic> plan) async {
    final actions = plan['actions'];
    if (actions is! List || actions.isEmpty) {
      return 'No automation steps in plan, sir.';
    }
    final summary = (plan['summary'] as String? ?? '').trim();
    var ok = 0;
    var taskerSteps = 0;
    final errors = <String>[];

    for (final raw in actions) {
      if (raw is! Map) continue;
      final step = Map<String, dynamic>.from(raw);
      final type = (step['type'] as String? ?? '').toLowerCase();
      try {
        switch (type) {
          case 'open_app':
            final app = step['app'] as String? ?? '';
            final pkgs = AppLauncher.packagesFor(app);
            var openedApp = pkgs != null && await NativeLauncher.openFirst(pkgs);
            if (!openedApp) {
              openedApp = (await NativeLauncher.openAppByName(app)).opened;
            }
            if (openedApp) {
              ok++;
            } else {
              errors.add('open_app:$app');
            }
            break;
          case 'open_url':
            final url = step['url'] as String? ?? '';
            final app = step['app'] as String?;
            final pkgs = app != null ? AppLauncher.packagesFor(app) : null;
            var opened = false;
            if (pkgs != null) {
              for (final pkg in pkgs) {
                if (await NativeLauncher.openUrlInApp(pkg, url)) {
                  opened = true;
                  break;
                }
              }
            }
            if (!opened && url.isNotEmpty) {
              opened = await NativeLauncher.openUrlInApp('', url);
            }
            if (opened) {
              ok++;
            } else {
              errors.add('open_url');
            }
            break;
          case 'wait':
            final ms = (step['ms'] as num?)?.toInt() ?? 1000;
            await Future<void>.delayed(Duration(milliseconds: ms.clamp(200, 15000)));
            ok++;
            break;
          case 'tasker':
          case 'autoinput':
            final task = step['task'] as String? ?? TaskerBridge.taskSequence;
            final varsRaw = step['vars'];
            final vars = <String, String>{};
            if (varsRaw is Map) {
              varsRaw.forEach((k, v) => vars[k.toString()] = v.toString());
            }
            if (step['text'] != null) vars['text'] = step['text'].toString();
            if (step['query'] != null) vars['query'] = step['query'].toString();
            if (step['label'] != null) vars['label'] = step['label'].toString();
            if (step['url'] != null) vars['url'] = step['url'].toString();
            if (summary.isNotEmpty) vars.putIfAbsent('command', () => summary);
            taskerSteps++;
            if (await TaskerBridge.runTask(task, vars: vars)) {
              ok++;
            } else {
              errors.add('tasker:$task');
            }
            break;
          default:
            break;
        }
      } catch (e) {
        errors.add('$type:$e');
      }
    }

    if (ok == 0) {
      return 'Automation failed. Install Tasker + enable External Access, sir.';
    }
    if (errors.isNotEmpty && taskerSteps > 0) {
      final hasTasker = await TaskerBridge.isTaskerInstalled();
      if (!hasTasker) {
        return 'Opened app/URL. For click/type/search install Tasker + AutoInput and import Jarvis tasks, sir.';
      }
    }
    if (summary.isNotEmpty) return 'Running: $summary';
    return 'Automation started ($ok steps), sir.';
  }

  void dispose() => _client.close();
}
