/** Fichiers envoyés : publics, privés, perdus. Nécessite une base jetable : PIN_TEST_DB=1 + DATABASE_URL. */
import crypto from "node:crypto";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../../app";
import { prisma } from "../../config/prisma";
import { genererToken } from "../../middlewares/auth";
import { DOSSIER_FICHIERS, nomFichier } from "./fichiers.service";

const actif = process.env.PIN_TEST_DB === "1";
const NOM = "Essai Fichiers";

describe.skipIf(!actif)("fichiers envoyés", () => {
  let serveur: Server;
  let base = "";
  const crees = new Set<string>();

  type Personne = { id: string; token: string };
  const personne = async (role = "CLIENT"): Promise<Personne> => {
    const telephone = `+24399${crypto.randomInt(1e6, 1e7)}`;
    const u = await prisma.utilisateur.create({ data: { telephone, nom: NOM, telephoneVerifie: true, role } });
    return { id: u.id, token: genererToken({ utilisateurId: u.id, telephone, role: role as never }) };
  };
  const pro = async (kycStatut = "BROUILLON", pieces = {}) => {
    const p = await personne("PRESTATAIRE");
    const { id } = await prisma.prestataire.create({
      data: { utilisateurId: p.id, nomEntreprise: NOM, categorie: "BEAUTE", ville: "Beni", quartier: "Matonge", kycStatut, statut: "APPROUVE", ...pieces },
    });
    return { ...p, prestataireId: id };
  };
  const api = async (methode: string, chemin: string, qui: Personne, corps?: unknown) => {
    const r = await fetch(`${base}/api${chemin}`, {
      method: methode,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${qui.token}` },
      body: corps ? JSON.stringify(corps) : undefined,
    });
    return { statut: r.status, donnees: ((await r.json()) as { donnees?: any }).donnees };
  };
  const envoyer = async (qui: Personne, nom = "photo.jpg"): Promise<string> => {
    const f = new FormData();
    f.append("fichier", new Blob(["contenu"], { type: "image/jpeg" }), nom);
    const r = await fetch(`${base}/api/upload`, { method: "POST", headers: { Authorization: `Bearer ${qui.token}` }, body: f });
    const { url } = ((await r.json()) as { donnees: { url: string } }).donnees;
    crees.add(nomFichier(url)!);
    return url;
  };
  const statut = async (url: string) => (await fetch(url)).status;
  const existe = (url: string) => fs.existsSync(path.join(DOSSIER_FICHIERS, nomFichier(url)!));

  beforeAll(async () => {
    serveur = app.listen(0);
    await new Promise((r) => serveur.once("listening", r));
    base = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    for (const nom of crees) fs.rmSync(path.join(DOSSIER_FICHIERS, nom), { force: true });
    await prisma.prestataire.deleteMany({ where: { nomEntreprise: NOM } });
    await prisma.publicite.deleteMany({ where: { titre: NOM } });
    await prisma.utilisateur.deleteMany({ where: { nom: NOM } });
    serveur?.close();
    await prisma.$disconnect();
  });

  it("photo de profil et image de publicité : lisibles par tous, une fois enregistrées", async () => {
    const u = await personne();
    const photo = await envoyer(u);
    expect(await statut(photo)).toBe(403); // pas encore utilisée
    expect((await api("PATCH", "/auth/photo", u, { photoUrl: photo })).statut).toBe(200);
    const r = await fetch(photo);
    expect([r.status, r.headers.get("content-type"), await r.text()]).toEqual([200, "image/jpeg", "contenu"]);

    const image = await envoyer(u);
    await prisma.publicite.create({ data: { titre: NOM, imageUrl: image, dateDebut: new Date(), dateFin: new Date() } as never });
    expect(await statut(image)).toBe(200);
  });

  it("pièce d'identité : lien signé pour le propriétaire et l'administration seulement", async () => {
    const p = await pro();
    const admin = await personne("ADMIN");
    const recto = await envoyer(p);
    expect((await api("PATCH", "/prestataires/moi/kyc", p, { pieceIdentiteRectoUrl: recto })).statut).toBe(200);
    // En base : l'adresse simple, celle que la suppression de compte sait reconnaître.
    expect((await prisma.prestataire.findUniqueOrThrow({ where: { id: p.prestataireId } })).pieceIdentiteRectoUrl).toBe(recto);

    expect(await statut(recto)).toBe(403);
    expect((await fetch(recto, { headers: { Authorization: `Bearer ${(await personne()).token}` } })).status).toBe(403);

    const duPro = (await api("GET", "/prestataires/moi/kyc", p)).donnees.pieceIdentiteRectoUrl as string;
    const deLAdmin = (await api("GET", `/prestataires/admin/${p.prestataireId}/kyc`, admin)).donnees.pieceIdentiteRectoUrl as string;
    expect((await api("GET", `/prestataires/admin/${p.prestataireId}/kyc`, p)).statut).toBe(403);
    for (const lien of [duPro, deLAdmin]) {
      const r = await fetch(lien);
      expect([r.status, r.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
    }

    const autre = await envoyer(p);
    expect(await statut(autre + new URL(duPro).search)).toBe(403); // la signature ne vaut que pour un fichier
    expect(await statut(duPro.replace(/exp=\d/, "exp=9"))).toBe(403);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16 * 60_000 });
    expect(await statut(duPro)).toBe(403);
  });

  it("une pièce reste privée même si quelqu'un l'affiche comme photo", async () => {
    const p = await pro();
    const selfie = await envoyer(p);
    await api("PATCH", "/prestataires/moi/kyc", p, { selfieUrl: selfie });
    await api("PATCH", "/auth/photo", await personne(), { photoUrl: selfie });
    expect(await statut(selfie)).toBe(403);
  });

  it("refuse d'inscrire dans son dossier le fichier d'une autre personne", async () => {
    const [p, victime] = [await pro(), await pro()];
    const piece = await envoyer(victime);
    expect((await api("PATCH", "/prestataires/moi/kyc", p, { selfieUrl: piece })).statut).toBe(400);
    expect((await api("PATCH", "/prestataires/moi", p, { documentJustificatifUrl: piece })).statut).toBe(400);
  });

  it("application installée : renvoie le lien signé tel quel ; une pièce remplacée est effacée", async () => {
    const p = await pro();
    const [ancien, nouveau] = [await envoyer(p), await envoyer(p)];
    await api("PATCH", "/prestataires/moi/kyc", p, { selfieUrl: ancien });
    const { selfieUrl } = (await api("GET", "/prestataires/moi/kyc", p)).donnees;
    expect(selfieUrl).toContain("&sig=");
    // Sans document exigé, le dossier est validé tout seul à chaque lecture : on le rouvre.
    const rouvrir = () => prisma.prestataire.update({ where: { id: p.prestataireId }, data: { kycStatut: "REFUSE" } });
    await rouvrir();
    expect((await api("PATCH", "/prestataires/moi/kyc", p, { selfieUrl, nif: "N1" })).statut).toBe(200);
    expect((await prisma.prestataire.findUniqueOrThrow({ where: { id: p.prestataireId } })).selfieUrl).toBe(ancien);
    expect(existe(ancien)).toBe(true);

    await rouvrir();
    await api("PATCH", "/prestataires/moi/kyc", p, { selfieUrl: nouveau });
    expect([existe(ancien), existe(nouveau)]).toEqual([false, true]);
  });

  it("dossier validé dont les fichiers sont perdus : seules ces pièces peuvent être renvoyées", async () => {
    const perdu = `https://ancien.example/uploads/1700000000000-${crypto.randomInt(1e8)}.jpg`;
    const p = await pro("VALIDE", { selfieUrl: perdu, pieceIdentiteRectoUrl: perdu, pieceIdentiteNumero: "AB123" });
    const avant = (await api("GET", "/prestataires/moi/kyc", p)).donnees;
    expect(avant).toMatchObject({ peutModifier: true, selfieUrl: null, pieceIdentiteRectoUrl: null });

    const accueil = async () => (await api("GET", "/prestataires/moi", p)).donnees.exigenceDocuments;
    expect(await accueil()).toMatchObject({ exigenceActive: true, conforme: false, bloque: false });

    const [selfie, recto] = [await envoyer(p), await envoyer(p)];
    const envoi = { selfieUrl: selfie, pieceIdentiteRectoUrl: null, pieceIdentiteNumero: "CHANGÉ", documentNifUrl: recto };
    expect((await api("PATCH", "/prestataires/moi/kyc", p, envoi)).donnees).toMatchObject({ kycStatut: "VALIDE", peutModifier: true });
    expect(await prisma.prestataire.findUniqueOrThrow({ where: { id: p.prestataireId } })).toMatchObject({
      selfieUrl: selfie, pieceIdentiteRectoUrl: perdu, pieceIdentiteNumero: "AB123", documentNifUrl: null, statut: "APPROUVE",
    });
    await api("PATCH", "/prestataires/moi/kyc", p, { pieceIdentiteRectoUrl: recto });
    expect((await api("POST", "/prestataires/moi/kyc/soumettre", p)).donnees).toMatchObject({ kycStatut: "VALIDE", peutModifier: false });
    expect(await accueil()).toMatchObject({ conforme: true });
    expect((await api("PATCH", "/prestataires/moi/kyc", p, { selfieUrl: recto })).statut).toBe(403);
  });

  it("adresse inconnue ou sortie du dossier", async () => {
    expect(await statut(`${base}/uploads/inconnu.jpg`)).toBe(403);
    expect(await statut(`${base}/uploads/..%2Fpackage.json`)).toBe(404);
  });
});
