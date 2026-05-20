import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import 'config.dart';
import 'services/app_launcher.dart';
import 'services/app_account_auto_voice.dart';
import 'services/app_login_voice.dart';
import 'services/app_register_voice.dart';
import 'services/app_task_voice.dart';
import 'services/browser_intent.dart';
import 'services/call_voice.dart';
import 'services/jarvis_automation.dart';
import 'services/jarvis_fg_service.dart';
import 'services/jarvis_stt.dart';
import 'services/jarvis_tts.dart';
import 'services/rfq_supplier_voice.dart';
import 'services/whatsapp_voice.dart';

const _kJarvisUserAgent =
    'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) '
    'Chrome/120.0.0.0 Mobile Safari/537.36 JarvisAndroid/1.0';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const JarvisApp());
}

class JarvisApp extends StatelessWidget {
  const JarvisApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'J.A.R.V.I.S.',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        brightness: Brightness.dark,
        colorScheme: ColorScheme.dark(
          primary: const Color(0xFF00D4FF),
          surface: const Color(0xFF001828),
        ),
        scaffoldBackgroundColor: const Color(0xFF000D1A),
      ),
      home: const JarvisHomePage(),
    );
  }
}

class JarvisHomePage extends StatefulWidget {
  const JarvisHomePage({super.key});

  @override
  State<JarvisHomePage> createState() => _JarvisHomePageState();
}

class _JarvisHomePageState extends State<JarvisHomePage> with WidgetsBindingObserver {
  final JarvisStt _stt = JarvisStt();
  final JarvisTts _tts = JarvisTts();
  final JarvisAutomation _automation = JarvisAutomation();
  final RfqSupplierVoice _rfqVoice = RfqSupplierVoice();
  final AppLinks _appLinks = AppLinks();
  late final WebViewController _web;

  StreamSubscription<String>? _fgSub;
  bool _recording = false;
  bool _busy = false;
  bool _fgRunning = false;
  bool _fgMicOn = false;
  String _status = 'Tap mic — or enable background service (ear icon)';
  bool _voiceReady = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _initWebView();
    _initVoice();
    _listenAuthDeepLink();
    _listenForegroundEvents();
    _syncForegroundState();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _fgSub?.cancel();
    _stt.dispose();
    _tts.dispose();
    _automation.dispose();
    _rfqVoice.dispose();
    super.dispose();
  }

  void _listenForegroundEvents() {
    _fgSub = JarvisFgService.events.listen((event) async {
      if (!mounted) return;
      switch (event) {
        case 'mic_on':
          setState(() {
            _fgMicOn = true;
            _status = 'Background: Mic ON — say "Hey Jarvis"';
          });
          break;
        case 'mic_off':
          setState(() {
            _fgMicOn = false;
            _status = 'Background: Mic OFF — tap Mic in notification';
          });
          break;
        case 'stopped':
          setState(() {
            _fgRunning = false;
            _fgMicOn = false;
            _status = 'Background service stopped.';
          });
          break;
        case 'wake':
          await _onHeyJarvisFromBackground();
          break;
      }
    });
  }

  Future<void> _syncForegroundState() async {
    final running = await JarvisFgService.isRunning();
    final mic = await JarvisFgService.isMicOn();
    if (mounted) {
      setState(() {
        _fgRunning = running;
        _fgMicOn = mic;
      });
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _silentAuthOnly();
      _stopForegroundForInAppUse();
      _syncForegroundState();
    }
  }

  /// Background service off while using the app (avoids mic clash + long listen).
  Future<void> _stopForegroundForInAppUse() async {
    if (!_fgRunning) return;
    await JarvisFgService.stop();
    if (mounted) {
      setState(() {
        _fgRunning = false;
        _fgMicOn = false;
      });
    }
  }

  Future<void> _listenAuthDeepLink() async {
    try {
      final initial = await _appLinks.getInitialLink();
      if (initial != null) _handleAuthLink(initial);
      _appLinks.uriLinkStream.listen((uri) => _handleAuthLink(uri));
    } catch (_) {}
  }

  void _handleAuthLink(Uri uri) {
    if (uri.scheme == 'jarvis' && uri.host == 'auth') {
      _silentAuthOnly();
    }
  }

  void _initWebView() {
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF000D1A))
      ..setUserAgent(_kJarvisUserAgent)
      ..addJavaScriptChannel(
        'JarvisNativeBridge',
        onMessageReceived: (m) => _onBridgeMessage(m.message),
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: _onNavigationRequest,
          onPageFinished: (_) => _injectMobileHooks(),
        ),
      )
      ..loadRequest(Uri.parse(JarvisConfig.homeUrl));

    final platform = _web.platform;
    if (platform is AndroidWebViewController) {
      platform.setMediaPlaybackRequiresUserGesture(false);
      platform.setOnPlatformPermissionRequest((request) => request.grant());
    }
  }

  Future<void> _initVoice() async {
    final mic = await Permission.microphone.request();
    if (!mic.isGranted) {
      setState(() => _status = 'Microphone permission required, sir.');
      return;
    }
    if (Platform.isAndroid) {
      await Permission.notification.request();
    }
    final cloud = await _stt.isAvailable;
    if (mounted) {
      setState(() {
        _voiceReady = mic.isGranted && cloud;
        _status = cloud
            ? 'Tap mic, or ear icon for notification bar (like screen recorder).'
            : 'GEMINI_API_KEY missing on server.';
      });
    }
  }

  Future<void> _silentAuthOnly() async {
    await _web.runJavaScript(
      "try { scheduleCheckAuth({ silent: true, skipGmailProbe: true }); } catch(e) { try { checkAuth({ silent: true, skipGmailProbe: true }); } catch(x) {} }",
    );
  }

  Future<void> _hardRefresh() async {
    final bust = '${JarvisConfig.homeUrl}?_=${DateTime.now().millisecondsSinceEpoch}';
    await _web.loadRequest(Uri.parse(bust));
    await Future<void>.delayed(const Duration(milliseconds: 600));
    await _injectMobileHooks();
  }

  NavigationDecision _onNavigationRequest(NavigationRequest request) {
    if (_mustOpenExternally(request.url)) {
      _openExternal(request.url);
      return NavigationDecision.prevent;
    }
    return NavigationDecision.navigate;
  }

  bool _mustOpenExternally(String url) {
    final u = url.toLowerCase();
    return u.contains('accounts.google.com') ||
        u.contains('/auth/google') ||
        u.contains('/auth/callback') ||
        u.contains('oauth2');
  }

  Future<void> _openExternal(String url) async {
    final uri = Uri.parse(url);
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  Future<void> _openGoogleAuth() async {
    await _openExternal('${JarvisConfig.baseUrl}/auth/google?mobile=1');
  }

  void _onBridgeMessage(String raw) {
    try {
      final data = jsonDecode(raw) as Map<String, dynamic>;
      if (data['type'] == 'auth') _openGoogleAuth();
    } catch (_) {
      if (raw == 'auth') _openGoogleAuth();
    }
  }

  Future<void> _injectMobileHooks() async {
    await _web.runJavaScript('''
      window.IS_JARVIS_APP = true;
      document.body.classList.add('jarvis-app');
      try {
        if (typeof cloudSttAvailable !== 'undefined') {
          cloudSttAvailable = true;
          useCloudStt = true;
        }
        scheduleCheckAuth({ silent: true, skipGmailProbe: true });
      } catch(e) {}
    ''');
  }

  Future<void> _toggleForeground() async {
    if (_fgRunning) {
      await JarvisFgService.stop();
      setState(() {
        _fgRunning = false;
        _fgMicOn = false;
        _status = 'Background service stopped.';
      });
      return;
    }
    final mic = await Permission.microphone.request();
    if (!mic.isGranted) return;
    await JarvisFgService.start(micOn: true);
    setState(() {
      _fgRunning = true;
      _fgMicOn = true;
      _status = 'JARVIS in notification — Mic ON. Use Mic OFF or Close (X) there.';
    });
  }

  Future<void> _onHeyJarvisFromBackground() async {
    if (_busy || _recording) return;
    if (mounted) setState(() => _status = 'Hey Jarvis — speak your command…');
    await _startAutoListen(wakeMode: true);
  }

  Future<void> _startAutoListen({bool wakeMode = false}) async {
    if (!_voiceReady || _busy) return;
    await _tts.stop();
    await _stopForegroundForInAppUse();
    await Future<void>.delayed(const Duration(milliseconds: 150));
    if (!mounted) return;
    setState(() {
      _recording = true;
      _busy = false;
      _status = 'Listening…';
    });
    await _stt.startRecordingWithAutoStop(
      mode: SttListenMode.wake,
      onAutoStop: () {
        if (mounted && _recording) _finishRecording();
      },
    );
  }

  Future<void> _onMicPressed() async {
    if (!_voiceReady) return;
    if (_recording) {
      await _stt.cancel();
      setState(() {
        _recording = false;
        _status = 'Cancelled.';
      });
      return;
    }
    if (_busy) return;
    await _startAutoListen();
  }

  Future<void> _finishRecording() async {
    if (!_recording) return;
    setState(() {
      _recording = false;
      _busy = true;
      _status = 'Processing…';
    });

    try {
      final text = await _stt.stopAndTranscribe();
      if (text == null || text.trim().isEmpty) {
        setState(() {
          _busy = false;
          _status = 'Could not hear you — speak clearly after Hey Jarvis, sir.';
        });
        return;
      }
      await _handleVoiceCommand(text.trim());
    } catch (e) {
      setState(() {
        _busy = false;
        _status = 'Voice error: $e';
      });
    }
  }

  bool _isOpenAppCommand(String lower) {
    if (WhatsAppVoice.isSendCommand(lower)) return false;
    if (AppTaskVoice.shouldHandleOpenAndTask(lower)) return false;
    if (!RegExp(r'\b(open|launch|start)\b').hasMatch(lower)) return false;
    if (RegExp(r'\b(and go to|and visit|and navigate|and search)\b').hasMatch(lower)) {
      return true;
    }
    if (RegExp(r'\b(rfq|supplier|bottle|budget|quotation|sourcing)\b').hasMatch(lower)) {
      if (RegExp(r'\b(?:open|go to)\s+.+\s+in\s+(?:google\s+)?chrome\b').hasMatch(lower) ||
          RegExp(r'\bin\s+(?:google\s+)?chrome\b').hasMatch(lower)) {
        return true;
      }
      return false;
    }
    return true;
  }

  Future<void> _handleVoiceCommand(String phrase) async {
    phrase = AppLauncher.normalizeOpenCommand(phrase);
    final lower = phrase.toLowerCase();

    if (WhatsAppVoice.isSendCommand(lower)) {
      final msg = await WhatsAppVoice.sendFromVoice(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (CallVoice.shouldHandle(phrase)) {
      setState(() => _status = 'Placing call…');
      final msg = await CallVoice.execute(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    // Browser in Chrome / website — before generic open-app routing.
    final browserMsg = await BrowserIntent.tryOpen(phrase);
    if (browserMsg != null) {
      setState(() {
        _busy = false;
        _status = browserMsg;
      });
      await _tts.speak(browserMsg);
      return;
    }

    if (AppTaskVoice.shouldHandleOpenAndTask(lower)) {
      setState(() => _status = 'Running task…');
      final msg = await AppTaskVoice.execute(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (AppAccountAutoVoice.shouldHandleAuto(lower)) {
      setState(() => _status = 'Auto login or register…');
      final msg = await AppAccountAutoVoice.executeAuto(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (AppRegisterVoice.shouldHandle(lower)) {
      setState(() => _status = 'Opening app and registering…');
      final msg = await AppRegisterVoice.execute(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (AppLoginVoice.shouldHandle(lower)) {
      setState(() => _status = 'Opening app and logging in…');
      final msg = await AppLoginVoice.execute(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (RfqSupplierVoice.shouldHandle(lower)) {
      setState(() => _status = 'RFQ: searching suppliers…');
      final msg = await _rfqVoice.execute(
        phrase,
        web: _web,
        onStatus: (s) {
          if (mounted) setState(() => _status = s);
        },
      );
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg.length > 200 ? '${msg.substring(0, 200)}…' : msg);
      return;
    }

    if (_isOpenAppCommand(lower) && !JarvisAutomation.needsAutomation(lower)) {
      final msg = await AppLauncher.openByVoice(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (JarvisAutomation.needsAutomation(lower) ||
        (_isOpenAppCommand(lower) && RegExp(r'\b(search|find|click|type)\b').hasMatch(lower))) {
      setState(() => _status = 'Planning automation…');
      final msg = await _automation.executeFromVoice(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    setState(() => _status = 'JARVIS working…');

    final escaped = jsonEncode(phrase);
    await _web.runJavaScript('''
      (async function() {
        try {
          if (typeof processVoiceQuery === 'function') {
            await processVoiceQuery($escaped);
          } else if (typeof askJarvis === 'function') {
            await askJarvis($escaped);
          }
        } catch (e) { console.error(e); }
      })();
    ''');

    setState(() {
      _busy = false;
      _status = 'Done — see reply below, sir.';
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('J.A.R.V.I.S.'),
        backgroundColor: const Color(0xFF001828),
        actions: [
          IconButton(
            tooltip: _fgRunning
                ? 'Background ON — tap notification Mic/Close'
                : 'Start background (notification bar)',
            icon: Icon(
              _fgRunning ? Icons.notifications_active : Icons.notifications_off_outlined,
            ),
            color: _fgRunning ? const Color(0xFF00FF88) : null,
            onPressed: _toggleForeground,
          ),
          IconButton(
            icon: const Icon(Icons.login),
            onPressed: _openGoogleAuth,
          ),
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: _hardRefresh,
          ),
        ],
      ),
      body: Column(
        children: [
          Material(
            color: const Color(0xFF001828),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      _status,
                      style: const TextStyle(fontSize: 12, color: Color(0xFFB8EAF8)),
                      maxLines: 4,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const SizedBox(width: 8),
                  FloatingActionButton.small(
                    heroTag: 'mic',
                    backgroundColor: _recording ? Colors.redAccent : const Color(0xFF00D4FF),
                    onPressed: _onMicPressed,
                    child: Icon(_recording ? Icons.close : Icons.mic),
                  ),
                ],
              ),
            ),
          ),
          const Divider(height: 1, color: Color(0x3300D4FF)),
          Expanded(child: WebViewWidget(controller: _web)),
        ],
      ),
    );
  }
}
