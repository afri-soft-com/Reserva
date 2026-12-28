import 'api_client.dart';

class ApiAuth {
  static Future<Map<String, dynamic>> inscrire(
    String telephone,
    String nom, {
    String? codeParrainage,
    String role = 'CLIENT',
    String? smsAppHash,
  }) async {
    return (await ApiClient.post('/auth/inscription', body: {
      'telephone': telephone,
      'nom': nom,
      'langue': 'fr',
      'role': role,
      if (codeParrainage != null && codeParrainage.trim().isNotEmpty) 'codeParrainage': codeParrainage.trim(),
      if (smsAppHash != null && smsAppHash.isNotEmpty) 'smsAppHash': smsAppHash,
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> renvoyerOtp(String telephone, {String? smsAppHash}) async {
    return (await ApiClient.post('/auth/otp/renvoyer', body: {
      'telephone': telephone,
      if (smsAppHash != null && smsAppHash.isNotEmpty) 'smsAppHash': smsAppHash,
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> verifierOtp(String telephone, String code) async {
    return (await ApiClient.post('/auth/otp/verifier', body: {'telephone': telephone, 'code': code})) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> definirPin(String telephone, String pin) async {
    return (await ApiClient.post('/auth/pin/definir', body: {'telephone': telephone, 'pin': pin})) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> connecter(String telephone, String pin) async {
    return (await ApiClient.post('/auth/connexion', body: {'telephone': telephone, 'pin': pin})) as Map<String, dynamic>;
  }

  /// Inscription / connexion Google. Retourne token + pinRequis.
  static Future<Map<String, dynamic>> connexionGoogle(String idToken, {String role = 'CLIENT'}) async {
    return (await ApiClient.post('/auth/google', body: {
      'idToken': idToken,
      'role': role,
    })) as Map<String, dynamic>;
  }

  /// Inscription / connexion Sign in with Apple (iOS — guideline 4.8).
  static Future<Map<String, dynamic>> connexionApple(
    String identityToken, {
    String? nom,
    String role = 'CLIENT',
  }) async {
    return (await ApiClient.post('/auth/apple', body: {
      'identityToken': identityToken,
      'role': role,
      if (nom != null && nom.trim().isNotEmpty) 'nom': nom.trim(),
    })) as Map<String, dynamic>;
  }

  /// Compte AfriSoft : `{actif: false}` tant que le serveur ne l'allume pas.
  static Future<Map<String, dynamic>> configurationAfrisoft(String application) async {
    return (await ApiClient.request('GET', '/auth/afrisoft/config/$application', tentatives: 1)) as Map<String, dynamic>;
  }

  /// Une seule tentative : le code ne sert qu'une fois, le renvoyer annulerait la connexion.
  static Future<Map<String, dynamic>> connexionAfrisoft(String code, String verificateur, String application) async {
    return (await ApiClient.request('POST', '/auth/afrisoft', tentatives: 1, body: {
      'code': code,
      'codeVerifier': verificateur,
      'application': application,
    })) as Map<String, dynamic>;
  }

  /// Relie un compte RESERVA existant : accord, et PIN si le serveur le demande.
  static Future<Map<String, dynamic>> lierAfrisoft(String ticket, String? pin) async {
    return (await ApiClient.request('POST', '/auth/afrisoft/lier', tentatives: 1, body: {
      'ticket': ticket,
      if (pin != null) 'pin': pin,
      'accord': true,
    })) as Map<String, dynamic>;
  }

  /// Suppression définitive du compte (App Store 5.1.1).
  static Future<Map<String, dynamic>> supprimerCompte() async {
    return (await ApiClient.post('/auth/compte/supprimer', body: {
      'confirmation': 'SUPPRIMER',
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> verifier2FA(String telephone, String code) async {
    return (await ApiClient.post('/auth/2fa/verifier', body: {'telephone': telephone, 'code': code})) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> definir2FA(bool actif) async {
    return (await ApiClient.post('/auth/2fa/definir', body: {'actif': actif})) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> obtenirProfil() async {
    return (await ApiClient.get('/auth/profil')) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> demanderReinitialisationPin(String telephone, {String? smsAppHash}) async {
    return (await ApiClient.post('/auth/pin/reinitialiser/demander', body: {
      'telephone': telephone,
      if (smsAppHash != null && smsAppHash.isNotEmpty) 'smsAppHash': smsAppHash,
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> reinitialiserPin(String telephone, String code, String nouveauPin) async {
    return (await ApiClient.post('/auth/pin/reinitialiser/confirmer', body: {
      'telephone': telephone,
      'code': code,
      'nouveauPin': nouveauPin,
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> modifierProfil({String? nom, String? email, String? langue}) async {
    final body = <String, dynamic>{};
    if (nom != null) body['nom'] = nom;
    if (email != null) body['email'] = email;
    if (langue != null) body['langue'] = langue;
    return (await ApiClient.patch('/auth/profil', body: body)) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> demanderChangementTelephone(
    String nouveauTelephone, {
    String? smsAppHash,
  }) async {
    return (await ApiClient.post('/auth/telephone/demander', body: {
      'nouveauTelephone': nouveauTelephone,
      if (smsAppHash != null && smsAppHash.isNotEmpty) 'smsAppHash': smsAppHash,
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> confirmerChangementTelephone(
    String nouveauTelephone,
    String code,
  ) async {
    return (await ApiClient.post('/auth/telephone/confirmer', body: {
      'nouveauTelephone': nouveauTelephone,
      'code': code,
    })) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> monCodeParrainage() async {
    return (await ApiClient.get('/auth/moi/code-parrainage')) as Map<String, dynamic>;
  }

  static Future<List<dynamic>> mesParrainages() async {
    final data = await ApiClient.get('/auth/moi/parrainages');
    if (data is Map && data.containsKey('parrainages')) return data['parrainages'] as List<dynamic>? ?? [];
    if (data is List) return data;
    return [];
  }
}
