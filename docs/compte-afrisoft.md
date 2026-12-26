# Compte AfriSoft

Connexion commune aux applications AfriSoft (OpenID Connect). **Désactivée** tant que ces quatre variables du core ne sont pas remplies : `COMPTE_AFRISOFT_URL`, `COMPTE_AFRISOFT_CLIENT_ID`, `COMPTE_AFRISOFT_CLIENT_SECRET`, `COMPTE_AFRISOFT_RETOUR_URL` (ex. `https://reserva-api.afri-soft.com/api/auth/afrisoft/retour`).

Adresses de retour à déclarer sur le Compte AfriSoft : `…/retour/client` et `…/retour/pro`.

## Parcours

1. `GET /auth/afrisoft/config/:application` (`client` ou `pro`) : l'application crée un secret PKCE et un `state`, puis ouvre `adresse` dans le navigateur.
2. Le navigateur revient sur `/auth/afrisoft/retour/:application`, qui rouvre l'application : `com.reserva.client://afrisoft?code=…&state=…`. L'application vérifie `state`.
3. `POST /auth/afrisoft` `{ code, codeVerifier, application }` : session, ou `liaisonRequise` avec un `ticket`.
4. `POST /auth/afrisoft/lier` `{ ticket, pin, accord: true }` : lie le compte RESERVA existant.

## Règles

- Un compte existant n'est lié qu'avec l'accord de la personne **et** son PIN RESERVA. Sans PIN : assistance.
- Refusés : administrateurs, comptes bloqués, comptes avec double vérification.
- Accès contrôlé toutes les 15 minutes. Retiré : la session se ferme dans tous les services (passerelle), au plus tard une minute après.
- Service central en panne : session gardée 24 heures au plus.

## Application mobile

- Bouton « Continuer avec le Compte AfriSoft » (`lib/widgets/bouton_compte_afrisoft.dart`) sur l'accueil et sur la connexion. Il lit `config/:application` : **caché tant que le serveur est éteint**, ou s'il ne répond pas. L'allumer ou l'éteindre ne demande pas de nouvelle version.
- La page s'ouvre dans le navigateur du téléphone (Custom Tabs, ASWebAuthenticationSession) : une personne déjà connectée dans une autre application AfriSoft ne retape rien.
- Après une déconnexion volontaire, `prompt=login` redemande le numéro (téléphones partagés).
- Le code ne sert qu'une fois : ces appels ne sont jamais renvoyés automatiquement.
- Essai sur émulateur : `adb reverse tcp:4500 tcp:4500` et `tcp:3301 tcp:3301`, puis `--dart-define=API_URL=http://localhost:4500/api`.
