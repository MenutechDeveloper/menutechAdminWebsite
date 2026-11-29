import 'package:flutter_test/flutter_test.dart';
import 'package:menutech/models/order_model.dart';
import 'package:menutech/services/ticket_payload_builder.dart';

OrderModel _sampleOrder() => OrderModel(
      id: '123e4567-e89b-12d3-a456-426614174000',
      userId: 'user-1',
      customerName: 'Ana Pérez',
      customerPhone: '555-1234',
      address: 'Calle 1 #23, Col. Centro',
      reference: 'Portón azul',
      orderType: 'delivery',
      status: 'accepted',
      totalAmount: 120.0,
      subtotal: 100.0,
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
      ],
      createdAt: DateTime(2026, 11, 26, 10, 30),
      customerNotes: 'Tocar el timbre',
      paymentMethod: 'online',
      paymentStatus: 'paid',
      deliveryDate: '2026-11-27',
      deliveryTime: '19:30',
    );

void main() {
  final printedAt = DateTime(2026, 11, 26, 10, 30);

  group('build', () {
    test('renders header, order data, items, totals and payment', () {
      final payload = TicketPayloadBuilder.build(
        _sampleOrder(),
        {
          'config': {'header_text': 'TAQUERIA', 'footer_text': 'Gracias'}
        },
        printedAt: printedAt,
      );
      final lines = payload.trim().split('\n');

      expect(lines.first, startsWith('[C]<img>'));
      expect(lines[1], '[C]<b>TAQUERIA</b>');
      expect(lines[2], '[C]ORDER TICKET');
      expect(payload, contains('[L]Order ID: 123e4567'));
      expect(payload, contains('[L]Date: 2026-11-26 10:30'));
      expect(payload, contains('[L]Type: DELIVERY'));
      expect(payload, contains('[L]Customer: Ana Pérez'));
      expect(payload, contains('[L]Phone: 555-1234'));
      expect(payload, contains('[L]Address: Calle 1 #23, Col. Centro'));
      expect(payload, contains('[L]Ref: Portón azul'));
      expect(payload, contains('[L]Scheduled: 2026-11-27 19:30'));
      expect(payload, contains('[L]2x Taco al pastor[R]\$ 90.00'));
      expect(payload, contains('[L]  Size: Grande'));
      expect(payload, contains('[L]  Toppings: Cebolla, Cilantro'));
      expect(payload, contains('[L]  Note: Sin salsa'));
      expect(payload, contains('[L]Subtotal:[R]\$ 100.00'));
      expect(payload, contains('[L]Delivery (Centro):[R]\$ 30.00'));
      expect(payload, contains('[L]Promo (2x1):[R]-\$ 10.00'));
      expect(payload, contains('[L]<b>TOTAL</b>[R]<b>\$120.00</b>'));
      expect(payload, contains('[L]Payment: ONLINE (paid)'));
      expect(payload, contains('[L]NOTES:'));
      expect(payload, contains('[L]Tocar el timbre'));
      expect(lines.last, '[C]Gracias');
    });

    test('keeps every footer line centered', () {
      final payload = TicketPayloadBuilder.build(
        _sampleOrder(),
        {
          'config': {'footer_text': 'Gracias\nVuelva pronto'}
        },
        printedAt: printedAt,
      );
      final lines = payload.trim().split('\n');
      expect(lines[lines.length - 2], '[C]Gracias');
      expect(lines.last, '[C]Vuelva pronto');
    });

    test('uses the Menutech logo when the ticket config has none', () {
      final payload = TicketPayloadBuilder.build(_sampleOrder(), null,
          printedAt: printedAt);
      expect(payload, contains(TicketPayloadBuilder.defaultLogoUrl));
      expect(payload, contains('[C]<b>MENUTECH</b>'));
    });

    test('honours show_logo=false and includeLogo=false', () {
      final hiddenByConfig = TicketPayloadBuilder.build(
        _sampleOrder(),
        {
          'config': {'show_logo': false}
        },
        printedAt: printedAt,
      );
      expect(hiddenByConfig, isNot(contains('<img>')));

      final hiddenByFallback = TicketPayloadBuilder.build(
        _sampleOrder(),
        null,
        includeLogo: false,
        printedAt: printedAt,
      );
      expect(hiddenByFallback, isNot(contains('<img>')));
    });

    test('accepts the ticket config as a JSON string', () {
      final payload = TicketPayloadBuilder.build(
        _sampleOrder(),
        {
          'config':
              '{"header_text":"SUSHI BAR","logo_url":"https://cdn.test/logo.png"}'
        },
        printedAt: printedAt,
      );
      expect(payload, contains('[C]<b>SUSHI BAR</b>'));
      expect(payload, contains('[C]<img>https://cdn.test/logo.png</img>'));
    });

    test('strips markup characters coming from customer data', () {
      final order = OrderModel(
        id: 'abcdefgh-1234',
        userId: 'user-1',
        customerName: '<b>Mario</b> [R]hack',
        customerPhone: '555',
        orderType: 'pickup',
        status: 'pending',
        totalAmount: 10,
        items: [
          OrderItem(
            name: 'Pizza <b>grande</b>',
            quantity: 1,
            price: 10,
            instructions: 'linea1\nlinea2 [C]',
          ),
        ],
        createdAt: DateTime(2026, 11, 26, 10, 30),
        customerNotes: 'nota\nsegunda nota',
      );

      final payload =
          TicketPayloadBuilder.build(order, null, printedAt: printedAt);

      expect(payload, contains('[L]Customer: bMario/b (R)hack'));
      expect(payload, contains('[L]1x Pizza bgrande/b[R]\$ 10.00'));
      expect(payload, contains('[L]  Note: linea1\n[L]linea2 (C)'));
      expect(payload, contains('[L]nota\n[L]segunda nota'));
      // The only markup left is the one the ticket itself writes.
      final tags = RegExp(r'\[[^\]]*\]')
          .allMatches(payload)
          .map((m) => m.group(0))
          .toSet();
      expect(tags, {'[C]', '[L]', '[R]'});
    });

    test('omits optional blocks when there is no fee, discount or notes', () {
      final order = OrderModel(
        id: 'short',
        userId: 'user-1',
        customerName: 'Luis',
        customerPhone: '555',
        orderType: 'pickup',
        status: 'pending',
        totalAmount: 25.5,
        items: [
          OrderItem(name: 'Café', quantity: 1, price: 25.5),
        ],
        createdAt: DateTime(2026, 11, 26, 10, 30),
      );

      final payload =
          TicketPayloadBuilder.build(order, null, printedAt: printedAt);

      expect(payload, contains('[L]Order ID: short'));
      expect(payload, isNot(contains('Subtotal')));
      expect(payload, isNot(contains('Delivery')));
      expect(payload, isNot(contains('Promo')));
      expect(payload, isNot(contains('NOTES')));
      expect(payload, isNot(contains('Payment:')));
      expect(payload, isNot(contains('Scheduled:')));
      expect(payload, contains('[L]<b>TOTAL</b>[R]<b>\$25.50</b>'));
    });
  });

  group('buildTestTicket', () {
    test('contains everything needed to validate a printer', () {
      final payload = TicketPayloadBuilder.buildTestTicket(
        printerIp: '192.168.1.50',
        now: printedAt,
      );

      expect(payload, contains('[C]PRINTER TEST'));
      expect(payload, contains('[L]Printer: 192.168.1.50'));
      expect(payload, contains('[L]Date: 2026-11-26 10:30'));
      expect(payload, contains('Accents: ÁÉÍÓÚ áéíóú ñÑ ¿¡'));
      expect(payload, contains('[L]Item[R]\$ 9.99'));
      expect(payload, contains('Powered by Menutech'));
    });
  });

  group('clean', () {
    test('collapses whitespace and neutralises markup', () {
      expect(TicketPayloadBuilder.clean('  a\n b  '), 'a b');
      expect(TicketPayloadBuilder.clean('[R]<b>x</b>'), '(R)bx/b');
      expect(TicketPayloadBuilder.clean(null), '');
    });

    test('cleanMultiline keeps line breaks and prefixes each line', () {
      expect(
        TicketPayloadBuilder.cleanMultiline('uno\n\n dos '),
        'uno\n[L]dos',
      );
    });
  });
}
