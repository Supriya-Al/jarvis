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
import 'services/jarvis_android_stt.dart';
import 'services/jarvis_fg_service.dart';
import 'services/native_launcher.dart';
import 'services/jarvis_stt.dart';
import 'services/jarvis_tts.dart';
import 'services/rfq_supplier_voice.dart';
import 'services/website_rpa_voice.dart';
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
  final WebsiteRpaVoice _websiteRpa = WebsiteRpaVoice();
  final AppLinks _appLinks = AppLinks();
  late final WebViewController _web;

  StreamSubscription<String>? _fgSub;
  bool _recording = false;
  bool _busy = false;
  bool _fgRunning = false;
  bool _fgMicOn = false;
  bool _continuousMic = false;
  String _status = 'Tap mic — or enable background service (bell icon)';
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
    WidgetsBinding.instance.addPostFrameCallback((_) => _collapseNotificationShade());
  }

  void _collapseNotificationShade() {
    if (Platform.isAndroid) {
      NativeLauncher.collapseNotificationShade();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _fgSub?.cancel();
    _stt.dispose();
    _tts.dispose();
    _automation.dispose();
    _rfqVoice.dispose();
    _websiteRpa.dispose();
    super.dispose();
  }

  void _listenForegroundEvents() {
    _fgSub = JarvisFgService.events.listen((event) async {
      if (!mounted) return;
      if (event.startsWith('bg_result:')) {
        final msg = event.substring('bg_result:'.length).trim();
        if (msg.isNotEmpty) {
          setState(() {
            _busy = false;
            _status = msg;
          });
          // No TTS while bell mic is on — avoids mic/speaker conflict with Android STT.
          if (!_fgRunning || !_fgMicOn) {
            await _tts.speak(msg.length > 100 ? '${msg.substring(0, 100)}…' : msg);
          }
        }
        return;
      }
      if (event.startsWith('bg_status:')) {
        final msg = event.substring('bg_status:'.length).trim();
        if (msg.isNotEmpty && mounted) {
          setState(() => _status = msg);
        }
        return;
      }
      if (event.startsWith('voice_command:')) {
        // Legacy fallback — native service should handle commands; avoid cloud mic grab.
        if (_fgRunning && _fgMicOn) return;
        final cmd = event.substring('voice_command:'.length).trim();
        if (cmd.isNotEmpty) await _handleBackgroundVoice(cmd);
        return;
      }
      switch (event) {
        case 'mic_on':
          setState(() {
            _fgMicOn = true;
            _status = 'Background: Mic ON — say a command or "Hey Jarvis"';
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
        case 'capture_cloud':
          // Disabled when bell is on — cloud STT conflicts with Android recognizer.
          if (!_fgRunning || !_fgMicOn) {
            await _handleBackgroundCloudCapture();
          }
          break;
        case 'wake':
          if (_fgRunning && _fgMicOn) {
            if (mounted) {
              setState(() => _status = 'Listening… say: open YouTube, call Mom');
            }
            break;
          }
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
      _collapseNotificationShade();
      _silentAuthOnly();
      _syncForegroundState();
    }
  }

  /// Pause notification mic while in-app cloud STT runs (keeps background service alive).
  Future<void> _pauseForegroundMicForCapture() async {
    if (_fgRunning && _fgMicOn) await JarvisFgService.pauseMic();
  }

  Future<void> _resumeForegroundMicAfterCapture() async {
    if (_fgRunning && _fgMicOn && !_continuousMic) {
      await JarvisFgService.resumeMic();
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
    final androidStt = Platform.isAndroid && await JarvisAndroidStt.isAvailable;
    if (mounted) {
      setState(() {
        _voiceReady = mic.isGranted && (cloud || androidStt);
        if (!cloud && !androidStt) {
          _status = 'Voice unavailable — check mic and server GEMINI_API_KEY.';
        } else if (androidStt && cloud) {
          _status =
              'Tap mic — fast Android listen, cloud fallback. Bell = background voice.';
        } else if (androidStt) {
          _status = 'Tap mic — Android listen only (server STT off).';
        } else {
          _status = 'Tap mic (cloud STT). Bell icon = background voice.';
        }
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
    var status = 'JARVIS in notification — Mic ON. Use Mic OFF or Close (X) there.';
    if (Platform.isAndroid) {
      final a11y = await NativeLauncher.isAccessibilityEnabled();
      final restrictedOk = await NativeLauncher.isRestrictedSettingsAllowed();
      if (!a11y && !restrictedOk) {
        final hint = await NativeLauncher.openAccessibilitySetup();
        status =
            '$hint\n\nUntil accessibility is ON: allow Display over other apps, '
            'then use the floating Open button after voice commands.';
      } else if (!a11y) {
        status +=
            '\nAuto-open: Settings → Accessibility → Downloaded apps → JARVIS ON.';
        status +=
            '\nAlso allow Display over other apps (floating Open button backup).';
      } else {
        status +=
            '\nAllow Display over other apps if an app does not open automatically.';
      }
    }
    setState(() {
      _fgRunning = true;
      _fgMicOn = true;
      _status = status;
    });
  }

  Future<void> _onHeyJarvisFromBackground() async {
    if (_fgRunning && _fgMicOn) return;
    if (_busy || _recording || _continuousMic) return;
    if (mounted) setState(() => _status = 'Hey Jarvis — speak your command…');
    await _startAutoListen(wakeMode: true);
  }

  Future<void> _handleBackgroundCloudCapture() async {
    if (_fgRunning && _fgMicOn) return;
    if (_busy || _recording || _continuousMic) return;
    await _startAutoListen(wakeMode: true, backgroundCapture: true);
  }

  Future<void> _tryBackgroundCall(String phrase) async {
    if (!CallVoice.shouldHandle(phrase)) return;
    if (mounted) setState(() => _status = 'Background call: finding contact…');
    final msg = await CallVoice.executeFromBackground(phrase);
    if (mounted) {
      setState(() {
        _busy = false;
        _status = msg;
      });
    }
    if (!_fgRunning || !_fgMicOn) {
      await _tts.speak(msg.length > 120 ? '${msg.substring(0, 120)}…' : msg);
    }
  }

  bool _isLocalOpenCommand(String text) {
    final lower = text.toLowerCase();
    return RegExp(r'\b(open|oepn|launch|start|go to|visit|play)\b').hasMatch(lower) &&
        !RegExp(r'\b(chrome|browser)\b').hasMatch(lower);
  }

  Future<void> _handleBackgroundVoice(String nativeHint) async {
    if (_fgRunning && _fgMicOn) return;
    if (_busy || _recording || _continuousMic) return;
    _busy = true;
    await _pauseForegroundMicForCapture();
    try {
      var t = nativeHint.trim();
      t = t.replaceAll(
        RegExp(r'^(hey|hay|hello)\s+jarvis[,.]?\s*', caseSensitive: false),
        '',
      );
      if (t.isEmpty) {
        _busy = false;
        await _startAutoListen(backgroundCapture: true);
        return;
      }
      await NativeLauncher.bringToForeground();
      if (CallVoice.shouldHandle(t)) {
        await _tryBackgroundCall(t);
        return;
      }
      if (_isLocalOpenCommand(t)) {
        final msg = await AppLauncher.openByVoice(t);
        if (mounted) {
          setState(() {
            _busy = false;
            _status = msg;
          });
        }
        await _tts.speak(msg);
        return;
      }
      if (mounted) setState(() => _status = 'Background: $t');
      await _handleVoiceCommand(t);
    } finally {
      if (mounted && !_continuousMic && !_recording) {
        setState(() => _busy = false);
      }
      await _resumeForegroundMicAfterCapture();
    }
  }

  Future<void> _endContinuousMicSession({String? reason}) async {
    _continuousMic = false;
    await JarvisAndroidStt.cancel();
    await _stt.cancel();
    if (!mounted) return;
    setState(() {
      _recording = false;
      _busy = false;
      _status = reason ?? 'Mic off, sir.';
    });
    await _resumeForegroundMicAfterCapture();
  }

  Future<void> _startAutoListen({
    bool wakeMode = false,
    bool backgroundCapture = false,
  }) async {
    if (!_voiceReady) return;
    if (_busy && !_recording) return;

    // Bell mic ON = Android listens only; never grab mic for cloud STT.
    if (_fgRunning && _fgMicOn && !_continuousMic) {
      if (mounted) {
        setState(() => _status = 'Background mic active — use bell, or tap in-app mic (pauses bell)');
      }
      return;
    }

    await _tts.stop();
    await _pauseForegroundMicForCapture();
    await Future<void>.delayed(const Duration(milliseconds: 200));
    if (!mounted) return;

    final idleMs = _continuousMic || backgroundCapture ? 15000 : 6000;

    // In-app: Android STT first, then Gemini record+transcribe if Android fails.
    if (Platform.isAndroid && !backgroundCapture) {
      setState(() {
        _recording = true;
        _busy = false;
        _status = _continuousMic ? 'Listening… (mic stays on)' : 'Listening…';
      });

      final android = await JarvisAndroidStt.listenOnce(
        lang: 'en-IN',
        timeoutMs: idleMs + 4000,
      );
      if (!mounted) return;
      setState(() => _recording = false);

      var cmd = '';
      if (android.ok && android.transcript != null) {
        cmd = _stripWakePrefix(android.transcript!.trim());
      }

      if (cmd.isNotEmpty) {
        await _onTranscriptReady(
          cmd,
          continuous: _continuousMic,
          backgroundCapture: false,
        );
        return;
      }

      if (!await _stt.isAvailable) {
        if (_continuousMic) {
          await _endContinuousMicSession(reason: 'Could not hear you, sir.');
        } else if (mounted) {
          setState(() {
            _busy = false;
            _status = 'Could not hear you — speak clearly, sir.';
          });
          await _resumeForegroundMicAfterCapture();
        }
        return;
      }

      if (mounted) {
        setState(() => _status = 'Cloud listen…');
      }
      await _startGeminiRecording(
        continuous: _continuousMic,
        backgroundCapture: false,
        idleMs: idleMs,
      );
      return;
    }

    await _startGeminiRecording(
      continuous: _continuousMic,
      backgroundCapture: backgroundCapture,
      idleMs: idleMs,
    );
  }

  Future<void> _startGeminiRecording({
    required bool continuous,
    required bool backgroundCapture,
    required int idleMs,
  }) async {
    if (!mounted) return;
    setState(() {
      _recording = true;
      _busy = false;
      _status = backgroundCapture
          ? 'Background: listening (cloud STT)…'
          : (continuous ? 'Listening… (cloud, mic stays on)' : 'Listening… (cloud)');
    });

    await _stt.startRecordingWithAutoStop(
      mode: SttListenMode.wake,
      noSpeechTimeoutMs: idleMs,
      onSpeechDetected: () {
        if (mounted && continuous) {
          setState(() => _status = 'Listening… (cloud, mic stays on)');
        }
      },
      onAutoStop: () {
        if (mounted && _recording) {
          _finishRecording(continuous: continuous, backgroundCapture: backgroundCapture);
        }
      },
    );
  }

  Future<void> _onMicPressed() async {
    if (!_voiceReady) return;
    if (_continuousMic || _recording) {
      await _endContinuousMicSession(reason: 'Mic turned off, sir.');
      return;
    }
    if (_busy) return;

    _continuousMic = true;
    // In-app cloud mic: stop bell service so only one listener owns the mic.
    if (_fgRunning) {
      await JarvisFgService.stop();
      setState(() {
        _fgRunning = false;
        _fgMicOn = false;
      });
    } else {
      await _pauseForegroundMicForCapture();
    }
    await _startAutoListen();
  }

  Future<void> _finishRecording({
    bool continuous = false,
    bool backgroundCapture = false,
  }) async {
    if (!_recording) return;
    setState(() {
      _recording = false;
      _busy = true;
      _status = 'Processing (cloud)…';
    });

    try {
      final text = await _stt.stopAndTranscribe();
      if (text == null || text.trim().isEmpty) {
        if (continuous) {
          await _endContinuousMicSession(reason: 'Mic off after 15 seconds of silence, sir.');
          return;
        }
        setState(() {
          _busy = false;
          _status = backgroundCapture
              ? 'Could not hear a command in background, sir.'
              : 'Could not hear you — speak clearly, sir.';
        });
        await _resumeForegroundMicAfterCapture();
        return;
      }

      final cmd = _stripWakePrefix(text.trim());
      if (cmd.isEmpty) {
        if (continuous) {
          setState(() {
            _busy = false;
            _status = 'Say your command…';
          });
          await _startAutoListen();
          return;
        }
        setState(() {
          _busy = false;
          _status = 'Could not hear a command, sir.';
        });
        await _resumeForegroundMicAfterCapture();
        return;
      }

      await _onTranscriptReady(
        cmd,
        continuous: continuous,
        backgroundCapture: backgroundCapture,
      );
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Voice error: $e';
        });
      }
      if (continuous && _continuousMic) {
        await _startAutoListen();
        return;
      }
    }

    if (!continuous && !backgroundCapture) {
      await _resumeForegroundMicAfterCapture();
    }
  }

  Future<void> _onTranscriptReady(
    String cmd, {
    required bool continuous,
    required bool backgroundCapture,
  }) async {
    if (!mounted) return;
    setState(() {
      _busy = true;
      _status = 'Processing…';
    });

    try {
      if (backgroundCapture) {
        if (_fgRunning && _fgMicOn) {
          setState(() {
            _busy = false;
            _status = 'Use bell mic for background, sir.';
          });
          return;
        }
        if (CallVoice.shouldHandle(cmd)) {
          await _tryBackgroundCall(cmd);
          await _resumeForegroundMicAfterCapture();
          return;
        }
      }

      await _handleVoiceCommand(cmd);

      if (continuous && mounted && _continuousMic) {
        setState(() {
          _busy = false;
          _status = 'Listening again…';
        });
        await _startAutoListen();
        return;
      }

      if (backgroundCapture) {
        await _resumeForegroundMicAfterCapture();
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _status = 'Voice error: $e';
        });
      }
      if (continuous && _continuousMic) {
        await _startAutoListen();
        return;
      }
    }

    if (!continuous && !backgroundCapture) {
      await _resumeForegroundMicAfterCapture();
    }
  }

  String _stripWakePrefix(String text) {
    return text
        .replaceAll(RegExp(r'^(hey|hay|hello)\s+jarvis[,.]?\s*', caseSensitive: false), '')
        .trim();
  }

  bool _isOpenAppCommand(String lower) {
    if (WhatsAppVoice.isSendCommand(lower)) return false;
    if (CallVoice.shouldHandle(lower)) return false;
    if (AppTaskVoice.shouldHandleOpenAndTask(lower)) return false;
    if (!RegExp(r'\b(open|launch|start|go to|visit|play)\b').hasMatch(lower)) {
      return false;
    }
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

    if (CallVoice.shouldHandle(phrase) ||
        (RegExp(r'\b(call|dial|ring)\b').hasMatch(lower) && !lower.contains('whatsapp'))) {
      setState(() => _status = 'Placing call…');
      final msg = await CallVoice.execute(phrase);
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg);
      return;
    }

    if (WebsiteRpaVoice.shouldHandle(phrase)) {
      setState(() => _status = 'Website RPA workflow…');
      final msg = await _websiteRpa.execute(
        phrase,
        web: _web,
        onProgress: (line) {
          if (mounted) setState(() => _status = line);
        },
      );
      setState(() {
        _busy = false;
        _status = msg;
      });
      await _tts.speak(msg.split('\n').first);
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
                : 'Background voice (bell) — works when app in recent apps',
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
                    child: Icon(
                      _continuousMic || _recording ? Icons.mic_off : Icons.mic,
                    ),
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
