-- Nom et siège de la société dans la politique de confidentialité déjà publiée.
-- Seul ce passage est remplacé : le reste du texte, même modifié dans l'admin, est gardé.
UPDATE "configurations_tarification"
SET "valeur" = replace(replace("valeur",
      'RESERVA (AfriSoft), Kinshasa, RDC', 'AFRISOFT SARL, 13, avenue Mbutsi, quartier Matonge, commune Mulekera, Beni, Nord-Kivu, RDC'),
      '**Dernière mise à jour :** octobre 2026', '**Dernière mise à jour :** 26 décembre 2026'),
    "misAJourLe" = CURRENT_TIMESTAMP
WHERE "cle" = 'LEGAL_PRIVACY_BODY'
  AND "valeur" LIKE '%RESERVA (AfriSoft), Kinshasa, RDC%';
