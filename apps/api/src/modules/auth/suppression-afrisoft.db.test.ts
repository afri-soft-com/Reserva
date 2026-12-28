/** Suppression demandée par le Compte AfriSoft. Nécessite une base jetable : PIN_TEST_DB=1 + DATABASE_URL. */
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { nouveauNom } from "../upload/fichiers.service";

const actif = process.env.PIN_TEST_DB === "1";
const CHEMIN = "/api/auth/afrisoft/suppression";
const CLE = "cle-de-test";
const H = 3_600_000;
const FICHIERS = path.join(__dirname, "../../../uploads");

describe.skipIf(!actif)("Suppression par le Compte AfriSoft", () => {
  let services: Server;
  let api: Server;
  let base = "";
  let reponse: { statut: number; raison: string | null };
  let recus: { action: string; clientId: string; secret: unknown }[];
  let sub = "";

  const ecouter = async (s: Server) => {
    s.listen(0);
    await new Promise((r) => s.once("listening", r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };
  const envoyer = async (action: string, o: { cle?: string; age?: number; corps?: string; sub?: string } = {}) => {
    const corps = JSON.stringify({ action, sub: o.sub ?? sub });
    const t = String(Math.floor(Date.now() / 1000) - (o.age ?? 0));
    const signature = crypto.createHmac("sha256", o.cle ?? CLE).update(`${t}.POST.${CHEMIN}.${corps}`).digest("hex");
    const r = await fetch(base + CHEMIN, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AfriSoft-Timestamp": t, "X-AfriSoft-Signature": signature },
      body: o.corps ?? corps,
    });
    return { statut: r.status, ...((await r.json()) as { resultat: string; raison?: string }) };
  };

  const numero = () => `+24399${crypto.randomInt(1e6, 1e7)}`;
  const personne = (o: Record<string, unknown> = {}) =>
    prisma.utilisateur.create({ data: { telephone: numero(), nom: "Essai Suppression", telephoneVerifie: true, ...o } });
  const relier = async (utilisateurId: string) => {
    sub = `sub-${crypto.randomUUID()}`;
    await prisma.compteAfrisoft.create({ data: { sub, utilisateurId } });
  };
  /** Un prestataire avec un service, et une réservation du client. */
  const reserver = async (clientId: string, o: { dans: number; statut?: string; paye?: number; proId?: string }) => {
    const p = await prisma.prestataire.create({
      data: {
        utilisateurId: o.proId ?? (await personne({ role: "PRESTATAIRE" })).id,
        nomEntreprise: "Salon Essai", categorie: "BEAUTE", ville: "Beni", quartier: "Matonge",
        pieceIdentiteNumero: "AB123", selfieUrl: `https://x/uploads/selfie-${clientId}.jpg`,
        services: { create: { nom: "Coupe", prix: 10 } },
      },
      include: { services: true },
    });
    const serviceId = p.services[0].id;
    const debut = new Date(Date.now() + o.dans);
    const creneau = await prisma.creneau.create({ data: { serviceId, debut, fin: new Date(debut.getTime() + H) } });
    return prisma.reservation.create({
      data: {
        numero: `T-${crypto.randomUUID()}`, clientId, prestataireId: p.id, serviceId, creneauId: creneau.id,
        statut: o.statut ?? "CONFIRMEE", montantTotal: 10, montantPaye: o.paye ?? 0,
        notes: "Allergie", nomTiers: "Tante", telephoneTiers: "+243990000000",
      },
    });
  };

  beforeAll(async () => {
    services = http.createServer((req, res) => {
      let corps = "";
      req.on("data", (d) => (corps += d));
      req.on("end", () => {
        recus.push({ ...JSON.parse(corps), secret: req.headers["x-service-secret"] });
        res.writeHead(reponse.statut, { "Content-Type": "application/json" }).end(JSON.stringify({ raison: reponse.raison }));
      });
    });
    api = http.createServer(app);
    const adresse = await ecouter(services);
    Object.assign(env, { COMPTE_AFRISOFT_SUPPRESSION_CLE: CLE, HOTELS_URL: adresse, BOOKING_URL: adresse });
    base = await ecouter(api);
  });
  beforeEach(() => {
    reponse = { statut: 200, raison: null };
    recus = [];
  });
  afterAll(async () => {
    for (const s of [services, api]) s?.close();
    await prisma.$disconnect();
  });

  it("refuse une demande mal signée, trop vieille, modifiée ou sans clé réglée", async () => {
    const u = await personne();
    await relier(u.id);
    expect((await envoyer("supprimer", { cle: "autre" })).statut).toBe(401);
    expect((await envoyer("supprimer", { age: 400 })).statut).toBe(401);
    expect((await envoyer("verifier", { corps: JSON.stringify({ action: "supprimer", sub }) })).statut).toBe(401);
    env.COMPTE_AFRISOFT_SUPPRESSION_CLE = "";
    expect((await envoyer("supprimer", { cle: "" })).statut).toBe(401);
    env.COMPTE_AFRISOFT_SUPPRESSION_CLE = CLE;
    expect((await envoyer("autre")).statut).toBe(400);
    expect((await prisma.utilisateur.findUnique({ where: { id: u.id } }))?.nom).toBe("Essai Suppression");
  });

  it("personne inconnue ou jamais reliée : ok", async () => {
    expect((await envoyer("supprimer", { sub: "inconnu" })).resultat).toBe("ok");
    sub = `sub-${crypto.randomUUID()}`;
    await prisma.compteAfrisoft.create({ data: { sub } });
    expect((await envoyer("supprimer")).resultat).toBe("ok");
    expect(await prisma.compteAfrisoft.findUnique({ where: { sub } })).toBeNull();
    expect(recus).toEqual([]);
  });

  it("client : vérifier ne change rien, supprimer efface, garde les paiements, et peut être répété", async () => {
    const u = await personne({ googleId: crypto.randomUUID(), email: `${crypto.randomUUID()}@essai.cd`, pinHash: "x" });
    await relier(u.id);
    const r = await reserver(u.id, { dans: -48 * H, statut: "TERMINEE", paye: 10 });
    await prisma.transaction.create({ data: { reservationId: r.id, operateur: "AIRTEL", montant: 10, devise: "USD", statut: "PAYE" } });
    await prisma.avis.create({ data: { reservationId: r.id, clientId: u.id, prestataireId: r.prestataireId, note: 5, commentaire: "Merci, Awa" } });
    await prisma.beneficiaire.create({ data: { utilisateurId: u.id, nom: "Enfant" } });
    const pro = await prisma.prestataire.findUniqueOrThrow({ where: { id: r.prestataireId } });
    await prisma.notification.create({ data: { utilisateurId: pro.utilisateurId, reservationId: r.id, titre: "t", message: "Essai Suppression a réservé", type: "RESERVATION" } });

    expect(await envoyer("verifier")).toEqual({ statut: 200, resultat: "ok" });
    expect((await prisma.utilisateur.findUniqueOrThrow({ where: { id: u.id } })).nom).toBe("Essai Suppression");

    expect(await envoyer("supprimer")).toEqual({ statut: 200, resultat: "ok" });
    const apres = await prisma.utilisateur.findUniqueOrThrow({ where: { id: u.id } });
    expect(apres).toMatchObject({ nom: "Compte supprimé", telephone: `supprime:${u.id}`, email: null, googleId: null, pinHash: null });
    expect(await prisma.beneficiaire.count({ where: { utilisateurId: u.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { reservationId: r.id } })).toBe(0);
    expect(await prisma.avis.findUnique({ where: { reservationId: r.id } })).toMatchObject({ note: 5, commentaire: null });
    expect(await prisma.reservation.findUnique({ where: { id: r.id }, include: { transactions: true } })).toMatchObject({
      montantPaye: 10, notes: null, nomTiers: null, telephoneTiers: null, transactions: [{ montant: 10 }],
    });
    expect(recus.map((x) => x.action).sort()).toEqual(["supprimer", "supprimer", "verifier", "verifier", "verifier", "verifier"]);
    expect(recus.every((x) => x.clientId === u.id && x.secret === env.SERVICE_SECRET)).toBe(true);

    expect(await envoyer("supprimer")).toEqual({ statut: 200, resultat: "ok" });
    // Le numéro est libre : la personne peut revenir avec un compte neuf.
    expect((await personne({ telephone: u.telephone })).id).not.toBe(u.id);
  });

  it("client : réservation à venir, payée non clôturée, avoir ou carte cadeau bloquent", async () => {
    const cas: [string, (id: string) => Promise<unknown>, RegExp | null][] = [
      ["à venir", (id) => reserver(id, { dans: 24 * H }), /réservation est en cours/],
      ["passée, payée, pas clôturée", (id) => reserver(id, { dans: -48 * H, paye: 10 }), /réservation est en cours/],
      ["passée, jamais payée", (id) => reserver(id, { dans: -48 * H }), null],
      ["avoir", (id) => prisma.avoir.create({ data: { utilisateurId: id, montantInitial: 5, montantRestant: 5 } }), /avoir/],
      ["avoir expiré", (id) => prisma.avoir.create({ data: { utilisateurId: id, montantInitial: 5, montantRestant: 5, dateExpiration: new Date(0) } }), null],
      ["carte achetée et gardée", (id) => prisma.carteCadeau.create({ data: { code: crypto.randomUUID(), acheteurId: id, montant: 5, solde: 5 } }), /carte cadeau/],
      ["carte offerte", async (id) => prisma.carteCadeau.create({ data: { code: crypto.randomUUID(), acheteurId: id, beneficiaireId: (await personne()).id, montant: 5, solde: 5 } }), null],
      ["administrateur", (id) => prisma.utilisateur.update({ where: { id }, data: { role: "ADMIN" } }), /administrateur/],
    ];
    for (const [nom, preparer, raison] of cas) {
      const u = await personne();
      await relier(u.id);
      await preparer(u.id);
      const r = await envoyer("supprimer");
      if (raison) {
        expect(r, nom).toMatchObject({ statut: 409, resultat: "refus" });
        expect(r.raison, nom).toMatch(raison);
        expect(r.raison!.length, nom).toBeLessThanOrEqual(200);
        expect((await prisma.utilisateur.findUniqueOrThrow({ where: { id: u.id } })).nom, nom).toBe("Essai Suppression");
      } else expect(r, nom).toEqual({ statut: 200, resultat: "ok" });
    }
  });

  it("prestataire : client en cours ou argent à recevoir bloquent, puis tout son dossier est effacé", async () => {
    const pro = await personne({ role: "PRESTATAIRE", photoUrl: "https://x/uploads/photo-commune.jpg" });
    await personne({ photoUrl: "https://x/uploads/photo-commune.jpg" });
    await relier(pro.id);
    const client = await personne();
    const r = await reserver(client.id, { dans: 24 * H, proId: pro.id });
    expect((await envoyer("verifier")).raison).toMatch(/un client a une réservation/);

    await prisma.reservation.update({ where: { id: r.id }, data: { statut: "TERMINEE", commissionStatut: "EN_SEQUESTRE" } });
    expect((await envoyer("verifier")).raison).toMatch(/argent à recevoir/);
    await prisma.reservation.update({ where: { id: r.id }, data: { commissionStatut: "ACQUISE" } });
    const ecriture = (sens: string) =>
      prisma.ecritureComptable.create({ data: { type: "T", compte: "PRESTATAIRE", sens, montant: 9.6, devise: "USD", prestataireId: r.prestataireId } });
    await ecriture("CREDIT");
    expect((await envoyer("verifier")).raison).toMatch(/argent à recevoir/);
    await ecriture("DEBIT");

    const selfie = `selfie-${client.id}.jpg`;
    fs.mkdirSync(FICHIERS, { recursive: true });
    const [brouillon, autrui] = [nouveauNom(pro.id, ".jpg"), nouveauNom(client.id, ".jpg")]; // envoyés, jamais enregistrés
    for (const f of [selfie, "photo-commune.jpg", brouillon, autrui]) fs.writeFileSync(path.join(FICHIERS, f), "x");
    expect(await envoyer("supprimer")).toEqual({ statut: 200, resultat: "ok" });
    expect(await prisma.prestataire.findUnique({ where: { id: r.prestataireId }, include: { services: true } })).toMatchObject({
      statut: "SUSPENDU", nomEntreprise: "[supprimé]", pieceIdentiteNumero: null, selfieUrl: null, services: [{ actif: false }],
    });
    expect(await prisma.ecritureComptable.count({ where: { prestataireId: r.prestataireId } })).toBe(2);
    expect(fs.existsSync(path.join(FICHIERS, selfie))).toBe(false);
    expect(fs.existsSync(path.join(FICHIERS, brouillon))).toBe(false);
    expect(fs.existsSync(path.join(FICHIERS, autrui))).toBe(true);
    fs.rmSync(path.join(FICHIERS, autrui));
    // La même adresse est utilisée par quelqu'un d'autre : son fichier reste.
    expect(fs.existsSync(path.join(FICHIERS, "photo-commune.jpg"))).toBe(true);
    fs.rmSync(path.join(FICHIERS, "photo-commune.jpg"));
  });

  it("séjours et billets : leur refus est transmis, et un service en panne bloque tout", async () => {
    const u = await personne();
    await relier(u.id);
    reponse.raison = "un séjour à l'hôtel est en cours ou à venir.";
    expect(await envoyer("supprimer")).toEqual({ statut: 409, resultat: "refus", raison: reponse.raison });
    reponse = { statut: 401, raison: null };
    expect(await envoyer("supprimer")).toEqual({ statut: 503, resultat: "panne" });
    expect((await prisma.utilisateur.findUniqueOrThrow({ where: { id: u.id } })).nom).toBe("Essai Suppression");
  });
});
