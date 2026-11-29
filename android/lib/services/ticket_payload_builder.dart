import 'dart:convert';

import 'package:intl/intl.dart';

import '../models/order_model.dart';

/// Builds the tagged text payload that `flutter_thermal_printer_pos` converts to
/// ESC/POS commands (DantSu ESCPOS-ThermalPrinter-Android).
///
/// Supported tags: `[L]` left, `[C]` center, `[R]` right, `<b>bold</b>`,
/// `<img>url</img>`. Any other bracket or angle bracket in customer text makes
/// the native parser throw, so every user supplied string is sanitized first.
class TicketPayloadBuilder {
  static const String defaultLogoUrl =
      'https://menutech.services/assets/img/logomt.png';

  static String build(
    OrderModel order,
    Map<String, dynamic>? configData, {
    bool includeLogo = true,
    DateTime? printedAt,
  }) {
    final config = _decodeConfig(configData);

    final header = clean(config?['header_text'] as String? ?? 'MENUTECH');
    final footer = cleanMultiline(
      config?['footer_text'] as String? ??
          'Thank you for your order!\nPowered by Menutech',
      linePrefix: '[C]',
    );
    final logoUrl = config?['logo_url'] as String?;
    final showLogo = includeLogo && (config?['show_logo'] ?? true) == true;

    final sb = StringBuffer();

    if (showLogo) {
      final logo = (logoUrl != null && logoUrl.trim().isNotEmpty)
          ? logoUrl.trim()
          : defaultLogoUrl;
      sb.writeln('[C]<img>$logo</img>');
    }

    sb.writeln('[C]<b>$header</b>');
    sb.writeln('[C]ORDER TICKET');
    sb.writeln('[C]================================');

    final displayId =
        order.id.length > 8 ? order.id.substring(0, 8) : order.id;
    sb.writeln('[L]Order ID: ${clean(displayId)}');
    sb.writeln(
        '[L]Date: ${DateFormat('yyyy-MM-dd HH:mm').format(printedAt ?? order.createdAt)}');
    sb.writeln('[L]Type: ${clean(order.orderType).toUpperCase()}');
    sb.writeln('[C]--------------------------------');

    sb.writeln('[L]Customer: ${clean(order.customerName)}');
    sb.writeln('[L]Phone: ${clean(order.customerPhone)}');
    if (order.address != null && order.address!.trim().isNotEmpty) {
      sb.writeln('[L]Address: ${cleanMultiline(order.address)}');
    }
    if (order.reference != null && order.reference!.trim().isNotEmpty) {
      sb.writeln('[L]Ref: ${cleanMultiline(order.reference)}');
    }
    if (_hasValue(order.deliveryDate) || _hasValue(order.deliveryTime)) {
      final scheduled = [order.deliveryDate, order.deliveryTime]
          .where(_hasValue)
          .map(clean)
          .join(' ');
      sb.writeln('[L]Scheduled: $scheduled');
    }
    sb.writeln('[C]--------------------------------');

    sb.writeln('[L]ITEMS:');
    for (final item in order.items) {
      final itemTotal =
          (item.total ?? (item.price * item.quantity)).toStringAsFixed(2);
      sb.writeln('[L]${item.quantity}x ${clean(item.name)}[R]\$ $itemTotal');

      if (_hasValue(item.size)) sb.writeln('[L]  Size: ${clean(item.size)}');
      if (item.toppings != null && item.toppings!.isNotEmpty) {
        sb.writeln('[L]  Toppings: ${clean(item.toppings!.join(', '))}');
      }
      if (_hasValue(item.instructions)) {
        sb.writeln('[L]  Note: ${cleanMultiline(item.instructions)}');
      }
    }

    sb.writeln('[C]--------------------------------');

    final fee = order.deliveryFee ?? 0.0;
    final discount = order.discountAmount ?? 0.0;
    final promoName =
        order.appliedPromo?['headline'] ?? order.appliedPromo?['name'];

    if (fee > 0 || discount > 0) {
      final sub = order.subtotal ?? (order.totalAmount - fee + discount);
      sb.writeln('[L]Subtotal:[R]\$ ${sub.toStringAsFixed(2)}');
      if (fee > 0) {
        final zoneLabel = order.deliveryZoneName != null
            ? 'Delivery (${clean(order.deliveryZoneName)}):'
            : 'Delivery Fee:';
        sb.writeln('[L]$zoneLabel[R]\$ ${fee.toStringAsFixed(2)}');
      }
      if (discount > 0) {
        final label =
            promoName != null ? 'Promo (${clean(promoName.toString())}):' : 'Promo Discount:';
        sb.writeln('[L]$label[R]-\$ ${discount.toStringAsFixed(2)}');
      }
      sb.writeln('[C]--------------------------------');
    }

    sb.writeln(
        '[L]<b>TOTAL</b>[R]<b>\$${order.totalAmount.toStringAsFixed(2)}</b>');

    if (_hasValue(order.paymentMethod)) {
      final status = _hasValue(order.paymentStatus)
          ? ' (${clean(order.paymentStatus)})'
          : '';
      sb.writeln('[L]Payment: ${clean(order.paymentMethod).toUpperCase()}$status');
    }

    if (_hasValue(order.customerNotes)) {
      sb.writeln('[C]--------------------------------');
      sb.writeln('[L]NOTES:');
      sb.writeln('[L]${cleanMultiline(order.customerNotes)}');
    }

    sb.writeln('[C]================================');
    if (footer.isNotEmpty) sb.writeln('[C]$footer');

    return sb.toString();
  }

  /// Small self contained ticket used by the "print test ticket" button so a
  /// restaurant can validate a new printer without creating a real order.
  static String buildTestTicket({
    Map<String, dynamic>? configData,
    String? printerIp,
    DateTime? now,
  }) {
    final config = _decodeConfig(configData);
    final header = clean(config?['header_text'] as String? ?? 'MENUTECH');
    final logoUrl = config?['logo_url'] as String?;
    final stamp = DateFormat('yyyy-MM-dd HH:mm').format(now ?? DateTime.now());

    final sb = StringBuffer()
      ..writeln('[C]<img>${(logoUrl != null && logoUrl.trim().isNotEmpty) ? logoUrl.trim() : defaultLogoUrl}</img>')
      ..writeln('[C]<b>$header</b>')
      ..writeln('[C]PRINTER TEST')
      ..writeln('[C]================================')
      ..writeln('[L]Date: $stamp')
      ..writeln('[L]Printer: ${clean(printerIp ?? 'n/a')}')
      ..writeln('[L]Width: 80mm / 42 chars')
      ..writeln('[C]--------------------------------')
      ..writeln('[L]If you can read this line,')
      ..writeln('[L]the printer and the app are')
      ..writeln('[L]connected correctly.')
      ..writeln('[C]--------------------------------')
      ..writeln('[L]Accents: ÁÉÍÓÚ áéíóú ñÑ ¿¡')
      ..writeln('[L]Symbols: \$ 12.50  #A-1024')
      ..writeln('[L]Item[R]\$ 9.99')
      ..writeln('[C]================================')
      ..writeln('[C]Powered by Menutech');

    return sb.toString();
  }

  /// Removes characters that the native ESC/POS text parser would treat as
  /// markup, and collapses line breaks so a value stays on one ticket line.
  static String clean(String? value) {
    if (value == null) return '';
    return value
        .replaceAll('[', '(')
        .replaceAll(']', ')')
        .replaceAll('<', '')
        .replaceAll('>', '')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
  }

  /// Same as [clean] but keeps line breaks (addresses, notes, footers).
  /// Every extra line gets [linePrefix] so the printer keeps the alignment.
  static String cleanMultiline(String? value, {String linePrefix = '[L]'}) {
    if (value == null) return '';
    return value
        .replaceAll('[', '(')
        .replaceAll(']', ')')
        .replaceAll('<', '')
        .replaceAll('>', '')
        .split(RegExp(r'\r?\n'))
        .map((line) => line.trim())
        .where((line) => line.isNotEmpty)
        .join('\n$linePrefix');
  }

  static Map<String, dynamic>? _decodeConfig(Map<String, dynamic>? configData) {
    final raw = configData?['config'];
    if (raw is Map) {
      return raw.map((key, value) => MapEntry(key.toString(), value));
    }
    if (raw is String && raw.isNotEmpty) {
      try {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          return decoded.map((key, value) => MapEntry(key.toString(), value));
        }
      } catch (_) {}
    }
    return null;
  }

  static bool _hasValue(Object? value) {
    if (value == null) return false;
    final text = value.toString().trim();
    return text.isNotEmpty && text.toLowerCase() != 'null';
  }
}
