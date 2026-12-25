-- Compte AfriSoft (connexion commune). utilisateurId reste vide jusqu'à l'accord de la personne.
CREATE TABLE IF NOT EXISTS "comptes_afrisoft" (
    "sub" TEXT NOT NULL,
    "utilisateurId" TEXT,
    "jetonRenouvellement" TEXT,
    "controleLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "essaiLe" TIMESTAMP(3),
    "retireLe" TIMESTAMP(3),
    "creeLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "comptes_afrisoft_pkey" PRIMARY KEY ("sub"),
    CONSTRAINT "comptes_afrisoft_utilisateurId_fkey" FOREIGN KEY ("utilisateurId")
      REFERENCES "utilisateurs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "comptes_afrisoft_utilisateurId_key" ON "comptes_afrisoft"("utilisateurId");
