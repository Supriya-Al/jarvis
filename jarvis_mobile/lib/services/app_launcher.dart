import 'package:url_launcher/url_launcher.dart';

import 'native_launcher.dart';

/// Voice "open X", "open X and go to Y", search in app, etc.
class AppLauncher {
  static const Map<String, List<String>> _aliases = {
    'gallery': ['com.google.android.apps.photos', 'com.sec.android.gallery3d'],
    'photos': ['com.google.android.apps.photos'],
    'chrome': ['com.android.chrome', 'com.chrome.beta', 'com.chrome.dev'],
    'google chrome': ['com.android.chrome', 'com.chrome.beta', 'com.chrome.dev'],
    'browser': ['com.android.chrome'],
    'whatsapp': ['com.whatsapp', 'com.whatsapp.w4b'],
    'gmail': ['com.google.android.gm'],
    'mail': ['com.google.android.gm'],
    'maps': ['com.google.android.apps.maps'],
    'google maps': ['com.google.android.apps.maps'],
    'settings': ['com.android.settings'],
    'play store': ['com.android.vending'],
    'playstore': ['com.android.vending'],
    'youtube': ['com.google.android.youtube'],
    'contacts': ['com.google.android.contacts', 'com.android.contacts'],
    'phone': ['com.google.android.dialer', 'com.android.dialer', 'com.samsung.android.dialer'],
    'dialer': ['com.google.android.dialer', 'com.android.dialer'],
    'truecaller': ['com.truecaller'],
    'messages': ['com.google.android.apps.messaging', 'com.samsung.android.messaging'],
    'sms': ['com.google.android.apps.messaging'],
    'calculator': ['com.google.android.calculator', 'com.sec.android.app.popupcalculator'],
    'clock': ['com.google.android.deskclock', 'com.sec.android.app.clockpackage'],
    'files': ['com.google.android.documentsui', 'com.sec.android.app.myfiles'],
    'netflix': ['com.netflix.mediaclient'],
    'instagram': ['com.instagram.android'],
    'facebook': ['com.facebook.katana'],
    'snapchat': ['com.snapchat.android'],
    'spotify': ['com.spotify.music'],
    'telegram': ['org.telegram.messenger', 'org.telegram.messenger.web'],
    'amazon': ['in.amazon.mShop.android.shopping', 'com.amazon.mShop.android.shopping'],
    'flipkart': ['com.flipkart.android'],
    'instamart': ['in.swiggy.instamart', 'com.application.zomato'],
    'swiggy': ['in.swiggy.android'],
    'zomato': ['com.application.zomato'],
    'blinkit': ['com.grofers.customerapp'],
    'zepto': ['com.zeptoconsumerapp'],
    'myntra': ['com.myntra.android'],
    'meesho': ['com.meesho.supply'],
    'paytm': ['net.one97.paytm'],
    'phonepe': ['com.phonepe.app'],
    'gpay': ['com.google.android.apps.nbu.paisa.user'],
    'google pay': ['com.google.android.apps.nbu.paisa.user'],
    'bhim': ['in.org.npci.upiapp'],
    'hotstar': ['in.startv.hotstar', 'com.disney.disneyplus'],
    'prime video': ['com.amazon.avod.thirdpartyclient'],
    'linkedin': ['com.linkedin.android'],
    'twitter': ['com.twitter.android'],
    'x': ['com.twitter.android'],
    'notes': ['com.google.android.keep'],
    'keep': ['com.google.android.keep'],
    'calendar': ['com.google.android.calendar'],
    'drive': ['com.google.android.apps.docs'],
    'uber': ['com.ubercab'],
    'ola': ['com.olacabs.customer'],
    'book my show': ['com.bt.bms'],
    'bookmyshow': ['com.bt.bms'],
    'bms': ['com.bt.bms'],
    'alibaba': ['com.alibaba.intl.android.apps.poseidon', 'com.alibaba.wireless'],
    'alibaba.com': ['com.alibaba.intl.android.apps.poseidon', 'com.alibaba.wireless'],
    'jarvis': ['com.jarvis.assistant.jarvis_mobile'],
    'pinterest': ['com.pinterest'],
    'reddit': ['com.reddit.frontpage'],
    'discord': ['com.discord'],
    'zoom': ['us.zoom.videomeetings'],
    'teams': ['com.microsoft.teams'],
    'outlook': ['com.microsoft.office.outlook'],
    'microsoft teams': ['com.microsoft.teams'],
    'google': ['com.google.android.googlequicksearchbox'],
    'google app': ['com.google.android.googlequicksearchbox'],
    'camera': ['com.android.camera2', 'com.google.android.GoogleCamera'],
    'music': ['com.google.android.apps.youtube.music', 'com.spotify.music'],
    'youtube music': ['com.google.android.apps.youtube.music'],
    'wynk': ['com.bsbportal.music'],
    'jio cinema': ['com.jio.media.ondemand'],
    'jiocinema': ['com.jio.media.ondemand'],
    'cred': ['com.dreamplug.androidapp'],
    'rapido': ['com.rapido.passenger'],
    'ola money': ['com.olacabs.olamoney'],
    'naukri': ['naukriApp.appModules.login'],
    'linkedin learning': ['com.linkedin.android.learning'],
  };

  static const Map<String, String> _knownSites = {
    'alibaba': 'https://www.alibaba.com',
    'amazon': 'https://www.amazon.in',
    'flipkart': 'https://www.flipkart.com',
    'google': 'https://www.google.com',
    'youtube': 'https://www.youtube.com',
    'facebook': 'https://www.facebook.com',
    'instagram': 'https://www.instagram.com',
    'linkedin': 'https://www.linkedin.com',
    'twitter': 'https://twitter.com',
    'x': 'https://twitter.com',
    'whatsapp': 'https://web.whatsapp.com',
    'indiamart': 'https://www.indiamart.com',
    'made in china': 'https://www.made-in-china.com',
    'made-in-china': 'https://www.made-in-china.com',
    'wikipedia': 'https://www.wikipedia.org',
    'reddit': 'https://www.reddit.com',
    'netflix': 'https://www.netflix.com',
    'spotify': 'https://open.spotify.com',
    'paytm': 'https://paytm.com',
    'phonepe': 'https://www.phonepe.com',
    'swiggy': 'https://www.swiggy.com',
    'zomato': 'https://www.zomato.com',
    'myntra': 'https://www.myntra.com',
    'meesho': 'https://www.meesho.com',
    'gmail': 'https://mail.google.com',
    'outlook': 'https://outlook.live.com',
  };

  static List<String>? packagesFor(String appKey) => _aliases[appKey];

  /// Strip Tamil/noise; normalize "go to X" → "open X" for shared parsers.
  static String normalizeOpenCommand(String raw) {
    var t = raw.trim();
    t = t.replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ').replaceAll(RegExp(r'\s+'), ' ').trim();

    final goTo = RegExp(
      r'(?:hey\s+jarvis[,\s]*)?(go to|visit|navigate to)\s+(.+)$',
      caseSensitive: false,
    );
    final gm = goTo.firstMatch(t);
    if (gm != null) {
      var rest = gm.group(2)!.trim();
      rest = rest.split(RegExp(r'[.,!?;]')).first.trim();
      return 'open $rest';
    }

    final play = RegExp(
      r'(?:hey\s+jarvis[,\s]*)?play\s+(.+)$',
      caseSensitive: false,
    );
    final pm = play.firstMatch(t);
    if (pm != null) {
      var rest = pm.group(1)!.trim();
      rest = rest.split(RegExp(r'[.,!?;]')).first.trim();
      return 'open $rest';
    }

    final open = RegExp(
      r'(?:hey\s+jarvis[,\s]*)?(open|launch|start)\s+(.+)$',
      caseSensitive: false,
    );
    final m = open.firstMatch(t);
    if (m != null) {
      final verb = m.group(1)!;
      var rest = m.group(2)!.trim();
      rest = rest.split(RegExp(r'[.,!?;]')).first.trim();
      return '$verb $rest'.trim();
    }
    return t;
  }

  /// App name from "open X" even when not in the built-in alias list.
  static String? extractOpenTarget(String phrase) {
    final t = normalizeOpenCommand(phrase).toLowerCase().trim();
    final m = RegExp(
      r'(?:hey\s+jarvis[,\s]*)?(?:open|launch|start|play)\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(t);
    if (m == null) return null;
    var target = m.group(1)!.trim();
    final andSplit = RegExp(
      r'\s+and\s+(?:go to|visit|navigate to|open|search|search for|find)\s+',
      caseSensitive: false,
    );
    if (andSplit.hasMatch(target)) {
      target = target.split(andSplit).first.trim();
    }
    target = target.split(RegExp(r'[.,!?;]')).first.trim();
    target = target.replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ').trim();
    target = target.replaceAll(RegExp(r'\s+'), ' ');
    target = target.replaceAll(RegExp(r'\s+app$'), '').trim();
    return target.isEmpty ? null : target;
  }

  static String? matchAppName(String phrase) {
    final t = normalizeOpenCommand(phrase).toLowerCase().trim();
    if (RegExp(r'\b(call|dial|ring)\b').hasMatch(t) && !t.contains('whatsapp')) {
      return null;
    }
    final open = RegExp(
      r'(?:hey\s+jarvis[,\s]*)?(?:open|launch|start|play)\s+(.+)$',
      caseSensitive: false,
    );
    final m = open.firstMatch(t);
    var target = (m?.group(1) ?? t).trim();
    target = target.split(RegExp(r'[.,!?;]')).first.trim();
    target = target.replaceAll(RegExp(r'[\u0B80-\u0BFF]+'), ' ').trim();
    target = target.replaceAll(RegExp(r'\s+'), ' ');
    target = target.replaceAll(RegExp(r'\s+app$'), '').trim();
    if (target.isEmpty) return null;

    final andSplit = RegExp(r'\s+and\s+(?:go to|visit|navigate to|open|search|search for|find)\s+', caseSensitive: false);
    if (andSplit.hasMatch(target)) {
      target = target.split(andSplit).first.trim();
    }
    final commaTask = RegExp(r'\s*,\s*(?:go to|visit|open|search)\s+', caseSensitive: false);
    if (commaTask.hasMatch(target)) {
      target = target.split(commaTask).first.trim();
    }

    if (_aliases.containsKey(target)) return target;
    if (target == 'camera' || target.contains('camera')) return 'camera';
    final keys = _aliases.keys.toList()..sort((a, b) => b.length.compareTo(a.length));
    for (final key in keys) {
      if (target == key) return key;
      if (target.startsWith(key)) {
        final rest = target.substring(key.length);
        if (rest.isEmpty || rest.startsWith(' ') || rest.startsWith('.') || rest.startsWith(',')) {
          return key;
        }
      }
      // "book my show" spoken vs alias "bookmyshow"
      if (compactKey(key) == compactKey(target)) return key;
    }
    return null;
  }

  static String compactKey(String s) =>
      s.toLowerCase().replaceAll(RegExp(r'[^a-z0-9]'), '');

  static _LaunchTask? parseTask(String raw) {
    final t = raw.toLowerCase().trim();
    final verb = r'(?:open|launch|start|go to|visit|navigate to)';
    final patterns = [
      RegExp(
        '$verb\\s+(.+?)\\s+and\\s+(?:go to|visit|navigate to|open)\\s+(?:the\\s+)?(.+)\$',
        caseSensitive: false,
      ),
      RegExp(
        '$verb\\s+(.+?)\\s+and\\s+search(?:\\s+for)?\\s+(.+)\$',
        caseSensitive: false,
      ),
      RegExp(
        '$verb\\s+(.+?)\\s+and\\s+(.+)\$',
        caseSensitive: false,
      ),
    ];
    for (final p in patterns) {
      final m = p.firstMatch(t);
      if (m == null) continue;
      final appPart = m.group(1)!.trim();
      final taskPart = m.group(2)!.trim();
      if (taskPart.isEmpty) continue;
      final appKey = matchAppName('open $appPart');
      if (appKey == null) continue;
      final isSearch = p.pattern.contains('search');
      return _LaunchTask(appKey: appKey, task: taskPart, isSearch: isSearch);
    }
    return null;
  }

  /// Site search inside Chrome (e.g. Alibaba, Amazon, Flipkart).
  static String resolveSiteSearchUrl(String siteName, String query) {
    final q = Uri.encodeComponent(query.trim());
    var key = siteName.toLowerCase().trim();
    key = key.replaceAll(RegExp(r'\s+(?:website|site|web)$'), '').trim();
    key = key.replaceAll(RegExp(r'\.(com|in|org|net)$'), '').trim();

    final templates = <String, String>{
      'alibaba': 'https://www.alibaba.com/trade/search?SearchText=$q',
      'amazon': 'https://www.amazon.in/s?k=$q',
      'flipkart': 'https://www.flipkart.com/search?q=$q',
      'indiamart': 'https://dir.indiamart.com/search.mp?ss=$q',
      'made in china': 'https://www.made-in-china.com/productdirectory.do?word=$q',
      'made-in-china': 'https://www.made-in-china.com/productdirectory.do?word=$q',
      'myntra': 'https://www.myntra.com/search?q=$q',
      'meesho': 'https://www.meesho.com/search?q=$q',
      'ebay': 'https://www.ebay.com/sch/i.html?_nkw=$q',
      'walmart': 'https://www.walmart.com/search?q=$q',
      'youtube': 'https://www.youtube.com/results?search_query=$q',
      'google': 'https://www.google.com/search?q=$q',
    };

    if (templates.containsKey(key)) return templates[key]!;

    for (final e in _knownSites.entries) {
      if (key == e.key || key.contains(e.key) || e.key.contains(key)) {
        final host = Uri.parse(e.value).host;
        return 'https://www.google.com/search?q=${Uri.encodeComponent('site:$host $query')}';
      }
    }

    return 'https://www.google.com/search?q=$q';
  }

  /// Real homepage for a spoken site name or domain; null if not a known site.
  static String? resolveSiteHomeUrl(String siteKeyword) {
    var s = siteKeyword.trim();
    s = s.replaceAll(RegExp(r'\s+(?:website|site|web)$', caseSensitive: false), '').trim();
    final key = s.toLowerCase();
    if (_knownSites.containsKey(key)) return _knownSites[key];
    for (final e in _knownSites.entries) {
      if (key == e.key || key.contains(e.key)) return e.value;
    }
    if (RegExp(r'^https?://', caseSensitive: false).hasMatch(s)) return s;
    if (RegExp(r'^[a-z0-9][-a-z0-9.]*\.[a-z]{2,}', caseSensitive: false).hasMatch(s)) {
      return s.startsWith('http') ? s : 'https://$s';
    }
    return null;
  }

  /// Product search on a B2B/e‑commerce site when known; else Google search.
  static String tradeSearchUrlForResolvedSite(String siteKeyword, String query) {
    final sk = siteKeyword.trim();
    final q = query.trim();
    if (q.isEmpty) {
      return resolveSiteHomeUrl(sk) ?? resolveUrl(sk, isSearch: false);
    }
    if (resolveSiteHomeUrl(sk) != null) {
      return resolveSiteSearchUrl(sk, q);
    }
    return 'https://www.google.com/search?q=${Uri.encodeComponent('$sk $q')}';
  }

  static String resolveUrl(String target, {bool isSearch = false}) {
    var s = target.trim();
    s = s.replaceAll(RegExp(r'\s+website$'), '').trim();
    s = s.replaceAll(RegExp(r'\s+site$'), '').trim();

    // "alibaba and search water supplier" → site trade search.
    if (!isSearch) {
      final chained = RegExp(
        r'^(.+?)\s+and\s+search(?:\s+for)?\s+(.+)$',
        caseSensitive: false,
      ).firstMatch(s);
      if (chained != null) {
        var sitePart = chained.group(1)!.trim();
        final queryPart = chained.group(2)!.trim();
        sitePart = sitePart.replaceFirst(
          RegExp(r'^(?:go to|visit|navigate to|open)\s+(?:the\s+)?', caseSensitive: false),
          '',
        ).trim();
        return tradeSearchUrlForResolvedSite(sitePart, queryPart);
      }
    }

    if (isSearch) {
      final onSite = RegExp(
        r'^(.+?)\s+(?:on|in)\s+(.+)$',
        caseSensitive: false,
      ).firstMatch(s);
      if (onSite != null) {
        return tradeSearchUrlForResolvedSite(onSite.group(2)!, onSite.group(1)!);
      }
      return 'https://www.google.com/search?q=${Uri.encodeComponent(s)}';
    }

    if (RegExp(r'^https?://', caseSensitive: false).hasMatch(s)) return s;
    if (RegExp(r'^[a-z0-9][-a-z0-9.]*\.[a-z]{2,}', caseSensitive: false).hasMatch(s)) {
      return s.startsWith('http') ? s : 'https://$s';
    }
    final home = resolveSiteHomeUrl(s);
    if (home != null) return home;
    return 'https://www.google.com/search?q=${Uri.encodeComponent(s)}';
  }

  static String _resolveTaskUrl(_LaunchTask task) {
    if (!task.isSearch) {
      return resolveUrl(task.task, isSearch: false);
    }
    final onSite = RegExp(
      r'^(.+?)\s+(?:on|in)\s+(.+)$',
      caseSensitive: false,
    ).firstMatch(task.task.trim());
    if (onSite != null) {
      return tradeSearchUrlForResolvedSite(onSite.group(2)!, onSite.group(1)!);
    }
    final siteKey = matchAppName('open ${task.task}');
    if (siteKey != null && _knownSites.containsKey(siteKey)) {
      return tradeSearchUrlForResolvedSite(siteKey, task.task);
    }
    for (final site in _knownSites.keys) {
      if (task.task.toLowerCase().contains(site)) {
        final q = task.task.toLowerCase().replaceAll(site, '').trim();
        if (q.isNotEmpty) {
          return tradeSearchUrlForResolvedSite(site, q);
        }
      }
    }
    if (task.appKey == 'chrome' || task.appKey == 'google chrome' || task.appKey == 'browser') {
      return resolveUrl(task.task, isSearch: true);
    }
    return tradeSearchUrlForResolvedSite(task.appKey, task.task);
  }

  static Future<String> openByVoice(String raw) async {
    final cleaned = normalizeOpenCommand(raw);
    final task = parseTask(cleaned);
    final target = extractOpenTarget(cleaned);
    final appKey = task?.appKey ?? matchAppName(cleaned) ?? target;

    if (appKey == null || appKey.isEmpty) {
      return 'Could not understand which app to open, sir.';
    }

    if (appKey == 'camera') {
      final ok = await NativeLauncher.openCamera();
      return ok ? 'Opening camera, sir.' : 'Could not open camera, sir.';
    }

    final pkgs = _aliases[appKey];
    if (pkgs == null) {
      final installed = await NativeLauncher.openAppByName(appKey);
      if (installed.opened) {
        final name = installed.label ?? appKey;
        return 'Opening $name, sir.';
      }
      return 'No installed app found for "$appKey", sir. Check the name on your phone.';
    }
    if (pkgs.contains('com.jarvis.assistant.jarvis_mobile')) {
      return 'JARVIS is already running, sir.';
    }

    if (task != null) {
      final url = _resolveTaskUrl(task);
      for (final pkg in pkgs) {
        if (await NativeLauncher.openUrlInApp(pkg, url)) {
          final label = task.isSearch ? 'search in $appKey' : 'page in $appKey';
          return 'Opening $label, sir.';
        }
      }
      if (await canLaunchUrl(Uri.parse(url))) {
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
        return 'Opened in browser, sir.';
      }
      return 'Could not open that link in $appKey, sir.';
    }

    if (await NativeLauncher.openFirst(pkgs)) {
      return 'Opening $appKey, sir.';
    }

    final market = Uri.parse('market://details?id=${pkgs.first}');
    if (await canLaunchUrl(market)) {
      await launchUrl(market, mode: LaunchMode.externalApplication);
      return '$appKey is not installed. Opened Play Store, sir.';
    }
    return 'Could not open $appKey, sir.';
  }
}

class _LaunchTask {
  const _LaunchTask({required this.appKey, required this.task, this.isSearch = false});
  final String appKey;
  final String task;
  final bool isSearch;
}
