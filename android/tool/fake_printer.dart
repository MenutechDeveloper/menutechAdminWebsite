// Fake ESC/POS network printer used to verify that the app sends the ticket to
// the right place with the right content, without owning an Epson printer.
//
//   dart run tool/fake_printer.dart [--port 9100] [--out build/last_ticket.txt]
//
// Start it on a computer connected to the same Wi-Fi as the tablet, then point
// the app to that computer's IP (Settings > Printer Settings > ADD). Every
// ticket the app sends is saved to disk and rendered in the terminal.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

const int defaultPort = 9100;
const int lineWidth = 42;

Future<void> main(List<String> args) async {
  final port = _intArg(args, '--port') ?? defaultPort;
  final outPath = _stringArg(args, '--out') ?? 'build/last_ticket.txt';

  final server = await ServerSocket.bind(InternetAddress.anyIPv4, port);
  stdout.writeln('Fake printer listening on port $port');
  for (final interface in await NetworkInterface.list(
    type: InternetAddressType.IPv4,
    includeLoopback: false,
  )) {
    for (final address in interface.addresses) {
      stdout.writeln('  use in the app: ${address.address}');
    }
  }
  stdout.writeln('Tickets are saved to $outPath\n');

  await for (final socket in server) {
    stdout.writeln('--- connection from ${socket.remoteAddress.address} ---');
    final buffer = <int>[];
    await for (final chunk in socket) {
      buffer.addAll(chunk);
    }
    socket.destroy();

    final payload = utf8.decode(buffer, allowMalformed: true);
    final file = File(outPath);
    await file.parent.create(recursive: true);
    await file.writeAsString(payload);

    stdout.writeln(renderPreview(payload));
    stdout.writeln('--- ${buffer.length} bytes, saved to ${file.path} ---\n');
  }
}

/// Converts the tagged payload into the layout the printer would produce so the
/// output can be reviewed without paper.
String renderPreview(String payload) {
  final out = StringBuffer();
  out.writeln('+${'-' * lineWidth}+');
  for (final rawLine in payload.split('\n')) {
    var line = rawLine.replaceAll(RegExp(r'</?b>'), '');
    final image = RegExp(r'^\[C\]<img>(.*)</img>$').firstMatch(line);
    if (image != null) {
      out.writeln('|${_center('[logo: ${image.group(1)}]')}|');
      continue;
    }
    line = line.replaceAll(RegExp(r'<img>.*</img>'), '[img]');

    if (line.startsWith('[C]')) {
      out.writeln('|${_center(line.substring(3))}|');
    } else if (line.contains('[R]')) {
      final parts = line.split('[R]');
      final left = parts.first.replaceFirst(RegExp(r'^\[L\]'), '');
      final right = parts.skip(1).join(' ');
      final pad = lineWidth - left.length - right.length;
      out.writeln('|$left${' ' * (pad > 0 ? pad : 1)}$right|');
    } else {
      final left = line.replaceFirst(RegExp(r'^\[L\]'), '');
      out.writeln('|${left.padRight(lineWidth)}|');
    }
  }
  out.write('+${'-' * lineWidth}+');
  return out.toString();
}

String _center(String text) {
  if (text.length >= lineWidth) return text.substring(0, lineWidth);
  final left = (lineWidth - text.length) ~/ 2;
  return '${' ' * left}$text'.padRight(lineWidth);
}

int? _intArg(List<String> args, String name) {
  final index = args.indexOf(name);
  if (index == -1 || index + 1 >= args.length) return null;
  return int.tryParse(args[index + 1]);
}

String? _stringArg(List<String> args, String name) {
  final index = args.indexOf(name);
  if (index == -1 || index + 1 >= args.length) return null;
  return args[index + 1];
}
