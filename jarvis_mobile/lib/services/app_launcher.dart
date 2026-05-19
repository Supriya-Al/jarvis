import 'package:url_launcher/url_launcher.dart';

import 'native_launcher.dart';

/// Voice "open X" — uses native PackageManager (no chooser sheet).
class AppLauncher {
  static const Map<String, List<String>> _aliases = {
    'gallery': ['com.google.android.apps.photos', 'com.sec.android.gallery3d'],
    'photos': ['com.google.android.apps.photos'],
    'chrome': ['com.android.chrome', 'com.chrome.beta', 'com.chrome.dev'],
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
    'jarvis': ['com.jarvis.assistant.jarvis_mobile'],
  };

  static String? matchAppName(String phrase) {
    final t = phrase.toLowerCase().trim();
    final open = RegExp(
      r'(?:hey\s+jarvis[,\s]*)?(?:open|launch|start)\s+(.+)$',
      caseSensitive: false,
    );
    final m = open.firstMatch(t);
    var target = (m?.group(1) ?? t).trim();
    target = target.replaceAll(RegExp(r'\s+app$'), '').trim();
    if (target.isEmpty) return null;
    if (_aliases.containsKey(target)) return target;
    if (target == 'camera' || target.contains('camera')) return 'camera';
    final keys = _aliases.keys.toList()..sort((a, b) => b.length.compareTo(a.length));
    for (final key in keys) {
      if (target == key || target.contains(key)) return key;
    }
    return target;
  }

  static Future<String> openByVoice(String raw) async {
    final key = matchAppName(raw);
    if (key == null) return 'Could not understand which app to open, sir.';

    if (key == 'camera') {
      final ok = await NativeLauncher.openCamera();
      return ok ? 'Opening camera, sir.' : 'Could not open camera, sir.';
    }

    final pkgs = _aliases[key];
    if (pkgs == null) {
      return 'App "$key" is not mapped yet, sir. Try whatsapp, instagram, flipkart, or paytm.';
    }
    if (pkgs.contains('com.jarvis.assistant.jarvis_mobile')) {
      return 'JARVIS is already running, sir.';
    }

    if (await NativeLauncher.openFirst(pkgs)) {
      return 'Opening $key, sir.';
    }

    final market = Uri.parse('market://details?id=${pkgs.first}');
    if (await canLaunchUrl(market)) {
      await launchUrl(market, mode: LaunchMode.externalApplication);
      return '$key is not installed. Opened Play Store, sir.';
    }
    return 'Could not open $key, sir.';
  }
}
