import 'package:url_launcher/url_launcher.dart';

import 'app_launcher.dart';
import 'native_launcher.dart';

/// Browser vs app routing — opens websites in Chrome (not native shopping apps).
///
/// Examples:
/// - open youtube in chrome
/// - open alibaba website in google chrome
/// - open alibaba website in google chrome and search for water bottle suppliers
/// - go to alibaba website in chrome and search for water bottle supplier
class BrowserIntent {
  static final RegExp _navVerb = RegExp(
    r'\b(open|launch|start|go to|visit|navigate to)\b',
    caseSensitive: false,
  );

  static final RegExp _websiteInChromeAndSearch = RegExp(
    r'^(?:open|launch|start|go to|visit|navigate to)\s+(.+?)\s+(?:website|site|web)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$',
    caseSensitive: false,
  );

  static final RegExp _inChromeAndSearch = RegExp(
    r'^(?:open|launch|start|go to|visit|navigate to)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$',
    caseSensitive: false,
  );

  static final RegExp _websiteAndSearch = RegExp(
    r'^(?:open|launch|start|go to|visit|navigate to)\s+(.+?)\s+(?:website|site|web)\s+and\s+search(?:\s+for)?\s+(.+)$',
    caseSensitive: false,
  );

  static final RegExp _inChrome = RegExp(
    r'^(?:open|launch|start|go to|visit|navigate to)\s+(.+?)\s+in\s+(?:google\s+)?chrome'
    r'(?:\s+and\s+(?:search(?:\s+for)?|show|find)\s+(.+))?\s*$',
    caseSensitive: false,
  );

  static final RegExp _searchInChrome = RegExp(
    r'^(?:open|launch|start|go to|visit|navigate to)\s+(.+?)\s+and\s+search(?:\s+for)?\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$',
    caseSensitive: false,
  );

  static final RegExp _websiteOnly = RegExp(
    r'^(?:open|launch|start|go to|visit|navigate to)\s+(.+?)\s+(?:website|site|web)\s*$',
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
    if (!_navVerb.hasMatch(phrase)) return null;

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
      final trailingQuery = inChrome.group(2)?.trim();
      if (target.isNotEmpty && !_isBrowserName(target)) {
        if (trailingQuery != null && trailingQuery.isNotEmpty) {
          return _Request(
            target,
            isSearch: true,
            searchQuery: _cleanTarget(trailingQuery),
            siteSearch: true,
          );
        }
        final isSearch = RegExp(r'\bsearch\b', caseSensitive: false).hasMatch(target);
        return _Request(
          _stripSearchPrefix(target),
          isSearch: isSearch,
        );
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

  static String _stripSearchPrefix(String target) {
    final m = RegExp(r'^search(?:\s+for)?\s+(.+)$', caseSensitive: false).firstMatch(target);
    return m != null ? m.group(1)!.trim() : target;
  }

  static String _urlFor(_Request req) {
    if (req.isSearch && req.searchQuery != null && req.searchQuery!.isNotEmpty) {
      if (req.siteSearch) {
        return AppLauncher.resolveSiteSearchUrl(req.target, req.searchQuery!);
      }
      return AppLauncher.tradeSearchUrlForResolvedSite(req.target, req.searchQuery!);
    }
    if (req.isSearch) {
      return AppLauncher.tradeSearchUrlForResolvedSite(req.target, req.target);
    }
    return AppLauncher.resolveSiteHomeUrl(req.target) ??
        AppLauncher.resolveUrl(req.target, isSearch: false);
  }

  static Future<String> _openInChrome(_Request req) async {
    final url = _urlFor(req);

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
