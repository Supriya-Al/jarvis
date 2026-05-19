import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config.dart';

class JarvisApi {
  JarvisApi({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;

  Future<JarvisChatResponse> chat(String message) async {
    final res = await _client
        .post(
          Uri.parse(JarvisConfig.chatUrl),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({'message': message}),
        )
        .timeout(const Duration(seconds: 90));

    if (res.statusCode != 200) {
      throw Exception('JARVIS HTTP ${res.statusCode}: ${res.body}');
    }
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return JarvisChatResponse(
      reply: data['reply'] as String? ?? '',
      rfqJobId: data['rfqJobId'] as String?,
    );
  }

  Future<JarvisJobResponse> pollJob(String jobId) async {
    final res = await _client
        .get(Uri.parse(JarvisConfig.jobUrl(jobId)))
        .timeout(const Duration(seconds: 30));

    if (res.statusCode != 200) {
      throw Exception('Job HTTP ${res.statusCode}');
    }
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return JarvisJobResponse(
      status: data['status'] as String? ?? 'unknown',
      reply: data['reply'] as String?,
      error: data['error'] as String?,
    );
  }

  Future<String> chatOrPollRfq(String message) async {
    final first = await chat(message);
    if (first.rfqJobId == null || first.rfqJobId!.isEmpty) {
      return first.reply;
    }
    var reply = first.reply;
    for (var i = 0; i < 60; i++) {
      await Future<void>.delayed(const Duration(seconds: 2));
      final job = await pollJob(first.rfqJobId!);
      if (job.status == 'done') {
        return job.reply ?? reply;
      }
      if (job.status == 'error') {
        return 'RFQ failed: ${job.error ?? "unknown"}';
      }
    }
    return '$reply\n\n(RFQ still running on server — open JARVIS web for full results.)';
  }
}

class JarvisChatResponse {
  JarvisChatResponse({required this.reply, this.rfqJobId});
  final String reply;
  final String? rfqJobId;
}

class JarvisJobResponse {
  JarvisJobResponse({required this.status, this.reply, this.error});
  final String status;
  final String? reply;
  final String? error;
}
