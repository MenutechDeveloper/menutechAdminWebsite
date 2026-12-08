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
  late final TabController _tabController;

  static const List<LegalDocument> _documents = LegalDocument.values;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(
      length: _documents.length,
      vsync: this,
      initialIndex: _documents.indexOf(widget.initialDocument),
    );
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<String>(
      valueListenable: LanguageService.instance.currentLanguage,
      builder: (context, lang, child) {
        final isEs = lang == 'es';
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
              isScrollable: true,
              labelColor: const Color(0xFFFF9533),
              unselectedLabelColor: Colors.grey,
              indicatorColor: const Color(0xFFFF9533),
              tabs: [
                Tab(text: isEs ? 'Privacidad' : 'Privacy'),
                Tab(text: isEs ? 'Términos' : 'Terms'),
                Tab(text: isEs ? 'Eliminar cuenta' : 'Delete account'),
              ],
            ),
          ),
          body: TabBarView(
            controller: _tabController,
            children: _documents
                .map((doc) => _LegalDocumentView(document: doc, isSpanish: isEs))
                .toList(),
          ),
        );
      },
    );
  }
}

class _LegalDocumentView extends StatefulWidget {
  const _LegalDocumentView({required this.document, required this.isSpanish});

  final LegalDocument document;
  final bool isSpanish;

  @override
  State<_LegalDocumentView> createState() => _LegalDocumentViewState();
}

class _LegalDocumentViewState extends State<_LegalDocumentView> {
  late final WebViewController _controller;
  bool _isLoading = true;
  bool _hasError = false;

  String get _url {
    switch (widget.document) {
      case LegalDocument.privacy:
        return AppConfig.privacyPolicyUrl;
      case LegalDocument.terms:
        return AppConfig.termsOfServiceUrl;
      case LegalDocument.accountDeletion:
        return AppConfig.accountDeletionUrl;
    }
  }

  String get _assetPath {
    switch (widget.document) {
      case LegalDocument.privacy:
        return 'assets/legal/privacy.html';
      case LegalDocument.terms:
        return 'assets/legal/terms.html';
      case LegalDocument.accountDeletion:
        return 'assets/legal/account-deletion.html';
    }
  }

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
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
            // Bundled pages and their internal links stay inside the WebView.
            if (target.scheme == 'file' ||
                target.scheme == 'about' ||
                target.scheme == 'data') {
              return NavigationDecision.navigate;
            }
            if (target.host.endsWith('menutech.io')) {
              return NavigationDecision.navigate;
            }
            launchUrl(target, mode: LaunchMode.externalApplication);
            return NavigationDecision.prevent;
          },
        ),
      )
      ..loadFlutterAsset(_assetPath);
  }

  void _reload() {
    setState(() {
      _hasError = false;
      _isLoading = true;
    });
    _controller.loadFlutterAsset(_assetPath);
  }

  Future<void> _openInBrowser() async {
    final uri = Uri.parse(_url);
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(widget.isSpanish
            ? 'No se pudo abrir el navegador.'
            : 'Could not open the browser.')),
      );
    }
  }

  Future<void> _contactSupport() async {
    final isEs = widget.isSpanish;
    final subject = Uri.encodeComponent(isEs
        ? 'Solicitud de privacidad - App Menutech'
        : 'Privacy request - Menutech app');
    final body = Uri.encodeComponent(isEs
        ? 'Hola, escribo desde la app de Menutech.\n\nRestaurante:\nCorreo de la cuenta:\nSolicitud:\n'
        : 'Hello, I am writing from the Menutech app.\n\nRestaurant:\nAccount email:\nRequest:\n');
    await launchUrl(
      Uri.parse('mailto:${AppConfig.supportEmail}?subject=$subject&body=$body'),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_hasError) {
      return _buildFallback();
    }

    return Stack(
      children: [
        WebViewWidget(controller: _controller),
        if (_isLoading)
          const Center(
            child: CircularProgressIndicator(color: Color(0xFFFF9533)),
          ),
      ],
    );
  }

  Widget _buildFallback() {
    final isEs = widget.isSpanish;
    final title = switch (widget.document) {
      LegalDocument.privacy => isEs ? 'Política de Privacidad' : 'Privacy Policy',
      LegalDocument.terms => isEs ? 'Términos del Servicio' : 'Terms of Service',
      LegalDocument.accountDeletion =>
        isEs ? 'Eliminación de cuenta' : 'Account deletion',
    };
    final points = switch (widget.document) {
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
                ? 'No pudimos cargar la versión completa. Este es un resumen. Puedes abrir el documento completo en el navegador.'
                : 'We could not load the full version. This is a summary. You can open the full document in the browser.',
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
            _url,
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
              onPressed: _reload,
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
