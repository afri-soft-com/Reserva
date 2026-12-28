/**
 * Fichiers envoyés par les utilisateurs (dossier apps/api/uploads, un volume Docker en production).
 *
 * Un fichier est refusé par défaut. Il est lisible par tous seulement s'il est affiché quelque part
 * (photo de profil, avis, message, publicité). Une pièce de dossier prestataire ne s'ouvre qu'avec un
 * lien signé, valable quelques minutes, donné à son propriétaire et à l'administration. Le lien
 * s'ouvre comme une adresse ordinaire : les applications déjà installées n'ont rien à changer.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { asyncHandler } from "../../middlewares/erreurs";
import { ErreurValidation } from "../../utils/erreurs";

export const DOSSIER_FICHIERS = path.join(__dirname, "../../../uploads");
const DUREE_LIEN_S = 15 * 60;

/** Colonnes de Prestataire qui désignent une pièce privée */
export const CHAMPS_PIECES = [
  "documentJustificatifUrl",
  "pieceIdentiteRectoUrl",
  "pieceIdentiteVersoUrl",
  "selfieUrl",
  "documentRccmUrl",
  "documentNifUrl",
  "attestationUrl",
] as const;
type Pieces = Partial<Record<(typeof CHAMPS_PIECES)[number], string | null>>;

const hmac = (texte: string) => crypto.createHmac("sha256", env.JWT_SECRET).update(texte).digest("hex");
const marque = (utilisateurId: string) => hmac(`fichier-proprietaire.${utilisateurId}`).slice(0, 16);
const signature = (nom: string, exp: string) => hmac(`fichier-lien.${nom}.${exp}`);

/** Nom impossible à deviner, avec la marque de la personne qui envoie le fichier */
export const nouveauNom = (utilisateurId: string, ext: string) =>
  `${crypto.randomBytes(16).toString("hex")}-${marque(utilisateurId)}${ext}`;

const envoyePar = (nom: string, utilisateurId: string) => nom.split(".")[0].endsWith(`-${marque(utilisateurId)}`);

/** Tous ses fichiers, même jamais enregistrés dans un dossier ou un message */
export const fichiersEnvoyesPar = async (utilisateurId: string) =>
  (await fs.promises.readdir(DOSSIER_FICHIERS).catch(() => [])).filter((nom) => envoyePar(nom, utilisateurId));

/** Nom du fichier si l'adresse désigne un fichier envoyé chez nous, sinon null */
export function nomFichier(url: string | null | undefined): string | null {
  return /^(?:https?:\/\/[^/?#]+)?\/uploads\/([\w-]+\.\w+)(?:[?#].*)?$/.exec(url ?? "")?.[1] ?? null;
}

/** Pièces inscrites au dossier dont le fichier n'existe plus : le prestataire peut les renvoyer, même validé. */
export const piecesPerdues = (dossier: Pieces) =>
  CHAMPS_PIECES.filter((champ) => {
    const nom = nomFichier(dossier[champ]);
    return !!nom && !fs.existsSync(path.join(DOSSIER_FICHIERS, nom));
  });

/** Copie du dossier avec des liens signés. À ne donner qu'au propriétaire ou à un administrateur. */
export function signerPieces<T extends object>(dossier: T): T {
  const copie = { ...dossier } as T & Pieces;
  const exp = String(Math.floor(Date.now() / 1000) + DUREE_LIEN_S);
  for (const champ of CHAMPS_PIECES) {
    const nom = nomFichier(copie[champ]);
    if (nom) (copie as Pieces)[champ] = `${copie[champ]!.split(/[?#]/)[0]}?exp=${exp}&sig=${signature(nom, exp)}`;
  }
  return copie;
}

/**
 * Pièces reçues d'une application : retire la signature d'un lien renvoyé tel quel, et refuse le
 * fichier d'une autre personne (l'inscrire dans son dossier donnerait le droit de le lire).
 */
export function verifierPieces<T extends object>(utilisateurId: string, recu: T, actuel: Pieces = {}): T {
  const copie = { ...recu } as T & Pieces;
  const dejaLa = CHAMPS_PIECES.map((c) => nomFichier(actuel[c]));
  for (const champ of CHAMPS_PIECES) {
    const nom = nomFichier(copie[champ]);
    if (!nom) continue;
    if (!dejaLa.includes(nom) && !envoyePar(nom, utilisateurId)) {
      throw new ErreurValidation("Ce document n'a pas été envoyé depuis votre compte. Ajoutez-le de nouveau.");
    }
    (copie as Pieces)[champ] = copie[champ]!.split(/[?#]/)[0];
  }
  return copie;
}

async function usages(nom: string) {
  const c = { contains: `/uploads/${nom}` };
  const [pieces, litiges, ...affiches] = await Promise.all([
    prisma.prestataire.count({ where: { OR: CHAMPS_PIECES.map((champ) => ({ [champ]: c })) } }),
    prisma.litige.count({ where: { preuvesJson: c } }),
    prisma.utilisateur.count({ where: { photoUrl: c } }),
    prisma.avis.count({ where: { photosUrl: c } }),
    prisma.message.count({ where: { imageUrl: c } }),
    prisma.publicite.count({ where: { imageUrl: c } }),
  ]);
  return { pieces, litiges, affiches: affiches.reduce((a, b) => a + b, 0) };
}

/** Efface les pièces remplacées, sauf si elles servent encore ailleurs. */
export async function effacerPiecesRemplacees(utilisateurId: string, avant: Pieces) {
  for (const nom of new Set(CHAMPS_PIECES.map((c) => nomFichier(avant[c])))) {
    if (!nom || !envoyePar(nom, utilisateurId)) continue;
    const u = await usages(nom);
    if (u.pieces + u.litiges + u.affiches === 0) await fs.promises.rm(path.join(DOSSIER_FICHIERS, nom), { force: true });
  }
}

function lienValable(nom: string, { exp, sig }: Request["query"]): boolean {
  if (typeof exp !== "string" || typeof sig !== "string" || !/^\d{10}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(signature(nom, exp)));
}

const refuser = (res: Response, statut: number, message: string) => {
  if (!res.headersSent) res.status(statut).set("Cache-Control", "no-store").type("text/plain").send(message);
};

/** GET /uploads/:nom */
export const servirFichier = asyncHandler(async (req: Request, res: Response) => {
  const nom = nomFichier(`/uploads/${req.params.nom}`);
  if (!nom) return refuser(res, 404, "Fichier introuvable.");

  const signe = lienValable(nom, req.query);
  if (!signe) {
    const u = await usages(nom);
    if (u.pieces || !u.affiches) return refuser(res, 403, "Document privé ou lien expiré. Rouvrez le dossier dans RESERVA.");
  }
  res.sendFile(
    nom,
    { root: DOSSIER_FICHIERS, cacheControl: !signe, headers: signe ? { "Cache-Control": "private, no-store" } : {} },
    (e) => e && refuser(res, 404, "Fichier introuvable. Demandez à la personne de le renvoyer.")
  );
});
