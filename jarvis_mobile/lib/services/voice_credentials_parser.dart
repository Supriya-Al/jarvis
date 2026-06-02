/// Parse email, first name, last name, password from voice text (mirrors server voice-credentials.js).
class VoiceCredentialsParser {
  static final _emailInPhrase = RegExp(
    r'\b(?:email(?:\s+id)?|e-?mail|mail)\s*(?:is|:)?\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})',
    caseSensitive: false,
  );
  static final _emailAny = RegExp(
    r'[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}',
    caseSensitive: false,
  );
  static const _passwordLabel =
      r'(?:password|pass\s*word|paswaord|pasword|passwrd|passwd|pwd)';

  static final _firstName = RegExp(
    r"\b(?:first\s*name|firstname)\s*(?:is|:)?\s*([a-zA-Z][a-zA-Z\s'-]{0,40}?)(?=\s+(?:last\s*name|lastname|$_passwordLabel|email|and|then|register|login|search|on|in|workflow|alibaba)\b|$)",
    caseSensitive: false,
  );
  static final _lastName = RegExp(
    r"\b(?:last\s*name|lastname)\s*(?:is|:)?\s*([a-zA-Z][a-zA-Z\s'-]{0,40}?)(?=\s+(?:first\s*name|$_passwordLabel|email|and|then|register|login|search|on|in|workflow|alibaba)\b|$)",
    caseSensitive: false,
  );
  static final _password = RegExp(
    r'\b$_passwordLabel\s*(?:is|:)?\s*(.+?)(?=\s+(?:first\s*name|last\s*name|email|and|then|register|login|search|on|in|workflow|alibaba|indiamart|amazon|flipkart|ebay)\b|$)',
    caseSensitive: false,
  );

  static String normalizeSpoken(String text) {
    return text
        .replaceAll(RegExp(r'\b(?:paswaord|pasword|passwrd)\b', caseSensitive: false), 'password')
        .replaceAll(RegExp(r'\s+at\s+', caseSensitive: false), '@')
        .replaceAll(RegExp(r'\s+dot\s+', caseSensitive: false), '.')
        .replaceAll(RegExp(r',\s*'), ' ')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
  }

  static VoiceCredentials parse(String phrase) {
    final t = normalizeSpoken(phrase);
    String? email;
    String? firstName;
    String? lastName;
    String? password;

    final em = _emailInPhrase.firstMatch(t);
    if (em != null) {
      email = em.group(1)?.trim();
    } else {
      final any = _emailAny.firstMatch(t);
      email = any?.group(0)?.trim();
    }

    firstName = _firstName.firstMatch(t)?.group(1)?.trim();
    lastName = _lastName.firstMatch(t)?.group(1)?.trim();
    password = _password.firstMatch(t)?.group(1)?.trim().replaceAll(
          RegExp(r'\s+at\s+', caseSensitive: false),
          '@',
        );

    return VoiceCredentials(
      email: email,
      firstName: firstName,
      lastName: lastName,
      password: password,
    );
  }

  static String stripFromCommand(String phrase) {
    var t = normalizeSpoken(phrase);
    t = t.replaceAll(
      RegExp(
        r'\b(?:email(?:\s+id)?|e-?mail)\s*(?:is|:)?\s*[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}',
        caseSensitive: false,
      ),
      ' ',
    );
    t = t.replaceAll(
      RegExp(
        r"\b(?:first\s*name|firstname)\s*(?:is|:)?\s*[a-zA-Z][a-zA-Z\s'-]+",
        caseSensitive: false,
      ),
      ' ',
    );
    t = t.replaceAll(
      RegExp(
        r"\b(?:last\s*name|lastname)\s*(?:is|:)?\s*[a-zA-Z][a-zA-Z\s'-]+",
        caseSensitive: false,
      ),
      ' ',
    );
    t = t.replaceAll(
      RegExp(
        r'\b(?:password|pass\s*word|pwd)\s*(?:is|:)?\s*\S+(?:\s+\S+)?',
        caseSensitive: false,
      ),
      ' ',
    );
    return t.replaceAll(RegExp(r'\s+'), ' ').trim();
  }
}

class VoiceCredentials {
  const VoiceCredentials({
    this.email,
    this.firstName,
    this.lastName,
    this.password,
  });

  final String? email;
  final String? firstName;
  final String? lastName;
  final String? password;

  bool get isComplete => (email ?? '').isNotEmpty && (password ?? '').isNotEmpty;

  bool get hasRegisterNames =>
      (firstName ?? '').isNotEmpty || (lastName ?? '').isNotEmpty;

  Map<String, String> toJson() => {
        if (email != null) 'email': email!,
        if (firstName != null) 'firstName': firstName!,
        if (lastName != null) 'lastName': lastName!,
        if (password != null) 'password': password!,
      };
}
