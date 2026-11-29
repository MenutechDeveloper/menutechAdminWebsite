import 'dart:io';

/// Scans the local network for thermal printers listening on the raw ESC/POS
/// port. Kept free of Flutter imports so it can be exercised by tests and by
/// tool/ scripts against a real socket.
class PrinterDiscovery {
  static const int defaultPort = 9100;
  static const Duration defaultTimeout = Duration(milliseconds: 1500);
  static const int defaultChunkSize = 30;

  /// Returns the hosts of [subnet] (e.g. "192.168.1") that accept a TCP
  /// connection on [port], in ascending order.
  static Future<List<String>> scanSubnet({
    required String subnet,
    int port = defaultPort,
    Duration timeout = defaultTimeout,
    int chunkSize = defaultChunkSize,
  }) async {
    final found = <String>[];
    for (int i = 1; i < 255; i += chunkSize) {
      final tasks = <Future<String?>>[];
      for (int j = i; j < i + chunkSize && j < 255; j++) {
        tasks.add(isReachable('$subnet.$j', port: port, timeout: timeout)
            .then((ok) => ok ? '$subnet.$j' : null));
      }
      for (final host in await Future.wait(tasks)) {
        if (host != null) found.add(host);
      }
    }
    return found;
  }

  /// Converts a local IPv4 address into its /24 prefix.
  static String? subnetOf(String? localIp) {
    if (localIp == null) return null;
    final lastDot = localIp.lastIndexOf('.');
    if (lastDot <= 0) return null;
    return localIp.substring(0, lastDot);
  }

  static Future<bool> isReachable(
    String host, {
    int port = defaultPort,
    Duration timeout = defaultTimeout,
  }) async {
    try {
      final socket = await Socket.connect(host, port, timeout: timeout);
      socket.destroy();
      return true;
    } on SocketException {
      return false;
    } catch (_) {
      return false;
    }
  }
}
