import 'package:flutter/services.dart';

/// Bridge to Tasker (+ AutoInput tasks configured inside Tasker).
class TaskerBridge {
  static const _channel = MethodChannel('com.jarvis.assistant/tasker');

  static Future<bool> isTaskerInstalled() async {
    try {
      return await _channel.invokeMethod<bool>('isTaskerInstalled') ?? false;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> isAutoInputInstalled() async {
    try {
      return await _channel.invokeMethod<bool>('isAutoInputInstalled') ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Run a Tasker task by exact name. Pass [vars] as Tasker `%var` inputs.
  static Future<bool> runTask(String taskName, {Map<String, String> vars = const {}}) async {
    if (taskName.trim().isEmpty) return false;
    try {
      return await _channel.invokeMethod<bool>('runTask', {
            'taskName': taskName,
            'vars': vars,
          }) ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Standard task names — create these in Tasker with AutoInput actions.
  static const taskOpenUrl = 'Jarvis_Open_URL';
  static const taskTypeText = 'Jarvis_AutoInput_Type';
  static const taskClickText = 'Jarvis_AutoInput_Click';
  static const taskSearch = 'Jarvis_AutoInput_Search';
  static const taskSequence = 'Jarvis_Run_Sequence';

  /// Email/password UI login (vars: %email %password %app %command).
  static const taskAppLogin = 'Jarvis_App_Login';

  /// New account signup (vars: %email %password %app %command).
  static const taskAppRegister = 'Jarvis_App_Register';

  /// Full website RPA: search → seller chat → collect email (vars: %site %query %step %message).
  static const taskWebsiteWorkflow = 'Jarvis_Website_Workflow';
}
