import 'package:url_launcher/url_launcher.dart';

import 'app_launcher.dart';
import 'native_launcher.dart';

/// Browser vs app routing — additive only. Does not change [AppLauncher.openByVoice].
///
/// Handles phrases that today wrongly open the native app, e.g.:
/// - "open youtube in chrome"
/// - "open alibaba website in google chrome"
/// - "open alibaba website" (web, no Chrome word)
///
/// Existing "open chrome and go to X" stays in [AppLauncher.openByVoice].
class BrowserIntent {
  static final RegExp _openVerb = RegExp(r'\b(open|launch|start)\b', caseSensitive: false);

  static final RegExp _inChrome = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$',
    caseSensitive: false,
  );

  static final RegExp _searchInChrome = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+and\s+search(?:\s+for)?\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$',
    caseSensitive: false,
  );

  static final RegExp _websiteOnly = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s*$',
    caseSensitive: false,
  );

  /// Returns a status message if handled; null → fall through to existing logic.
  static Future<String?> tryOpen(String phrase) async {
    if (!_openVerb.hasMatch(phrase)) return null;

    final cleaned = AppLauncher.normalizeOpenCommand(phrase);
    final request = _parse(cleaned);
    if (request == null) return null;

    return _openInChrome(request);
  }

  static _Request? _parse(String phrase) {
    final t = phrase.trim();
    if (t.isEmpty) return null;

    // Native app explicit — never browser.
    if (RegExp(r'\bopen\s+.+\s+app\b', caseSensitive: false).hasMatch(t)) {
      return null;
    }

    // Leave "open chrome and go to …" to AppLauncher.parseTask (already works).
    if (RegExp(
      r'^(?:open|launch|start)\s+(?:google\s+)?chrome\s+and\s+',
      caseSensitive: false,
    ).hasMatch(t)) {
      return null;
    }

    // open flipkart and search for phones in chrome
    final searchChrome = _searchInChrome.firstMatch(t);
    if (searchChrome != null) {
      final site = _cleanTarget(searchChrome.group(1)!);
      final query = _cleanTarget(searchChrome.group(2)!);
      if (site.isNotEmpty && query.isNotEmpty) {
        return _Request(site, isSearch: true, searchQuery: query);
      }
    }

    // open youtube in chrome / open alibaba website in google chrome
    final inChrome = _inChrome.firstMatch(t);
    if (inChrome != null) {
      final target = _cleanTarget(inChrome.group(1)!);
      if (target.isNotEmpty && !_isBrowserName(target)) {
        final isSearch = RegExp(r'\bsearch\b', caseSensitive: false).hasMatch(target);
        return _Request(
          _stripSearchPrefix(target),
          isSearch: isSearch,
        );
      }
    }

    // open alibaba website (web without saying chrome)
    final webOnly = _websiteOnly.firstMatch(t);
    if (webOnly != null) {
      final target = _cleanTarget(webOnly.group(1)!);
      if (target.isNotEmpty && !_isBrowserName(target)) {
        return _Request(target, isSearch: false);
      }
    }

    return null;
  }

  static bool _isBrowserName(String target) {
    final k = target.toLowerCase().trim();
    return k == 'chrome' ||
        k == 'google chrome' ||
        k == 'browser' ||
        k.startsWith('google chrome');
  }

  static String _cleanTarget(String raw) {
    var s = raw.trim();
    s = s.replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ').trim();
    s = s.replaceAll(RegExp(r'\s+'), ' ');
    s = s.replaceAll(RegExp(r'\s+(?:website|site|web)$', caseSensitive: false), '').trim();
    return s;
  }

  static String _stripSearchPrefix(String target) {
    final m = RegExp(r'^search(?:\s+for)?\s+(.+)$', caseSensitive: false).firstMatch(target);
    return m != null ? m.group(1)!.trim() : target;
  }

  static Future<String> _openInChrome(_Request req) async {
    final url = AppLauncher.resolveUrl(
      req.isSearch && req.searchQuery != null ? req.searchQuery! : req.target,
      isSearch: req.isSearch,
    );

    final pkgs = AppLauncher.packagesFor('chrome') ??
        AppLauncher.packagesFor('google chrome') ??
        AppLauncher.packagesFor('browser');

    if (pkgs != null) {
      for (final pkg in pkgs) {
        if (await NativeLauncher.openUrlInApp(pkg, url)) {
          if (req.isSearch) {
            final q = req.searchQuery ?? req.target;
            return 'Searching for $q in Chrome, sir.';
          }
          return 'Opening ${req.target} in Chrome, sir.';
        }
      }
    }

    final uri = Uri.parse(url);
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
      return req.isSearch
          ? 'Opened search in browser, sir.'
          : 'Opened ${req.target} in browser, sir.';
    }

    return 'Could not open ${req.target} in Chrome, sir.';
  }
}

class _Request {
  const _Request(this.target, {required this.isSearch, this.searchQuery});
  final String target;
  final bool isSearch;
  final String? searchQuery;
}
