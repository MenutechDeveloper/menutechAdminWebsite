import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:menutech/models/order_model.dart';
import 'package:menutech/services/ticket_payload_builder.dart';

/// The Android plugin opens a raw TCP socket to the printer on port 9100 and
/// writes the encoded ticket. These tests exercise the real socket path so we
/// know the payload (including accents and the ñ) arrives byte for byte, the
/// same way `flutter_thermal_printer_pos` sends it.
void main() {
  test('ticket payload reaches a raw TCP listener unchanged', () async {
    // Ephemeral port so the test never clashes with a real printer or with
    // tool/fake_printer.dart (which uses 9100, the port the plugin targets).
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close());

    final order = OrderModel(
      id: 'order-tcp-0001',
      userId: 'user-1',
      customerName: 'Ana Pérez',
      customerPhone: '555-1234',
      address: 'Calle Niño Perdido 12',
      orderType: 'pickup',
      status: 'accepted',
      totalAmount: 45.5,
      items: [
        OrderItem(name: 'Café con leche', quantity: 1, price: 45.5),
      ],
      createdAt: DateTime(2026, 11, 26, 10, 30),
    );
    final payload = TicketPayloadBuilder.build(
      order,
      null,
      printedAt: DateTime(2026, 11, 26, 10, 30),
    );

    final received = <int>[];
    final finished = Completer<void>();
    server.listen((socket) {
      socket.listen(
        received.addAll,
        onDone: () {
          socket.destroy();
          if (!finished.isCompleted) finished.complete();
        },
        onError: (Object error) {
          if (!finished.isCompleted) finished.completeError(error);
        },
      );
    });

    final client = await Socket.connect(
      server.address,
      server.port,
      timeout: const Duration(seconds: 2),
    );
    client.add(utf8.encode(payload));
    await client.flush();
    await client.close();
    await finished.future.timeout(const Duration(seconds: 5));

    final decoded = utf8.decode(received);
    expect(decoded, payload);
    expect(decoded, contains('Ana Pérez'));
    expect(decoded, contains('Café con leche'));
    expect(decoded, contains('Calle Niño Perdido 12'));
  });

  test('connection to a closed printer port fails fast', () async {
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final port = server.port;
    await server.close();

    await expectLater(
      Socket.connect(InternetAddress.loopbackIPv4, port,
          timeout: const Duration(seconds: 2)),
      throwsA(isA<SocketException>()),
    );
  });
}
