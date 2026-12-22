import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/config.dart';
import '../services/supabase_service.dart';
import '../services/language_service.dart';
import 'language_screen.dart';
import 'legal_screen.dart';

class SettingsMenuScreen extends StatelessWidget {
  const SettingsMenuScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<String>(
      valueListenable: LanguageService.instance.currentLanguage,
      builder: (context, currentLang, child) {
        final isEs = currentLang == 'es';
        final titleText = isEs ? 'Configuración' : 'Settings';
        final myMenuText = isEs ? 'Mi Menú' : 'My Menu';
        final printerText = isEs ? 'Configuración de Impresora' : 'Printer Settings';
        final languageText = isEs ? 'Idioma' : 'Language';
        final currentLangValue = isEs
            ? (currentLang == 'es' ? 'Español' : 'Inglés')
            : (currentLang == 'es' ? 'Spanish' : 'English');
        final termsText = isEs ? 'Términos del Servicio' : 'Terms of Service';
        final privacyText = isEs ? 'Política de Privacidad' : 'Privacy Policy';
        final deleteAccountText = isEs ? 'Eliminar mi cuenta' : 'Delete my account';
        final logoutText = isEs ? 'Cerrar Sesión' : 'Logout';

        return Scaffold(
          appBar: AppBar(
            title: Text(titleText, style: const TextStyle(fontWeight: FontWeight.bold, fontFamily: 'Outfit')),
            centerTitle: true,
          ),
          body: ListView(
            padding: const EdgeInsets.all(24),
            children: [
              _buildMenuOption(
                context,
                icon: Icons.restaurant_menu_outlined,
                title: myMenuText,
                onTap: () => Navigator.pushNamed(context, '/menus'),
              ),
              const SizedBox(height: 16),
              _buildMenuOption(
                context,
                icon: Icons.print_outlined,
                title: printerText,
                onTap: () => Navigator.pushNamed(context, '/printer-settings'),
              ),
              const SizedBox(height: 16),
              _buildMenuOption(
                context,
                icon: Icons.language_rounded,
                title: languageText,
                subtitle: currentLangValue,
                onTap: () {
                  Navigator.push(
                    context,
                    MaterialPageRoute(builder: (context) => const LanguageScreen()),
                  );
                },
              ),
              const SizedBox(height: 16),
              _buildMenuOption(
                context,
                icon: Icons.privacy_tip_outlined,
                title: privacyText,
                onTap: () => _openLegal(context, LegalDocument.privacy),
              ),
              const SizedBox(height: 16),
              _buildMenuOption(
                context,
                icon: Icons.description_outlined,
                title: termsText,
                onTap: () => _openLegal(context, LegalDocument.terms),
              ),
              const SizedBox(height: 16),
              _buildMenuOption(
                context,
                icon: Icons.delete_forever_outlined,
                title: deleteAccountText,
                onTap: () => _confirmAccountDeletion(context, isEs),
              ),
              const SizedBox(height: 16),
              _buildMenuOption(
                context,
                icon: Icons.logout_rounded,
                title: logoutText,
                onTap: () async {
                  final confirmed = await _showLogoutDialog(context, isEs);

                  if (confirmed == true) {
                    await SupabaseService().signOut();
                    if (context.mounted) {
                      Navigator.of(context).pushNamedAndRemoveUntil('/login', (route) => false);
                    }
                  }
                },
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildMenuOption(
    BuildContext context, {
    required IconData icon,
    required String title,
    String? subtitle,
    required VoidCallback onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(20),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 22),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: const Color(0xFFF8E8D8)),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withOpacity(0.03),
              blurRadius: 15,
              offset: const Offset(0, 5),
            )
          ],
        ),
        child: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: const Color(0xFFFF9533).withOpacity(0.1),
                borderRadius: BorderRadius.circular(15),
              ),
              child: Icon(icon, color: const Color(0xFFFF9533), size: 24),
            ),
            const SizedBox(width: 20),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: Color(0xFF2D2D2D)),
                  ),
                  if (subtitle != null) ...[
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      style: const TextStyle(fontSize: 13, color: Color(0xFFFF9533), fontWeight: FontWeight.w600),
                    ),
                  ],
                ],
              ),
            ),
            const Icon(Icons.arrow_forward_ios_rounded, color: Color(0xFFD1D1D1), size: 18),
          ],
        ),
      ),
    );
  }

  Future<bool?> _showLogoutDialog(BuildContext context, bool isEs) {
    return showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        backgroundColor: Colors.white,
        title: Text(
          isEs ? 'Cerrar Sesión' : 'Sign Out',
          style: const TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.bold,
            fontFamily: 'Outfit',
            color: Color(0xFF2D2D2D),
          ),
        ),
        content: Text(
          isEs ? '¿Estás seguro de que deseas cerrar sesión?' : 'Are you sure you want to sign out?',
          style: const TextStyle(
            fontSize: 14,
            color: Color(0xFF4A5568),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(
              isEs ? 'Cancelar' : 'Cancel',
              style: TextStyle(
                color: Colors.grey.shade700,
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(
              isEs ? 'Cerrar Sesión' : 'Sign Out',
              style: const TextStyle(
                color: Color(0xFFFF9533),
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _confirmAccountDeletion(BuildContext context, bool isEs) async {
    final action = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        backgroundColor: Colors.white,
        title: Text(
          isEs ? 'Eliminar mi cuenta' : 'Delete my account',
          style: const TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.bold,
            fontFamily: 'Outfit',
            color: Color(0xFF2D2D2D),
          ),
        ),
        content: Text(
          isEs
              ? 'Prepararemos un correo a ${AppConfig.supportEmail} con tu solicitud. Debes enviarlo desde el correo registrado en la cuenta. Confirmamos en 5 días hábiles y eliminamos la cuenta y sus datos en un máximo de 30 días.'
              : 'We will prepare an email to ${AppConfig.supportEmail} with your request. Send it from the email address registered on the account. We confirm within 5 business days and delete the account and its data within 30 days.',
          style: const TextStyle(fontSize: 14, color: Color(0xFF4A5568), height: 1.45),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, 'cancel'),
            child: Text(
              isEs ? 'Cancelar' : 'Cancel',
              style: TextStyle(color: Colors.grey.shade700, fontWeight: FontWeight.bold),
            ),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, 'policy'),
            child: Text(
              isEs ? 'Leer política' : 'Read policy',
              style: TextStyle(color: Colors.grey.shade700, fontWeight: FontWeight.bold),
            ),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, 'email'),
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFFFF9533),
              foregroundColor: Colors.white,
            ),
            child: Text(
              isEs ? 'Preparar correo' : 'Prepare email',
              style: const TextStyle(fontWeight: FontWeight.bold),
            ),
          ),
        ],
      ),
    );

    if (!context.mounted) return;
    if (action == 'policy') {
      _openLegal(context, LegalDocument.accountDeletion);
    } else if (action == 'email') {
      await _sendAccountDeletionEmail(context, isEs);
    }
  }

  Future<void> _sendAccountDeletionEmail(BuildContext context, bool isEs) async {
    final subject = Uri.encodeComponent(isEs ? 'Solicitud de eliminación de cuenta' : 'Account deletion request');
    final body = Uri.encodeComponent(isEs
        ? 'Hola equipo de Menutech:\n\nSolicito la eliminación de mi cuenta de Menutech y de los datos asociados.\n\nCorreo de la cuenta:\nNombre del restaurante:\nEliminar también los datos del restaurante (sí/no):\n\nEntiendo que la eliminación es permanente y que los registros de pedidos y facturación que exige la ley se conservan en modo de solo lectura.\n\nGracias.'
        : 'Hello Menutech team,\n\nI request the deletion of my Menutech account and the data associated with it.\n\nAccount email:\nRestaurant name:\nAlso delete the restaurant data (yes/no):\n\nI understand that deleting the account is permanent and that order and billing records required by law are kept in read-only form.\n\nThank you.');
    final uri = Uri.parse('mailto:${AppConfig.supportEmail}?subject=$subject&body=$body');

    bool opened;
    try {
      opened = await launchUrl(uri);
    } catch (_) {
      opened = false;
    }

    if (!opened && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(isEs
              ? 'No se pudo abrir una app de correo. Escribe a ${AppConfig.supportEmail}.'
              : 'No email app could be opened. Write to ${AppConfig.supportEmail}.'),
        ),
      );
    }
  }

  void _openLegal(BuildContext context, LegalDocument document) {
    Navigator.push(
      context,
      MaterialPageRoute(builder: (_) => LegalScreen(initialDocument: document)),
    );
  }
}
