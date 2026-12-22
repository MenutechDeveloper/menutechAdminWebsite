import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../core/config.dart';
import '../services/language_service.dart';

enum LegalDocument { privacy, terms, accountDeletion }

class LegalScreen extends StatefulWidget {
  const LegalScreen({super.key, this.initialDocument = LegalDocument.privacy});

  final LegalDocument initialDocument;

  @override
  State<LegalScreen> createState() => _LegalScreenState();
}

class _LegalScreenState extends State<LegalScreen>
    with SingleTickerProviderStateMixin {
  static const List<LegalDocument> _documents = LegalDocument.values;

  late final TabController _tabController;
  late final WebViewController _controller;

  int _index = 0;
  String _lang = 'en';
  bool _isLoading = true;
  bool _hasError = false;

  @override
  void initState() {
    super.initState();
    _index = _documents.indexOf(widget.initialDocument);
    _lang = LanguageService.instance.currentLanguage.value;
    LanguageService.instance.currentLanguage.addListener(_onLanguageChanged);
    _tabController = TabController(
      length: _documents.length,
      vsync: this,
      initialIndex: _index,
    )..addListener(_onTabChanged);
    _controller = _buildController();
    _controller.loadRequest(Uri.parse(_urlFor(_documents[_index])));
  }

  @override
  void dispose() {
    LanguageService.instance.currentLanguage.removeListener(_onLanguageChanged);
    _tabController.dispose();
    super.dispose();
  }

  WebViewController _buildController() {
    return WebViewController()
      ..setJavaScriptMode(JavaScriptMode.disabled)
      ..setBackgroundColor(const Color(0xFFFFFCF0))
      ..setNavigationDelegate(
        NavigationDelegate(
          onProgress: (progress) {
            if (progress > 20 && _isLoading && mounted) {
              setState(() => _isLoading = false);
            }
          },
          onPageFinished: (_) {
            if (mounted) setState(() => _isLoading = false);
          },
          onWebResourceError: (error) {
            if (error.isForMainFrame ?? true) {
              if (mounted) {
                setState(() {
                  _isLoading = false;
                  _hasError = true;
                });
              }
            }
          },
          onNavigationRequest: (request) {
            final target = Uri.tryParse(request.url);
            if (target == null) return NavigationDecision.prevent;
            final isSameDocument = target.host.endsWith('menutech.io');
            if (isSameDocument) return NavigationDecision.navigate;
            launchUrl(target, mode: LaunchMode.externalApplication);
            return NavigationDecision.prevent;
          },
        ),
      );
  }

  String _urlFor(LegalDocument document) {
    switch (document) {
      case LegalDocument.privacy:
        return AppConfig.privacyPolicyUrl;
      case LegalDocument.terms:
        return AppConfig.termsOfServiceUrl;
      case LegalDocument.accountDeletion:
        return AppConfig.accountDeletionUrl;
    }
  }

  void _onTabChanged() {
    if (_tabController.index == _index) return;
    _index = _tabController.index;
    _loadDocument();
  }

  void _onLanguageChanged() {
    final next = LanguageService.instance.currentLanguage.value;
    if (next == _lang) return;
    setState(() => _lang = next);
  }

  void _loadDocument() {
    setState(() {
      _isLoading = true;
      _hasError = false;
    });
    _controller.loadRequest(Uri.parse(_urlFor(_documents[_index])));
  }

  Future<void> _openInBrowser() async {
    final uri = Uri.parse(_urlFor(_documents[_index]));
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(_lang == 'es'
            ? 'No se pudo abrir el navegador.'
            : 'Could not open the browser.')),
      );
    }
  }

  Future<void> _contactSupport() async {
    final isEs = _lang == 'es';
    final isDeletion = _documents[_index] == LegalDocument.accountDeletion;

    final String subject;
    final String body;
    if (isDeletion) {
      subject = Uri.encodeComponent(
          isEs ? 'Solicitud de eliminación de cuenta' : 'Account deletion request');
      body = Uri.encodeComponent(isEs
          ? 'Hola equipo de Menutech:\n\nSolicito la eliminación de mi cuenta de Menutech y de los datos asociados.\n\nCorreo de la cuenta:\nNombre del restaurante:\nEliminar también los datos del restaurante (sí/no):\n\nGracias.'
          : 'Hello Menutech team,\n\nI request the deletion of my Menutech account and the data associated with it.\n\nAccount email:\nRestaurant name:\nAlso delete the restaurant data (yes/no):\n\nThank you.');
    } else {
      subject = Uri.encodeComponent(isEs
          ? 'Solicitud de privacidad - App Menutech'
          : 'Privacy request - Menutech app');
      body = Uri.encodeComponent(isEs
          ? 'Hola, escribo desde la app de Menutech.\n\nRestaurante:\nCorreo de la cuenta:\nSolicitud:\n'
          : 'Hello, I am writing from the Menutech app.\n\nRestaurant:\nAccount email:\nRequest:\n');
    }

    bool opened;
    try {
      opened = await launchUrl(
        Uri.parse('mailto:${AppConfig.supportEmail}?subject=$subject&body=$body'),
      );
    } catch (_) {
      opened = false;
    }

    if (!opened && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(isEs
            ? 'No se pudo abrir una app de correo. Escribe a ${AppConfig.supportEmail}.'
            : 'No email app could be opened. Write to ${AppConfig.supportEmail}.')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final isEs = _lang == 'es';
    return Scaffold(
      appBar: AppBar(
        title: Text(
          isEs ? 'Legal y Privacidad' : 'Legal & Privacy',
          style: const TextStyle(
              fontWeight: FontWeight.bold, fontFamily: 'Outfit'),
        ),
        centerTitle: true,
        bottom: TabBar(
          controller: _tabController,
          isScrollable: false,
          labelPadding: const EdgeInsets.symmetric(horizontal: 8),
          labelColor: const Color(0xFFFF9533),
          unselectedLabelColor: Colors.grey,
          indicatorColor: const Color(0xFFFF9533),
          tabs: [
            Tab(text: isEs ? 'Privacidad' : 'Privacy'),
            Tab(text: isEs ? 'Términos' : 'Terms'),
            Tab(text: isEs ? 'Eliminar' : 'Delete'),
          ],
        ),
      ),
      body: _hasError
          ? _buildFallback(isEs)
          : Stack(
              children: [
                WebViewWidget(controller: _controller),
                if (_isLoading)
                  const Center(
                    child: CircularProgressIndicator(color: Color(0xFFFF9533)),
                  ),
              ],
            ),
    );
  }

  Widget _buildFallback(bool isEs) {
    final title = switch (_documents[_index]) {
      LegalDocument.privacy => isEs ? 'Política de Privacidad' : 'Privacy Policy',
      LegalDocument.terms => isEs ? 'Términos del Servicio' : 'Terms of Service',
      LegalDocument.accountDeletion =>
        isEs ? 'Eliminación de cuenta' : 'Account deletion',
    };
    final points = switch (_documents[_index]) {
      LegalDocument.privacy => isEs
          ? const [
              'Recopilamos los datos de tu cuenta (nombre, correo), los pedidos y reservas del restaurante, y la dirección IP de la impresora que configures.',
              'Usamos esos datos solo para operar el servicio: enviarte pedidos, imprimir tickets y darte soporte.',
              'No vendemos datos personales ni los usamos para publicidad.',
              'No accedemos a tu ubicación. La app solo se conecta a tu red local para encontrar la impresora.',
              'Puedes pedir acceso, corrección o eliminación de tus datos escribiendo a nuestro correo de soporte.',
            ]
          : const [
              'We collect your account data (name, email), your restaurant orders and reservations, and the IP address of the printer you configure.',
              'We use that data only to run the service: deliver orders, print tickets and provide support.',
              'We do not sell personal data and we do not use it for advertising.',
              'We do not access your location. The app only connects to your local network to find the printer.',
              'You can request access, correction or deletion of your data by emailing our support address.',
            ],
      LegalDocument.terms => isEs
          ? const [
              'La app es una herramienta para restaurantes: recibir pedidos y reservas, imprimir tickets y gestionar el menú.',
              'Debes mantener la confidencialidad de tu contraseña y avisarnos de cualquier acceso no autorizado.',
              'El restaurante es responsable de sus menús, precios, alérgenos y de la preparación de los alimentos.',
              'Podemos suspender el acceso por uso indebido, fraude o incumplimiento legal.',
            ]
          : const [
              'The app is a tool for restaurants: receive orders and reservations, print tickets and manage the menu.',
              'You must keep your password confidential and tell us about any unauthorized access.',
              'The restaurant is responsible for its menus, prices, allergens and food preparation.',
              'We may suspend access for misuse, fraud or legal non-compliance.',
            ],
      LegalDocument.accountDeletion => isEs
          ? const [
              'Para eliminar tu cuenta y los datos asociados, envía un correo desde el correo registrado del restaurante.',
              'Borraremos el perfil, la configuración de impresoras y los datos de acceso en un plazo máximo de 30 días.',
              'Conservamos los registros de pedidos y facturación que la ley nos obliga a mantener (normalmente hasta 7 años).',
              'También puedes solicitar la eliminación desde Configuración > Eliminar cuenta.',
            ]
          : const [
              'To delete your account and associated data, send an email from the restaurant email address registered on the account.',
              'We delete the profile, printer configuration and sign-in data within 30 days.',
              'We keep order and billing records that the law requires us to keep (usually up to 7 years).',
              'You can also start the request from Settings > Delete account.',
            ],
    };

    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 8),
          Text(
            isEs
                ? 'No pudimos cargar la versión completa. Este es un resumen. Necesitas conexión a internet para ver el documento completo.'
                : 'We could not load the full version. This is a summary. An internet connection is needed to read the full document.',
            style: TextStyle(color: Colors.grey.shade700, height: 1.4),
          ),
          const SizedBox(height: 20),
          ...points.map(
            (point) => Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(Icons.check_circle_outline_rounded,
                      size: 18, color: Color(0xFFFF9533)),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(point, style: const TextStyle(height: 1.45)),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 8),
          SelectableText(
            _urlFor(_documents[_index]),
            style: TextStyle(
              color: Colors.grey.shade600,
              fontSize: 12,
              decoration: TextDecoration.underline,
            ),
          ),
          const SizedBox(height: 24),
          SizedBox(
            width: double.infinity,
            child: ElevatedButton.icon(
              onPressed: _loadDocument,
              icon: const Icon(Icons.refresh_rounded),
              label: Text(isEs ? 'REINTENTAR' : 'RETRY'),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFFFF9533),
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(vertical: 16),
                shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12)),
              ),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              onPressed: _openInBrowser,
              icon: const Icon(Icons.open_in_new_rounded),
              label: Text(isEs ? 'ABRIR EN EL NAVEGADOR' : 'OPEN IN BROWSER'),
              style: OutlinedButton.styleFrom(
                foregroundColor: const Color(0xFFFF9533),
                side: const BorderSide(color: Color(0xFFFF9533)),
                padding: const EdgeInsets.symmetric(vertical: 16),
                shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12)),
              ),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: TextButton.icon(
              onPressed: _contactSupport,
              icon: const Icon(Icons.mail_outline_rounded),
              label: Text(AppConfig.supportEmail),
              style: TextButton.styleFrom(
                foregroundColor: Colors.blueGrey.shade700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
