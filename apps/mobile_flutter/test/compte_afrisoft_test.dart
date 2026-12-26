import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:reserva/app_flavor.dart';
import 'package:reserva/models/models.dart';
import 'package:reserva/providers/auth_provider.dart';
import 'package:reserva/providers/langue_provider.dart';
import 'package:reserva/router.dart';
import 'package:reserva/services/compte_afrisoft_service.dart';
import 'package:reserva/widgets/bouton_compte_afrisoft.dart';

class _AuthConnecte extends AuthProvider {
  @override
  bool get estConnecte => true;
  @override
  bool get chargementInitial => false;
  @override
  Utilisateur? get utilisateur => null;
}

void main() {
  const reglages = {
    'actif': true,
    'adresse': 'https://compte.example/oidc/auth',
    'clientId': 'app1',
    'retour': 'https://api.example/api/auth/afrisoft/retour/client',
    'scope': 'openid profile phone offline_access',
  };

  setUp(() => AppFlavorConfig.initialiser(AppFlavor.client));

  test('éteint par défaut', () {
    expect(ConfigurationAfrisoft.lire({'actif': false}), isNull);
    expect(ConfigurationAfrisoft.lire({}), isNull);
    expect(ConfigurationAfrisoft.lire({...reglages, 'adresse': ''}), isNull);
    expect(ConfigurationAfrisoft.lire(reglages), isNotNull);
  });

  test('adresse de connexion : PKCE conforme à la RFC 7636', () {
    final c = ConfigurationAfrisoft.lire(reglages)!;
    final u = CompteAfrisoftService.adresseConnexion(c,
        verificateur: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', etat: 'e1');
    expect(u.origin + u.path, 'https://compte.example/oidc/auth');
    expect(u.queryParameters['code_challenge'], 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(u.queryParameters['redirect_uri'], reglages['retour']);
    expect(u.queryParameters.containsKey('prompt'), isFalse);
    expect(
      CompteAfrisoftService.adresseConnexion(c, verificateur: 'v', etat: 'e', redemander: true)
          .queryParameters['prompt'],
      'login',
    );
    final v = CompteAfrisoftService.aleatoire();
    expect(v, matches(RegExp(r'^[A-Za-z0-9_-]{43}$')));
    expect(CompteAfrisoftService.aleatoire(), isNot(v));
  });

  test('retour : autre demande refusée, annulation reconnue', () {
    const l = 'com.reserva.client://afrisoft';
    expect(CompteAfrisoftService.lireRetour('$l?code=abc&state=e1', 'e1'), 'abc');
    expect(() => CompteAfrisoftService.lireRetour('$l?code=abc&state=autre', 'e1'), throwsException);
    expect(() => CompteAfrisoftService.lireRetour('$l?code=abc', 'e1'), throwsException);
    expect(CompteAfrisoftService.lireRetour('$l?error=access_denied&state=e1', 'e1'), isNull);
    expect(() => CompteAfrisoftService.lireRetour('$l?error=server_error&state=e1', 'e1'), throwsException);
  });

  test('chaque application a son lien de retour', () {
    expect(AppFlavorConfig.identifiantApplication, 'com.reserva.client');
    AppFlavorConfig.initialiser(AppFlavor.prestataire);
    expect(AppFlavorConfig.identifiantApplication, 'com.reserva.pro');
    expect(AppFlavorConfig.applicationAfrisoft, 'pro');
  });

  testWidgets('bouton caché quand le serveur ne répond pas', (tester) async {
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: BoutonCompteAfrisoft(onSession: (_) async {}))));
    await tester.pump(const Duration(seconds: 1));
    expect(find.byType(OutlinedButton), findsNothing);
  });

  testWidgets('liaison : accord et PIN, toujours les deux', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: Scaffold(body: DialogueLiaisonAfrisoft(ticket: 't', telephone: '+243970000000')),
    ));
    FilledButton bouton() => tester.widget(find.widgetWithText(FilledButton, 'Relier'));
    expect(bouton().onPressed, isNull);
    await tester.enterText(find.byType(TextFormField), '1234');
    await tester.pump();
    expect(bouton().onPressed, isNull);
    await tester.tap(find.byType(CheckboxListTile));
    await tester.pump();
    expect(bouton().onPressed, isNotNull);
    await tester.enterText(find.byType(TextFormField), '123');
    await tester.pump();
    expect(bouton().onPressed, isNull);
  });

  testWidgets('une personne connectée sans PIN arrive bien sur la création du PIN', (tester) async {
    final auth = _AuthConnecte();
    final routeur = createRouter(auth);
    await tester.pumpWidget(MultiProvider(
      providers: [
        ChangeNotifierProvider<AuthProvider>.value(value: auth),
        ChangeNotifierProvider(create: (_) => LangueProvider()),
      ],
      child: MaterialApp.router(routerConfig: routeur),
    ));
    routeur.go('/inscription', extra: {'etape': 'PIN', 'telephone': '+243970000000'});
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(GoRouter.of(tester.element(find.byType(Scaffold).first)).state.uri.path, '/inscription');
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 5));
  });
}
