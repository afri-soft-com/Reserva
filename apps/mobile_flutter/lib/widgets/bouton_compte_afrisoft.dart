import 'package:flutter/material.dart';

import '../services/api_auth.dart';
import '../services/compte_afrisoft_service.dart';
import '../theme.dart';
import 'champ.dart';
import 'toast.dart';

/// Téléphone, Google ou Apple : tous ouvrent le même Compte AfriSoft.
/// Rend la session, ou null si la personne a annulé.
Future<Map<String, dynamic>?> continuerAvecAfrisoft(
  BuildContext context,
  ConfigurationAfrisoft config, {
  String? moyen,
  String? telephone,
}) async {
  final data = await CompteAfrisoftService.connecter(config, moyen: moyen, telephone: telephone);
  if (data == null || data['liaisonRequise'] != true || !context.mounted) return data;
  return showDialog<Map<String, dynamic>>(
    context: context,
    barrierDismissible: false,
    builder: (_) => DialogueLiaisonAfrisoft(
      ticket: data['ticket'] as String,
      telephone: data['telephone'] as String,
      pinDemande: data['pinDemande'] != false,
    ),
  );
}

/// Bouton « Continuer avec le Compte AfriSoft ». Invisible tant que le serveur ne l'allume pas.
class BoutonCompteAfrisoft extends StatefulWidget {
  final ConfigurationAfrisoft? config;
  final bool actif;

  /// Après un échec ou une annulation : le service est peut-être en panne, on relit les réglages.
  final VoidCallback? onEchec;

  /// Reçoit la session, comme pour Google et Apple.
  final Future<void> Function(Map<String, dynamic> data) onSession;

  const BoutonCompteAfrisoft({super.key, required this.config, required this.onSession, this.actif = true, this.onEchec});

  @override
  State<BoutonCompteAfrisoft> createState() => _BoutonCompteAfrisoftState();
}

class _BoutonCompteAfrisoftState extends State<BoutonCompteAfrisoft> {
  bool _chargement = false;

  Future<void> _continuer() async {
    setState(() => _chargement = true);
    try {
      final data = await continuerAvecAfrisoft(context, widget.config!);
      if (!mounted) return;
      if (data == null) {
        ToastWidget.show(context, 'Connexion AfriSoft annulée');
        widget.onEchec?.call();
        return;
      }
      await widget.onSession(data);
    } catch (e) {
      if (mounted) ToastWidget.show(context, messageErreur(e), type: 'erreur');
      widget.onEchec?.call();
    } finally {
      if (mounted) setState(() => _chargement = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.config == null) return const SizedBox.shrink();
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

/// Un compte RESERVA existe déjà : on ne le lie qu'avec l'accord de la personne, et son PIN si seul le numéro correspond.
class DialogueLiaisonAfrisoft extends StatefulWidget {
  final String ticket;
  final String telephone;

  /// Faux si le même compte Google ou Apple prouve déjà que le compte est à cette personne.
  final bool pinDemande;

  const DialogueLiaisonAfrisoft({super.key, required this.ticket, required this.telephone, this.pinDemande = true});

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
      final data = await ApiAuth.lierAfrisoft(widget.ticket, widget.pinDemande ? _pin.text : null);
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
    final pret = _accord && (!widget.pinDemande || _pin.text.length == 4) && !_chargement;
    return AlertDialog(
      scrollable: true,
      title: const Text('Relier votre compte RESERVA'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(widget.pinDemande
              ? 'Un compte RESERVA existe déjà avec le ${widget.telephone}. Saisissez votre PIN RESERVA pour le relier.'
              : 'Vous avez déjà un compte RESERVA ouvert avec Google ou Apple. Voulez-vous le relier ?'),
          const SizedBox(height: 16),
          if (!widget.pinDemande && _erreur != null)
            Text(_erreur!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          if (widget.pinDemande) Champ(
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
