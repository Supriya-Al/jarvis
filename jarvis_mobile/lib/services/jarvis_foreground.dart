import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:flutter_foreground_task/models/service_request_result.dart';

/// Keeps mic alive for "Hey Jarvis" when app is in background.
class JarvisForeground {
  static Future<void> init() async {
    FlutterForegroundTask.init(
      androidNotificationOptions: AndroidNotificationOptions(
        channelId: 'jarvis_wake',
        channelName: 'JARVIS Background',
        channelDescription: 'Listening for "Hey Jarvis"',
        onlyAlertOnce: true,
      ),
      iosNotificationOptions: const IOSNotificationOptions(showNotification: false),
      foregroundTaskOptions: ForegroundTaskOptions(
        eventAction: ForegroundTaskEventAction.nothing(),
        autoRunOnBoot: false,
        allowWakeLock: true,
        allowWifiLock: true,
      ),
    );
  }

  static Future<bool> start() async {
    if (await FlutterForegroundTask.isRunningService) return true;
    final r = await FlutterForegroundTask.startService(
      serviceId: 61001,
      notificationTitle: 'JARVIS listening',
      notificationText: 'Say "Hey Jarvis" — idle 1 min to sleep',
    );
    return r is ServiceRequestSuccess;
  }

  static Future<void> stop() async {
    if (await FlutterForegroundTask.isRunningService) {
      await FlutterForegroundTask.stopService();
    }
  }
}
