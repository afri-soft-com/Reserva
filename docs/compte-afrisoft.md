# Compte AfriSoft

Connexion commune aux applications AfriSoft (OpenID Connect). **Désactivée** tant que ces quatre variables du core ne sont pas remplies : `COMPTE_AFRISOFT_URL`, `COMPTE_AFRISOFT_CLIENT_ID`, `COMPTE_AFRISOFT_CLIENT_SECRET`, `COMPTE_AFRISOFT_RETOUR_URL` (ex. `https://reserva-api.afri-soft.com/api/auth/afrisoft/retour`).

Adresses de retour à déclarer sur le Compte AfriSoft : `…/retour/client` et `…/retour/pro`.

## Un seul compte, quel que soit le bouton

Téléphone, Google et Apple mènent tous au Compte AfriSoft, donc au même compte RESERVA.

| | Compte AfriSoft allumé | Éteint ou en panne |
| --- | --- | --- |
| Accueil, « Continuer » avec un numéro | Page AfriSoft, numéro déjà rempli | Inscription RESERVA par SMS |
| Google, Apple | Page AfriSoft, droit vers Google ou Apple (Apple aussi sur Android) | Google et Apple comme avant |
| PIN | Inchangé | Inchangé |

Le serveur interroge le Compte AfriSoft (réponse gardée 30 secondes) : s'il ne répond pas, `config` rend `actif: false`.

## Parcours

1. `GET /auth/afrisoft/config/:application` (`client` ou `pro`) : l'application crée un secret PKCE et un `state`, puis ouvre `adresse` dans le navigateur.
2. Le navigateur revient sur `/auth/afrisoft/retour/:application`, qui rouvre l'application : `com.reserva.client://afrisoft?code=…&state=…`. L'application vérifie `state`.
3. `POST /auth/afrisoft` `{ code, codeVerifier, application }` : session, ou `liaisonRequise` avec un `ticket` et `pinDemande`.
4. `POST /auth/afrisoft/lier` `{ ticket, pin?, accord: true }` : lie le compte RESERVA existant.

## Règles

- Un compte existant n'est lié qu'avec l'accord de la personne. Retrouvé par le même compte Google ou Apple : l'accord suffit. Retrouvé par le numéro seul : il faut aussi son PIN RESERVA (les opérateurs redonnent les numéros). Sans PIN : assistance.
- Un compte par numéro et un autre par Google ou Apple : rien n'est réuni automatiquement, assistance.
- Une fois lié, le compte RESERVA garde l'identifiant Google et Apple, et reçoit le vrai numéro s'il en avait un fictif. L'ancienne connexion et les anciennes versions retrouvent ainsi le même compte.
- L'identifiant Apple n'est le même que si `com.reserva.client` et `com.reserva.pro` sont dans la même équipe Apple que `cd.afrisoft.compte`. C'est le cas : même vendeur sur l'App Store que SENGA (vérifié le 28 décembre 2026).
- Limite : celui qui reçoit les SMS du numéro peut entrer dans le Compte AfriSoft, donc dans RESERVA.
- Refusés : administrateurs, comptes bloqués, comptes avec double vérification.
- Accès contrôlé toutes les 15 minutes. Retiré : la session se ferme dans tous les services (passerelle), au plus tard une minute après.
- Service central en panne : session gardée 24 heures au plus.

## Application mobile

- Accueil : les boutons existants. Connexion par PIN : en plus, « Continuer avec le Compte AfriSoft » (`lib/widgets/bouton_compte_afrisoft.dart`), **caché tant que le serveur est éteint**, ou s'il ne répond pas. L'allumer ou l'éteindre ne demande pas de nouvelle version.
- La page s'ouvre dans le navigateur du téléphone (Custom Tabs, ASWebAuthenticationSession) : une personne déjà connectée dans une autre application AfriSoft ne retape rien.
- Après une déconnexion volontaire, `prompt=login` redemande le numéro (téléphones partagés).
- Le code ne sert qu'une fois : ces appels ne sont jamais renvoyés automatiquement.
- Essai sur émulateur : `adb reverse tcp:4500 tcp:4500` et `tcp:3301 tcp:3301`, puis `--dart-define=API_URL=http://localhost:4500/api`.

## Suppression

La personne supprime son Compte AfriSoft depuis « Mon compte ». Le service central appelle `POST /api/auth/afrisoft/suppression`, signé avec `COMPTE_AFRISOFT_SUPPRESSION_CLE` (vide : tout est refusé). Code : `suppression-afrisoft.service.ts`, et `suppression.ts` dans hotels et booking.

- **« verifier »**, tout de suite. Refus, avec la raison montrée à la personne : réservation, séjour ou billet en cours, litige ouvert, avoir ou carte cadeau non utilisés ; pour un prestataire, client en cours, argent à recevoir ou hôtel en vente ; compte administrateur.
- **« supprimer »**, 7 jours plus tard : mêmes contrôles, puis effacement. Peut arriver plusieurs fois. Un service qui ne répond pas bloque : nouvel essai une heure après.
- **Effacé** : nom, numéro, e-mail, Google, Apple, PIN, photo, proches, messages, commentaires, dossier d'identité du prestataire et ses fichiers.
- **Gardé** pour la comptabilité : réservations, séjours, billets, écritures et paiements, avec le numéro qui a payé. Les notes en étoiles restent, sans nom.
- Les points de fidélité et l'abonnement restant d'un prestataire sont perdus.
- Le numéro redevient libre.
- Limite : une session ouverte par PIN sur un téléphone reste valable jusqu'à 7 jours (`JWT_EXPIRATION`), sur un compte vide.
- « Supprimer mon compte » dans l'application Reserva ne change pas : elle ne touche que Reserva.

## Reste à faire avant d'allumer

- Déclarer Reserva sur le Compte AfriSoft, avec ses deux adresses de retour, et son adresse de suppression dans `ESPACE_APPLICATIONS`.
- Ajouter au core `COMPTE_AFRISOFT_SUPPRESSION_CLE` (même clé), `HOTELS_URL` et `BOOKING_URL`. `SERVICE_SECRET` doit être le même dans les trois services.
