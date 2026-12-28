import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';

import '../app_flavor.dart';
import 'api_auth.dart';
import 'api_client.dart';

/// Réglages donnés par le serveur : c'est lui qui allume ou éteint le bouton.
class ConfigurationAfrisoft {
  final Uri adresse;
  final String clientId;
  final String retour;
  final String scope;

  /// Moyens ouverts sur le Compte AfriSoft : telephone, google, apple.
  final List<String> moyens;

  const ConfigurationAfrisoft({
    required this.adresse,
    required this.clientId,
    required this.retour,
    required this.scope,
    this.moyens = const [],
  });

  bool propose(String moyen) => moyens.contains(moyen);

  static ConfigurationAfrisoft? lire(Map<String, dynamic> d) {
    final adresse = Uri.tryParse(d['adresse']?.toString() ?? '');
    if (d['actif'] != true || adresse == null || !adresse.hasAuthority) return null;
    return ConfigurationAfrisoft(
      adresse: adresse,
      clientId: d['clientId'] as String,
      retour: d['retour'] as String,
      scope: d['scope'] as String,
      moyens: [for (final m in (d['moyens'] as List?) ?? const []) m.toString()],
    );
  }
}

/// Connexion par le Compte AfriSoft (OpenID Connect, code + PKCE) dans le navigateur du téléphone.
class CompteAfrisoftService {
  /// Nom donné par le serveur à un nouveau compte : le Compte AfriSoft ne transmet pas de nom.
  static const nomProvisoire = 'Utilisateur AfriSoft';

  static const _cleDeconnexion = 'afrisoft_redemander';

  /// Null si le Compte AfriSoft est éteint ou injoignable : le bouton reste alors caché.
  static Future<ConfigurationAfrisoft?> configuration() => lireConfiguration();

  @visibleForTesting
  static Future<ConfigurationAfrisoft?> Function() lireConfiguration = _duServeur;

  static Future<ConfigurationAfrisoft?> _duServeur() async {
    try {
      return ConfigurationAfrisoft.lire(await ApiAuth.configurationAfrisoft(AppFlavorConfig.applicationAfrisoft));
    } catch (_) {
      return null;
    }
  }

  /// Après une déconnexion volontaire, la page redemande le numéro : le téléphone est peut-être partagé.
  static Future<void> noterDeconnexion() => ApiClient.saveJson(_cleDeconnexion, {'oui': true});

  static String aleatoire([int octets = 32]) {
    final r = Random.secure();
    return base64UrlEncode(List<int>.generate(octets, (_) => r.nextInt(256))).replaceAll('=', '');
  }

  static Uri adresseConnexion(
    ConfigurationAfrisoft c, {
    required String verificateur,
    required String etat,
    bool redemander = false,
    String? moyen,
    String? telephone,
  }) =>
      c.adresse.replace(queryParameters: {
        'client_id': c.clientId,
        'redirect_uri': c.retour,
        'response_type': 'code',
        'scope': c.scope,
        'state': etat,
        'code_challenge_method': 'S256',
        'code_challenge': base64UrlEncode(sha256.convert(ascii.encode(verificateur)).bytes).replaceAll('=', ''),
        if (redemander) 'prompt': 'login',
        // Mène droit à Google ou Apple, sans passer par la page des choix.
        if (moyen != null) 'direct_sign_in': 'social:$moyen',
        // Numéro déjà tapé dans l'application : la page le reprend.
        if (telephone != null) 'login_hint': telephone.replaceAll(RegExp(r'\D'), ''),
      });

  /// Code du retour, ou null si la personne a annulé.
  static String? lireRetour(String lien, String etat) {
    final q = Uri.parse(lien).queryParameters;
    // Un retour qui ne vient pas de cette demande est refusé.
    if (q['state'] != etat) throw Exception('Connexion refusée. Recommencez.');
    if (q['error'] == 'access_denied') return null;
    final code = q['code'];
    if (code == null || code.isEmpty) throw Exception('Le Compte AfriSoft ne répond pas. Connectez-vous avec votre PIN.');
    return code;
  }

  /// Session, ou `liaisonRequise` avec un ticket. Null si la personne a annulé.
  static Future<Map<String, dynamic>?> connecter(ConfigurationAfrisoft c, {String? moyen, String? telephone}) async {
    final verificateur = aleatoire();
    final etat = aleatoire(16);
    final redemander = await ApiClient.readJson(_cleDeconnexion) != null;
    final String lien;
    try {
      lien = await FlutterWebAuth2.authenticate(
        url: adresseConnexion(
          c,
          verificateur: verificateur,
          etat: etat,
          redemander: redemander,
          moyen: moyen,
          telephone: telephone,
        ).toString(),
        callbackUrlScheme: AppFlavorConfig.identifiantApplication,
      );
    } on PlatformException catch (e) {
      if (e.code == 'CANCELED') return null;
      throw Exception('Impossible d\'ouvrir la page de connexion. Connectez-vous avec votre PIN.');
    }
    final code = lireRetour(lien, etat);
    if (code == null) return null;
    final data = await ApiAuth.connexionAfrisoft(code, verificateur, AppFlavorConfig.applicationAfrisoft);
    await ApiClient.deleteFromStorage(_cleDeconnexion);
    return data;
  }
}
