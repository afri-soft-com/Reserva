# Fichiers envoyés par les utilisateurs

Code : `apps/api/src/modules/upload/fichiers.service.ts`. Dossier : `apps/api/uploads` (à plat).

## Qui peut lire quoi

| Fichier | Accès |
| --- | --- |
| Photo de profil, photo d'avis, image de message, publicité | Tout le monde, dès que l'adresse est enregistrée |
| Pièce d'un dossier prestataire (identité, selfie, RCCM, NIF, attestation, justificatif) | Son propriétaire et l'administration, par lien signé de 15 minutes |
| Tout le reste (envoyé mais pas encore utilisé, remplacé, preuve de litige) | Personne |

- L'API ajoute la signature quand elle renvoie un dossier à son propriétaire ou à un administrateur. La base
  garde l'adresse simple. Aucune mise à jour des applications n'est nécessaire.
- Une nouvelle colonne qui affiche publiquement un fichier envoyé doit être ajoutée à `usages()`, sinon l'image
  est refusée. Même chose pour les services hotels et transport, qui ont leur propre base.
- Une pièce remplacée est effacée du disque.
- Si le fichier d'une pièce a disparu, le prestataire peut la renvoyer depuis l'application, même si son dossier est validé.

## Production

Le dossier doit être un volume, sinon il est vidé à chaque nouvelle image :

```yaml
services:
  core:
    volumes:
      - uploads:/app/apps/api/uploads
volumes:
  uploads: {}
```

Il doit aussi entrer dans la sauvegarde de chaque nuit, avec une durée de conservation limitée : une pièce
d'identité supprimée ne doit pas rester pour toujours dans les sauvegardes. Changer `JWT_SECRET` annule les
liens en cours et empêche d'enregistrer un fichier envoyé juste avant ; les fichiers déjà enregistrés restent lisibles.
