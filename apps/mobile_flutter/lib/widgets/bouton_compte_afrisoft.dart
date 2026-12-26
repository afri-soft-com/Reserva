import 'package:flutter/material.dart';

import '../services/api_auth.dart';
import '../services/compte_afrisoft_service.dart';
import '../theme.dart';
import 'champ.dart';
import 'toast.dart';

/// Bouton « Continuer avec le Compte AfriSoft ». Invisible tant que le serveur ne l'allume pas.
class BoutonCompteAfrisoft extends StatefulWidget {
  final bool actif;

  /// Reçoit la session, comme pour Google et Apple.
  final Future<void> Function(Map<String, dynamic> data) onSession;

  const BoutonCompteAfrisoft({super.key, required this.onSession, this.actif = true});

  @override
  State<BoutonCompteAfrisoft> createState() => _BoutonCompteAfrisoftState();
}

class _BoutonCompteAfrisoftState extends State<BoutonCompteAfrisoft> {
  ConfigurationAfrisoft? _config;
  bool _chargement = false;

  @override
  void initState() {
    super.initState();
    CompteAfrisoftService.configuration().then((c) {
      if (mounted && c != null) setState(() => _config = c);
    });
  }

  Future<void> _continuer() async {
    setState(() => _chargement = true);
    try {
      var data = await CompteAfrisoftService.connecter(_config!);
      if (data != null && data['liaisonRequise'] == true) {
        if (!mounted) return;
        data = await showDialog<Map<String, dynamic>>(
          context: context,
          barrierDismissible: false,
          builder: (_) => DialogueLiaisonAfrisoft(
            ticket: data!['ticket'] as String,
            telephone: data['telephone'] as String,
          ),
        );
      }
      if (!mounted) return;
      if (data == null) {
        ToastWidget.show(context, 'Connexion AfriSoft annulée');
        return;
      }
      await widget.onSession(data);
    } catch (e) {
      if (mounted) ToastWidget.show(context, messageErreur(e), type: 'erreur');
    } finally {
      if (mounted) setState(() => _chargement = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_config == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: SizedBox(
        width: double.infinity,
        height: 52,
        child: OutlinedButton(
          onPressed: widget.actif && !_chargement ? _continuer : null,
          style: OutlinedButton.styleFrom(
            foregroundColor: AppCouleurs.primaire,
            backgroundColor: AppCouleurs.blanc,
            side: BorderSide(color: AppCouleurs.bordure),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
          child: _chargement
              ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))
              : FittedBox(
                  child: Row(
                    children: [
                      // Fond blanc : le texte du logo est noir, illisible en mode sombre.
                      Container(
                        padding: const EdgeInsets.all(3),
                        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(4)),
                        child: Image.asset('assets/logo_afrisoft.png', height: 24, excludeFromSemantics: true),
                      ),
                      const SizedBox(width: 10),
                      const Text(
                        'Continuer avec le Compte AfriSoft',
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                      ),
                    ],
                  ),
                ),
        ),
      ),
    );
  }
}

String messageErreur(Object e) => e.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');

/// Un compte RESERVA existe déjà avec ce numéro : on ne le lie qu'avec l'accord de la personne et son PIN.
class DialogueLiaisonAfrisoft extends StatefulWidget {
  final String ticket;
  final String telephone;

  const DialogueLiaisonAfrisoft({super.key, required this.ticket, required this.telephone});

  @override
  State<DialogueLiaisonAfrisoft> createState() => _DialogueLiaisonAfrisoftState();
}

class _DialogueLiaisonAfrisoftState extends State<DialogueLiaisonAfrisoft> {
  final _pin = TextEditingController();
  bool _accord = false;
  bool _chargement = false;
  String? _erreur;

  @override
  void dispose() {
    _pin.dispose();
    super.dispose();
  }

  Future<void> _lier() async {
    setState(() {
      _chargement = true;
      _erreur = null;
    });
    try {
      final data = await ApiAuth.lierAfrisoft(widget.ticket, _pin.text);
      if (mounted) Navigator.pop(context, data);
    } catch (e) {
      if (!mounted) return;
      _pin.clear();
      setState(() {
        _chargement = false;
        final message = messageErreur(e);
        _erreur = message == 'Identifiants invalides' ? 'PIN incorrect' : message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final pret = _accord && _pin.text.length == 4 && !_chargement;
    return AlertDialog(
      scrollable: true,
      title: const Text('Relier votre compte RESERVA'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Un compte RESERVA existe déjà avec le ${widget.telephone}. Saisissez votre PIN RESERVA pour le relier.'),
          const SizedBox(height: 16),
          Champ(
            libelle: 'PIN RESERVA',
            placeholder: '••••',
            controller: _pin,
            obscureText: true,
            keyboardType: TextInputType.number,
            maxLength: 4,
            prefixIcon: Icons.lock_outline,
            erreur: _erreur,
            onChanged: (_) => setState(() {}),
          ),
          CheckboxListTile(
            value: _accord,
            onChanged: (v) => setState(() => _accord = v ?? false),
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            title: const Text(
              'J\'accepte de relier mon compte RESERVA à mon Compte AfriSoft.',
              style: TextStyle(fontSize: 14),
            ),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: _chargement ? null : () => Navigator.pop(context), child: const Text('Annuler')),
        FilledButton(onPressed: pret ? _lier : null, child: Text(_chargement ? 'Patientez…' : 'Relier')),
      ],
    );
  }
}
