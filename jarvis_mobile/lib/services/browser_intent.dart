import 'package:url_launcher/url_launcher.dart';

import 'app_launcher.dart';
import 'native_launcher.dart';

/// Browser vs app routing — additive only. Does not change [AppLauncher.openByVoice].
///
/// Examples:
/// - open youtube in chrome
/// - open alibaba website in google chrome
/// - open alibaba website in google chrome and search for water bottle suppliers
/// - open flipkart website and search for laptops
class BrowserIntent {
  static final RegExp _openVerb = RegExp(r'\b(open|launch|start)\b', caseSensitive: false);

  /// open alibaba website in google chrome and search for water bottle suppliers
  static final RegExp _websiteInChromeAndSearch = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$',
    caseSensitive: false,
  );

  /// open alibaba in google chrome and search for suppliers
  static final RegExp _inChromeAndSearch = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$',
    caseSensitive: false,
  );

  /// open amazon website and search for phones (opens in Chrome)
  static final RegExp _websiteAndSearch = RegExp(
    r'^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s+and\s+search(?:\s+for)?\s+(.+)$',
    caseSensitive: false,
  );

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

  /// Chrome + website + search (no RFQ) — used to avoid RFQ stealing browser commands.
  static bool isWebsiteChromeSearchCommand(String phrase) {
    final t = _fixTypos(phrase.trim());
    return _websiteInChromeAndSearch.hasMatch(t) ||
        _inChromeAndSearch.hasMatch(t) ||
        _websiteAndSearch.hasMatch(t);
  }

  /// Returns a status message if handled; null → fall through to existing logic.
  static Future<String?> tryOpen(String phrase) async {
    if (!_openVerb.hasMatch(phrase)) return null;

    final cleaned = _fixTypos(AppLauncher.normalizeOpenCommand(phrase));
    final request = _parse(cleaned);
    if (request == null) return null;

    return _openInChrome(request);
  }

  static String _fixTypos(String s) {
    return s
        .replaceAll(RegExp(r'\bwebsie\b', caseSensitive: false), 'website')
        .replaceAll(RegExp(r'\bgoogel\b', caseSensitive: false), 'google');
  }

  static _Request? _parse(String phrase) {
    final t = phrase.trim();
    if (t.isEmpty) return null;

    if (RegExp(r'\bopen\s+.+\s+app\b', caseSensitive: false).hasMatch(t)) {
      return null;
    }

    if (RegExp(
      r'^(?:open|launch|start)\s+(?:google\s+)?chrome\s+and\s+',
      caseSensitive: false,
    ).hasMatch(t)) {
      return null;
    }

    // RFQ full pipeline (quotation + qty/budget) — not simple browser search.
    if (RegExp(
      r'\b(quotation|quatation|rfq|budget|\d+\s*(?:quantit|units|pieces|pcs))\b',
      caseSensitive: false,
    ).hasMatch(t)) {
      return null;
    }

    final webChromeSearch = _websiteInChromeAndSearch.firstMatch(t);
    if (webChromeSearch != null) {
      final site = _cleanTarget(webChromeSearch.group(1)!);
      final query = _cleanTarget(webChromeSearch.group(2)!);
      if (site.isNotEmpty && query.isNotEmpty && !_isBrowserName(site)) {
        return _Request(site, isSearch: true, searchQuery: query, siteSearch: true);
      }
    }

    final chromeSearch = _inChromeAndSearch.firstMatch(t);
    if (chromeSearch != null) {
      final site = _cleanTarget(chromeSearch.group(1)!);
      final query = _cleanTarget(chromeSearch.group(2)!);
      if (site.isNotEmpty && query.isNotEmpty && !_isBrowserName(site)) {
        return _Request(site, isSearch: true, searchQuery: query, siteSearch: true);
      }
    }

    final webSearch = _websiteAndSearch.firstMatch(t);
    if (webSearch != null) {
      final site = _cleanTarget(webSearch.group(1)!);
      final query = _cleanTarget(webSearch.group(2)!);
      if (site.isNotEmpty && query.isNotEmpty && !_isBrowserName(site)) {
        return _Request(site, isSearch: true, searchQuery: query, siteSearch: true);
      }
    }

    final searchChrome = _searchInChrome.firstMatch(t);
    if (searchChrome != null) {
      final site = _cleanTarget(searchChrome.group(1)!);
      final query = _cleanTarget(searchChrome.group(2)!);
      if (site.isNotEmpty && query.isNotEmpty) {
        return _Request(site, isSearch: true, searchQuery: query, siteSearch: true);
      }
    }

    final inChrome = _inChrome.firstMatch(t);
    if (inChrome != null) {
      final target = _cleanTarget(inChrome.group(1)!);
      if (target.isNotEmpty && !_isBrowserName(target)) {
        return _Request(target, isSearch: false);
      }
    }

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

  static Future<String> _openInChrome(_Request req) async {
    final String url;
    if (req.isSearch && req.searchQuery != null && req.searchQuery!.isNotEmpty) {
      url = req.siteSearch
          ? AppLauncher.resolveSiteSearchUrl(req.target, req.searchQuery!)
          : AppLauncher.resolveUrl(req.searchQuery!, isSearch: true);
    } else {
      url = AppLauncher.resolveUrl(req.target, isSearch: false);
    }

    final pkgs = AppLauncher.packagesFor('chrome') ??
        AppLauncher.packagesFor('google chrome') ??
        AppLauncher.packagesFor('browser');

    if (pkgs != null) {
      for (final pkg in pkgs) {
        if (await NativeLauncher.openUrlInApp(pkg, url)) {
          if (req.isSearch && req.searchQuery != null) {
            return 'Searching ${req.target} for ${req.searchQuery} in Chrome, sir.';
          }
          return 'Opening ${req.target} in Chrome, sir.';
        }
      }
    }

    final uri = Uri.parse(url);
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
      return req.isSearch && req.searchQuery != null
          ? 'Searching ${req.target} for ${req.searchQuery} in browser, sir.'
          : 'Opened ${req.target} in browser, sir.';
    }

    return 'Could not open ${req.target} in Chrome, sir.';
  }
}

class _Request {
  const _Request(
    this.target, {
    required this.isSearch,
    this.searchQuery,
    this.siteSearch = false,
  });
  final String target;
  final bool isSearch;
  final String? searchQuery;
  final bool siteSearch;
}
