// Sends a real ticket to a printer (or to tool/fake_printer.dart) using the
// same payload builder the app uses.
//
//   dart run tool/print_check.dart 192.168.1.50
//   dart run tool/print_check.dart 127.0.0.1 --test
import 'dart:convert';
import 'dart:io';

import 'package:menutech/models/order_model.dart';
import 'package:menutech/services/ticket_payload_builder.dart';

Future<void> main(List<String> args) async {
  final host = args.isNotEmpty && !args.first.startsWith('--')
      ? args.first
      : '127.0.0.1';
  final port = _intArg(args, '--port') ?? 9100;
  final useTestTicket = args.contains('--test');

  final payload = useTestTicket
      ? TicketPayloadBuilder.buildTestTicket(printerIp: host)
      : TicketPayloadBuilder.build(_sampleOrder(), _sampleConfig);

  stdout.writeln(payload);
  stdout.writeln('Connecting to $host:$port ...');

  try {
    final socket = await Socket.connect(host, port,
        timeout: const Duration(seconds: 5));
    socket.add(utf8.encode(payload));
    await socket.flush();
    await socket.close();
    stdout.writeln('OK: ${utf8.encode(payload).length} bytes sent to $host:$port');
    exit(0);
  } on SocketException catch (error) {
    stderr.writeln('FAILED: $error');
    exitCode = 1;
  }
}

Map<String, dynamic> get _sampleConfig => {
      'config': {
        'header_text': 'TAQUERIA MENUTECH',
        'footer_text': 'Gracias por su compra\nPowered by Menutech',
        'show_logo': false,
      }
    };

OrderModel _sampleOrder() => OrderModel(
      id: 'test-0001-aaaa-bbbb',
      userId: 'user-1',
      customerName: 'Ana Pérez',
      customerPhone: '555-123-4567',
      address: 'Calle Niño Perdido 12, Centro',
      reference: 'Portón azul',
      orderType: 'delivery',
      status: 'accepted',
      totalAmount: 260.0,
      subtotal: 240.0,
      deliveryFee: 30.0,
      deliveryZoneName: 'Centro',
      discountAmount: 10.0,
      appliedPromo: {'headline': '2x1'},
      items: [
        OrderItem(
          name: 'Taco al pastor',
          quantity: 2,
          price: 45.0,
          total: 90.0,
          size: 'Grande',
          toppings: ['Cebolla', 'Cilantro'],
          instructions: 'Sin salsa',
        ),
        OrderItem(name: 'Agua de horchata', quantity: 3, price: 50.0, total: 150.0),
      ],
      createdAt: DateTime.now(),
      customerNotes: 'Tocar el timbre y llamar al llegar',
      paymentMethod: 'cash',
      paymentStatus: 'unpaid',
    );

int? _intArg(List<String> args, String name) {
  final index = args.indexOf(name);
  if (index == -1 || index + 1 >= args.length) return null;
  return int.tryParse(args[index + 1]);
}
