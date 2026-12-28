/**
 * Demandes de suppression envoyées par le Compte AfriSoft (espace « Mon compte »).
 * - « verifier » : la personne peut-elle partir ? Sinon 409 avec la raison, qui lui est montrée.
 * - « supprimer » : 7 jours plus tard, on revérifie puis on efface. Peut arriver plusieurs fois.
 * Les réservations, paiements et écritures restent (comptabilité), sans nom ni numéro de contact.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { asyncHandler } from "../../middlewares/erreurs";
import { DOSSIER_FICHIERS, fichiersEnvoyesPar } from "../upload/fichiers.service";

const TOLERANCE_SECONDES = 300;
const DELAI_SERVICE_MS = 5000;

type Action = "verifier" | "supprimer";
type Tx = Prisma.TransactionClient;
type Personne = { clientId: string; prestataireId?: string };

class Refus extends Error {}

function signatureValable(req: Request): boolean {
  const cle = env.COMPTE_AFRISOFT_SUPPRESSION_CLE.trim();
  const horodatage = req.get("x-afrisoft-timestamp") ?? "";
  const corps = (req as { rawBody?: string }).rawBody;
  if (!cle || !corps || !/^\d{10}$/.test(horodatage)) return false;
  if (Math.abs(Date.now() / 1000 - Number(horodatage)) > TOLERANCE_SECONDES) return false;
  const chemin = req.originalUrl.split("?")[0];
  const attendu = crypto.createHmac("sha256", cle).update(`${horodatage}.POST.${chemin}.${corps}`).digest();
  const recu = Buffer.from(req.get("x-afrisoft-signature") ?? "", "hex");
  return recu.length === attendu.length && crypto.timingSafeEqual(recu, attendu);
}

/** Un service qui ne répond pas bloque la suppression : elle sera réessayée une heure plus tard. */
async function demanderAuService(adresse: string, personne: Personne, action: Action) {
  const rep = await fetch(`${adresse}/interne/clients/suppression`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Service-Secret": env.SERVICE_SECRET },
    body: JSON.stringify({ ...personne, action }),
    signal: AbortSignal.timeout(DELAI_SERVICE_MS),
  });
  if (!rep.ok) throw new Error(`suppression : ${new URL(adresse).host} répond ${rep.status}`);
  const { raison } = (await rep.json()) as { raison: string | null };
  if (raison) throw new Refus(raison);
}

const demanderAuxServices = (personne: Personne, action: Action) =>
  Promise.all([env.BOOKING_URL, env.HOTELS_URL].map((a) => demanderAuService(a, personne, action)));

/** Lève un Refus s'il reste une réservation, un litige ou de l'argent. */
async function verifier(tx: Tx, utilisateurId: string) {
  const maintenant = new Date();
  const u = await tx.utilisateur.findUniqueOrThrow({ where: { id: utilisateurId }, include: { prestataire: true } });
  if (u.role === "ADMIN") throw new Refus("ce compte est administrateur. Contactez l'assistance RESERVA.");
  const pro = u.prestataire?.id;

  const enCours = {
    statut: { in: ["EN_ATTENTE", "CONFIRMEE", "EN_COURS"] },
    // Passée et payée mais pas encore clôturée : l'argent attend toujours.
    OR: [{ creneau: { fin: { gt: maintenant } } }, { montantPaye: { gt: 0 } }],
  };
  if (await tx.reservation.count({ where: { clientId: u.id, ...enCours } }))
    throw new Refus("une réservation est en cours. Terminez-la ou annulez-la d'abord.");
  if (pro && (await tx.reservation.count({ where: { prestataireId: pro, ...enCours } })))
    throw new Refus("un client a une réservation en cours chez vous. Terminez-la ou annulez-la d'abord.");

  const litiges = await tx.litige.count({
    where: {
      statut: { in: ["OUVERT", "EN_MEDIATION"] },
      OR: [
        { ouvertParId: u.id },
        { reservation: { clientId: u.id } },
        ...(pro ? [{ reservation: { prestataireId: pro } }] : []),
      ],
    },
  });
  if (litiges) throw new Refus("un litige est ouvert. Attendez la décision.");

  const nonExpire = [{ dateExpiration: null }, { dateExpiration: { gt: maintenant } }];
  const avoirs = await tx.avoir.count({
    where: { utilisateurId: u.id, statut: "ACTIF", montantRestant: { gt: 0 }, OR: nonExpire },
  });
  const cartes = await tx.carteCadeau.count({
    where: {
      actif: true,
      solde: { gt: 0 },
      AND: [{ OR: nonExpire }, { OR: [{ beneficiaireId: u.id }, { acheteurId: u.id, beneficiaireId: null }] }],
    },
  });
  if (avoirs || cartes)
    throw new Refus("il vous reste un avoir ou une carte cadeau. Utilisez-le, ou contactez l'assistance pour y renoncer.");

  if (!pro) return;
  const versements = await tx.versementPrestataire.count({
    where: { prestataireId: pro, statut: { in: ["DEMANDE", "EN_COURS"] } },
  });
  const bloque = await tx.reservation.count({ where: { prestataireId: pro, commissionStatut: "EN_SEQUESTRE" } });
  const ecritures = await tx.ecritureComptable.groupBy({
    by: ["devise", "sens"],
    where: { prestataireId: pro, compte: "PRESTATAIRE" },
    _sum: { montant: true },
  });
  const solde = (devise: string) =>
    ecritures
      .filter((e) => e.devise === devise)
      .reduce((s, e) => s + (e.sens === "CREDIT" ? 1 : -1) * (e._sum.montant ?? 0), 0);
  if (versements || bloque || ecritures.some((e) => solde(e.devise) >= 0.01))
    throw new Refus("il vous reste de l'argent à recevoir. Demandez son versement d'abord.");
}

/** Efface ou rend anonyme, et rend les fichiers qui ne servent plus. */
async function effacer(tx: Tx, utilisateurId: string): Promise<string[]> {
  const u = await tx.utilisateur.findUniqueOrThrow({ where: { id: utilisateurId }, include: { prestataire: true } });
  const deLui = { utilisateurId };
  const reservations = { reservation: { clientId: utilisateurId } };
  const messages = await tx.message.findMany({
    where: { envoyeurId: utilisateurId, imageUrl: { not: null } },
    select: { imageUrl: true },
  });
  const avis = await tx.avis.findMany({ where: { clientId: utilisateurId }, select: { photosUrl: true } });
  const litiges = await tx.litige.findMany({ where: { ouvertParId: utilisateurId }, select: { preuvesJson: true } });
  const p = u.prestataire;
  const textes = [
    u.photoUrl,
    p?.documentJustificatifUrl,
    p?.pieceIdentiteRectoUrl,
    p?.pieceIdentiteVersoUrl,
    p?.selfieUrl,
    p?.documentRccmUrl,
    p?.documentNifUrl,
    p?.attestationUrl,
    ...messages.map((m) => m.imageUrl),
    ...avis.map((a) => a.photosUrl),
    ...litiges.map((l) => l.preuvesJson),
  ];

  // Celles des autres aussi : « Awa a réservé… » contient son nom.
  await tx.notification.deleteMany({ where: { OR: [deLui, reservations] } });
  await tx.otp.deleteMany({ where: deLui });
  await tx.favori.deleteMany({ where: deLui });
  await tx.beneficiaire.deleteMany({ where: deLui });
  await tx.alerteDisponibilite.deleteMany({ where: deLui });
  await tx.pointTransaction.deleteMany({ where: deLui });
  await tx.avoir.deleteMany({ where: deLui });
  await tx.listeAttente.deleteMany({ where: { clientId: utilisateurId } });
  await tx.commandeSms.deleteMany({ where: { telephone: { in: [u.telephone, u.telephone.replace("+", "")] } } });
  await tx.message.updateMany({ where: { envoyeurId: utilisateurId }, data: { contenu: "Message supprimé", imageUrl: null } });
  await tx.avis.updateMany({ where: { clientId: utilisateurId }, data: { commentaire: null, photosUrl: null } });
  await tx.litige.updateMany({ where: { ouvertParId: utilisateurId }, data: { description: null, preuvesJson: null } });
  await tx.reservation.updateMany({
    where: { clientId: utilisateurId },
    data: { notes: null, nomTiers: null, telephoneTiers: null, beneficiairesJson: null, motifAnnulation: null },
  });

  if (p) {
    await tx.serviceOffert.updateMany({ where: { prestataireId: p.id }, data: { actif: false } });
    await tx.packageService.updateMany({ where: { prestataireId: p.id }, data: { actif: false } });
    await tx.avis.updateMany({ where: { prestataireId: p.id }, data: { reponsePrestataire: null } });
    await tx.prestataire.update({
      where: { id: p.id },
      data: {
        statut: "SUSPENDU",
        nomEntreprise: "[supprimé]",
        quartier: "",
        adresse: null,
        description: null,
        latitude: null,
        longitude: null,
        motifRejet: null,
        documentJustificatifUrl: null,
        pieceIdentiteType: null,
        pieceIdentiteNumero: null,
        pieceIdentiteRectoUrl: null,
        pieceIdentiteVersoUrl: null,
        selfieUrl: null,
        rccm: null,
        nif: null,
        adresseLegale: null,
        documentRccmUrl: null,
        documentNifUrl: null,
        attestationUrl: null,
        kycMotifRejet: null,
      },
    });
  }

  await tx.compteAfrisoft.deleteMany({ where: deLui });
  await tx.utilisateur.update({
    where: { id: utilisateurId },
    data: {
      nom: "Compte supprimé", // reconnu par l'administration
      telephone: `supprime:${utilisateurId}`,
      telephoneVerifie: false,
      email: null,
      googleId: null,
      appleId: null,
      photoUrl: null,
      pinHash: null,
      codeParrainage: null,
      parraineParId: null,
      deuxFAActif: false,
      bloqueJusquA: new Date("2099-12-31"),
    },
  });

  // Une adresse de photo est du texte libre : ne jamais effacer un fichier encore utilisé par quelqu'un d'autre.
  const noms = new Set(textes.flatMap((t) => [...(t ?? "").matchAll(/\/uploads\/([\w-]+\.\w+)/g)].map((m) => m[1])));
  for (const nom of await fichiersEnvoyesPar(utilisateurId)) noms.add(nom);
  const inutiles: string[] = [];
  for (const nom of noms) if (!(await encoreUtilise(tx, nom))) inutiles.push(nom);
  return inutiles;
}

async function encoreUtilise(tx: Tx, nom: string): Promise<boolean> {
  const c = { contains: nom };
  const trouves = await Promise.all([
    tx.utilisateur.count({ where: { photoUrl: c } }),
    tx.message.count({ where: { imageUrl: c } }),
    tx.avis.count({ where: { photosUrl: c } }),
    tx.litige.count({ where: { preuvesJson: c } }),
    tx.publicite.count({ where: { imageUrl: c } }),
    tx.prestataire.count({
      where: {
        OR: [
          { documentJustificatifUrl: c },
          { pieceIdentiteRectoUrl: c },
          { pieceIdentiteVersoUrl: c },
          { selfieUrl: c },
          { documentRccmUrl: c },
          { documentNifUrl: c },
          { attestationUrl: c },
        ],
      },
    }),
  ]);
  return trouves.some((n) => n > 0);
}

async function traiter(sub: string, action: Action) {
  const lien = await prisma.compteAfrisoft.findUnique({ where: { sub } });
  if (!lien?.utilisateurId) {
    // Inconnu, déjà effacé, ou jamais relié à un compte RESERVA.
    if (lien && action === "supprimer") await prisma.compteAfrisoft.deleteMany({ where: { sub, utilisateurId: null } });
    return;
  }
  const { utilisateurId } = lien;
  const pro = await prisma.prestataire.findUnique({ where: { utilisateurId }, select: { id: true } });
  const personne = { clientId: utilisateurId, prestataireId: pro?.id };
  await verifier(prisma, utilisateurId);
  await demanderAuxServices(personne, "verifier");
  if (action === "verifier") return;

  // Le core en dernier : en cas de panne avant la fin, le lien existe encore et tout recommence.
  await demanderAuxServices(personne, "supprimer");
  const fichiers = await prisma.$transaction(
    async (tx) => {
      await verifier(tx, utilisateurId); // une réservation a pu arriver entre-temps
      return effacer(tx, utilisateurId);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10_000 }
  );
  for (const nom of fichiers) {
    await fs.rm(path.join(DOSSIER_FICHIERS, nom), { force: true }).catch((e) => console.error("[suppression] fichier", nom, e.message));
  }
}

/** Réponses attendues par le Compte AfriSoft : 200 { resultat: "ok" } ou 409 { raison }. Le reste compte comme une panne. */
export const recevoirSuppression = asyncHandler(async (req: Request, res: Response) => {
  if (!signatureValable(req)) return void res.status(401).json({ resultat: "refuse" });
  const { sub, action } = (req.body ?? {}) as { sub?: unknown; action?: unknown };
  if (typeof sub !== "string" || !sub || (action !== "verifier" && action !== "supprimer"))
    return void res.status(400).json({ resultat: "illisible" });
  try {
    await traiter(sub, action);
    res.json({ resultat: "ok" });
  } catch (e) {
    if (e instanceof Refus) return void res.status(409).json({ resultat: "refus", raison: e.message });
    console.error("[suppression]", e instanceof Error ? e.message : e);
    res.status(503).json({ resultat: "panne" });
  }
});
