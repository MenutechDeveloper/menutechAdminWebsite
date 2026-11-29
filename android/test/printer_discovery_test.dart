import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:menutech/services/printer_discovery.dart';

void main() {
  group('subnetOf', () {
    test('keeps the first three octets', () {
      expect(PrinterDiscovery.subnetOf('192.168.1.57'), '192.168.1');
      expect(PrinterDiscovery.subnetOf('10.0.0.4'), '10.0.0');
    });

    test('rejects values that are not IPv4 addresses', () {
      expect(PrinterDiscovery.subnetOf(null), isNull);
      expect(PrinterDiscovery.subnetOf(''), isNull);
      expect(PrinterDiscovery.subnetOf('sin-red'), isNull);
    });
  });

  group('isReachable', () {
    test('detects an open port', () async {
      final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close());
      expect(
        await PrinterDiscovery.isReachable('127.0.0.1', port: server.port),
        isTrue,
      );
    });

    test('returns false when nothing listens', () async {
      final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      final port = server.port;
      await server.close();
      expect(
        await PrinterDiscovery.isReachable('127.0.0.1',
            port: port, timeout: const Duration(milliseconds: 300)),
        isFalse,
      );
    });
  });

  group('scanSubnet', () {
    test('finds the host that runs the printer', () async {
      final printer = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => printer.close());
      printer.listen((socket) => socket.destroy());

      final found = await PrinterDiscovery.scanSubnet(
        subnet: '127.0.0',
        port: printer.port,
        timeout: const Duration(milliseconds: 200),
      );

      expect(found, ['127.0.0.1']);
    });

    test('returns nothing when the port is closed everywhere', () async {
      final printer = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      final port = printer.port;
      await printer.close();

      final found = await PrinterDiscovery.scanSubnet(
        subnet: '127.0.0',
        port: port,
        timeout: const Duration(milliseconds: 200),
      );

      expect(found, isEmpty);
    });
  });
}
