import 'dart:async';
import 'dart:convert';
import 'dart:io';
import '../models/order_model.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_thermal_printer_pos/flutter_thermal_printer_pos.dart';
import 'package:network_info_plus/network_info_plus.dart';
import 'supabase_service.dart';
import 'printer_discovery.dart';
import 'ticket_payload_builder.dart';

class PrintService {
  static final PrintService _instance = PrintService._internal();
  factory PrintService() => _instance;
  PrintService._internal();

  final SupabaseService _supabase = SupabaseService();

  Future<List<String>> getSavedPrinterIps() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getStringList('printer_ips') ?? [];
  }

  Future<Map<String, String>> getPrinterNames() async {
    final prefs = await SharedPreferences.getInstance();
    final jsonStr = prefs.getString('printer_names');
    if (jsonStr == null) return {};
    try {
      final Map<String, dynamic> decoded = jsonDecode(jsonStr);
      return decoded.map((key, value) => MapEntry(key, value.toString()));
    } catch (e) {
      return {};
    }
  }

  Future<void> savePrinterName(String ip, String name) async {
    final prefs = await SharedPreferences.getInstance();
    final names = await getPrinterNames();
    names[ip] = name;
    await prefs.setString('printer_names', jsonEncode(names));
  }

  Future<void> removePrinterName(String ip) async {
    final prefs = await SharedPreferences.getInstance();
    final names = await getPrinterNames();
    if (names.containsKey(ip)) {
      names.remove(ip);
      await prefs.setString('printer_names', jsonEncode(names));
    }
  }

  Future<void> savePrinterIp(String ip) async {
    final prefs = await SharedPreferences.getInstance();
    final ips = prefs.getStringList('printer_ips') ?? [];
    if (!ips.contains(ip)) {
      ips.add(ip);
      await prefs.setStringList('printer_ips', ips);
    }

    // Also save to Supabase
    final user = _supabase.currentUser;
    if (user != null) {
      try {
        await _supabase.client.from('menutech_tickets').upsert({
          'user_id': user.id,
          'printer_ip': ip,
          'updated_at': DateTime.now().toUtc().toIso8601String(),
        }, onConflict: 'user_id');
      } catch (e) {
        // Error saving IP to Supabase
      }
    }
  }

  Future<String?> getRemotePrinterIp() async {
    final user = _supabase.currentUser;
    if (user == null) return null;

    try {
      final response = await _supabase.client
          .from('menutech_tickets')
          .select('printer_ip')
          .eq('user_id', user.id)
          .maybeSingle();
      return response?['printer_ip'] as String?;
    } catch (e) {
      return null;
    }
  }

  Future<bool> testConnection(String ip) async {
    try {
      final socket = await Socket.connect(ip, 9100, timeout: const Duration(seconds: 2));
      socket.destroy();
      return true;
    } catch (e) {
      return false;
    }
  }

  Future<List<String>> discoverPrinters() async {
    final localIp = await _localIpAddress();
    final subnet = PrinterDiscovery.subnetOf(localIp);
    if (subnet == null) {
      print("No valid local IP/subnet detected.");
      return [];
    }
    return PrinterDiscovery.scanSubnet(subnet: subnet);
  }

  Future<String?> _localIpAddress() async {
    try {
      final ip = await NetworkInfo().getWifiIP();
      if (ip != null && ip.isNotEmpty) return ip;
    } catch (e) {
      print("Failed to get wifi IP: $e");
    }

    // getWifiIP can return nothing on newer Android versions, so fall back to
    // the interfaces the device already has.
    try {
      final interfaces = await NetworkInterface.list(
        includeLoopback: false,
        type: InternetAddressType.IPv4,
      );
      final addresses = [
        for (final interface in interfaces)
          for (final addr in interface.addresses)
            if (!addr.isLoopback) addr.address
      ];
      for (final address in addresses) {
        if (address.startsWith('192.168.')) return address;
      }
      if (addresses.isNotEmpty) return addresses.first;
    } catch (e) {
      print("Failed to get network interfaces: $e");
    }
    return null;
  }

  Future<void> removePrinterIp(String ip) async {
    final prefs = await SharedPreferences.getInstance();
    final ips = prefs.getStringList('printer_ips') ?? [];
    ips.remove(ip);
    await prefs.setStringList('printer_ips', ips);
    await removePrinterName(ip);

    // Also update Supabase remote IP so it doesn't resurrect deleted IP
    final user = _supabase.currentUser;
    if (user != null) {
      try {
        final String? newRemoteIp = ips.isNotEmpty ? ips.first : null;
        await _supabase.client.from('menutech_tickets').upsert({
          'user_id': user.id,
          'printer_ip': newRemoteIp,
          'updated_at': DateTime.now().toUtc().toIso8601String(),
        }, onConflict: 'user_id');
      } catch (e) {
        print("Error updating Supabase after printer deletion: $e");
      }
    }
  }

  Future<Map<String, dynamic>?> getTicketConfig(String userId) async {
    try {
      final response = await _supabase.client
          .from('menutech_tickets')
          .select()
          .eq('user_id', userId)
          .maybeSingle();
      return response;
    } catch (e) {
      return null;
    }
  }

  Future<bool> printTicket(OrderModel order, String ip) async {
    try {
      final config = await getTicketConfig(order.userId);
      final payload = TicketPayloadBuilder.build(order, config);

      print("Attempting printTcp with logo to IP: $ip, payload length: ${payload.length}");
      await FlutterThermalPrinterPos.printTcp(
        ip: ip,
        port: 9100,
        payload: payload,
        autoCut: true,
        openCashbox: false,
        mmFeedPaper: 20,
      );

      print("printTcp call completed successfully for IP: $ip");
      return true;
    } catch (e, stack) {
      print("Error printing ticket with logo to $ip: $e");
      print(stack);

      // FALLBACK: If printing failed (likely due to an issue loading/decoding the logo image),
      // we attempt printing a text-only ticket without the logo so the business can still function!
      try {
        print("Attempting fallback text-only print without logo to IP: $ip...");
        final config = await getTicketConfig(order.userId);
        final payloadWithoutLogo =
            TicketPayloadBuilder.build(order, config, includeLogo: false);

        await FlutterThermalPrinterPos.printTcp(
          ip: ip,
          port: 9100,
          payload: payloadWithoutLogo,
          autoCut: true,
          openCashbox: false,
          mmFeedPaper: 20,
        );
        print("Fallback text-only print completed successfully for IP: $ip");
        return true;
      } catch (fallbackError, fallbackStack) {
        print("Fallback print without logo also failed to $ip: $fallbackError");
        print(fallbackStack);
        return false;
      }
    }
  }

  /// Prints a self contained test ticket. Used by the printer settings screen
  /// so a restaurant can confirm a new printer works before service.
  Future<bool> printTestTicket(String ip) async {
    try {
      final user = _supabase.currentUser;
      final config = user != null ? await getTicketConfig(user.id) : null;
      final payload = TicketPayloadBuilder.buildTestTicket(
        configData: config,
        printerIp: ip,
      );
      await FlutterThermalPrinterPos.printTcp(
        ip: ip,
        port: 9100,
        payload: payload,
        autoCut: true,
        openCashbox: false,
        mmFeedPaper: 20,
      );
      return true;
    } catch (_) {
      try {
        final payload =
            TicketPayloadBuilder.buildTestTicket(printerIp: ip);
        await FlutterThermalPrinterPos.printTcp(
          ip: ip,
          port: 9100,
          payload: payload,
          autoCut: true,
          openCashbox: false,
          mmFeedPaper: 20,
        );
        return true;
      } catch (_) {
        return false;
      }
    }
  }
}
