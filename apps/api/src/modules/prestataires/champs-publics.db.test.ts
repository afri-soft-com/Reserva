/** Champs d'un prestataire visibles par les autres. Nécessite une base jetable : PIN_TEST_DB=1 + DATABASE_URL. */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../../app";
import { prisma } from "../../config/prisma";
import { genererToken } from "../../middlewares/auth";
import { CHAMPS_PUBLICS_PRESTATAIRE } from "./champs-publics";

const actif = process.env.PIN_TEST_DB === "1";
const numero = () => `+24399${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const H = 3_600_000;
const SECRET = "PRIVE-ESSAI";
const PUBLICS = Object.keys(CHAMPS_PUBLICS_PRESTATAIRE);
/** Toute colonne du modèle absente de la liste publique, y compris celles ajoutées plus tard */
const PRIVES = Prisma.dmmf.datamodel.models
  .find((m) => m.name === "Prestataire")!
  .fields.filter((f) => f.kind === "scalar" && !PUBLICS.includes(f.name) && f.name !== "misAJourLe")
  .map((f) => f.name);

/** Tous les prestataires trouvés dans une réponse, à n'importe quelle profondeur */
function prestatairesDans(v: any): any[] {
  if (!v || typeof v !== "object") return [];
  return [...("nomEntreprise" in v ? [v] : []), ...Object.values(v).flatMap(prestatairesDans)];
}

describe.skipIf(!actif)("champs publics d'un prestataire", () => {
  let serveur: Server;
  let base = "";
  let pro: { id: string; telephone: string };
  let client: { id: string; telephone: string };
  let prestataireId = "";
  let serviceId = "";
  let packageId = "";
  let creneaux: string[] = [];

  const session = (u: { id: string; telephone: string }, role: string) =>
    genererToken({ utilisateurId: u.id, telephone: u.telephone, role: role as never });
  const appel = async (chemin: string, token?: string, corps?: unknown) => {
    const r = await fetch(`${base}/api${chemin}`, {
      method: corps ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(corps ? { body: JSON.stringify(corps) } : {}),
    });
    const texte = await r.text();
    expect(r.status, `${chemin} : ${texte.slice(0, 200)}`).toBeLessThan(300);
    return { texte, donnees: JSON.parse(texte).donnees };
  };
  /** Rien de privé, et tout ce que les applications installées lisent */
  const verifier = ({ texte, donnees }: { texte: string; donnees: any }, minimum = 1) => {
    expect(texte).not.toContain(SECRET);
    expect(texte).not.toContain(pro.telephone);
    const trouves = prestatairesDans(donnees);
    expect(trouves.length).toBeGreaterThanOrEqual(minimum);
    for (const p of trouves) for (const cle of PRIVES) expect(p).not.toHaveProperty(cle);
    return trouves;
  };
  const complet = (p: any) => expect(Object.keys(p)).toEqual(expect.arrayContaining(PUBLICS));

  beforeAll(async () => {
    const creer = (role: string) =>
      prisma.utilisateur.create({ data: { telephone: numero(), nom: "Essai champs", telephoneVerifie: true, role, pinHash: SECRET } });
    pro = await creer("PRESTATAIRE");
    client = await creer("CLIENT");
    const p = await prisma.prestataire.create({
      data: {
        utilisateurId: pro.id, nomEntreprise: "Essai champs", categorie: "SANTE", ville: "Beni", quartier: "Centre",
        adresse: "1, avenue publique", description: "Essai", latitude: 0.5, longitude: 29.5,
        statut: "APPROUVE", activationConfirmeeLe: new Date(), kycStatut: "VALIDE",
        documentJustificatifUrl: SECRET, motifRejet: SECRET, pieceIdentiteType: "CNI", pieceIdentiteNumero: SECRET,
        pieceIdentiteRectoUrl: SECRET, pieceIdentiteVersoUrl: SECRET, selfieUrl: SECRET, rccm: SECRET, nif: SECRET,
        adresseLegale: SECRET, documentRccmUrl: SECRET, documentNifUrl: SECRET, attestationUrl: SECRET, kycMotifRejet: SECRET,
      },
    });
    prestataireId = p.id;
    const s = await prisma.serviceOffert.create({ data: { prestataireId, nom: "Essai service", prix: 1000 } });
    serviceId = s.id;
    const debut = Date.now() + 72 * H;
    for (const h of [0, 1, 2, 3, 7 * 24]) {
      const c = await prisma.creneau.create({
        data: { serviceId, debut: new Date(debut + h * H), fin: new Date(debut + (h + 0.5) * H), capaciteTotale: 5 },
      });
      creneaux.push(c.id);
    }
    const pack = await prisma.packageService.create({
      data: { prestataireId, nom: "Essai pack", prix: 900, services: { create: [{ serviceId }] } },
    });
    packageId = pack.id;
    serveur = app.listen(0);
    await new Promise((r) => serveur.once("listening", r));
    base = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { utilisateurId: { in: [pro?.id, client?.id].filter(Boolean) } } });
    if (prestataireId) await prisma.reservation.deleteMany({ where: { prestataireId } });
    await prisma.utilisateur.deleteMany({ where: { nom: "Essai champs" } });
    serveur?.close();
    await prisma.$disconnect();
  });

  it("garde les colonnes du dossier hors de la liste publique", () => {
    expect(PRIVES).toEqual(expect.arrayContaining([
      "pieceIdentiteType", "pieceIdentiteNumero", "pieceIdentiteRectoUrl", "pieceIdentiteVersoUrl", "selfieUrl",
      "rccm", "nif", "adresseLegale", "documentRccmUrl", "documentNifUrl", "attestationUrl", "documentJustificatifUrl",
      "motifRejet", "kycStatut", "kycMotifRejet", "kycRevuParId", "tauxCommissionPourcent",
    ]));
  });

  it("sans connexion : à proximité, fiche service, catalogue et packages", async () => {
    const proches = await appel("/prestataires/proches?latitude=0.5&longitude=29.5&rayonKm=5");
    const p = verifier(proches).find((x) => x.id === prestataireId);
    complet(p);
    expect(p.services).toHaveLength(1);

    const fiche = await appel(`/services/${serviceId}`);
    verifier(fiche);
    complet(fiche.donnees.prestataire);
    expect(fiche.donnees.prestataire.adresse).toBe("1, avenue publique");

    const pack = await appel(`/packages/${packageId}`);
    verifier(pack, 2);
    complet(pack.donnees.prestataire);
    verifier(await appel("/packages"));
    verifier(await appel("/services?ville=Beni"));
  });

  it("client connecté : réservation simple, modifiée, en série, par package, liste et détail", async () => {
    const t = session(client, "CLIENT");
    const creee = await appel("/reservations", t, { serviceId, creneauId: creneaux[0] });
    verifier(creee);
    complet(creee.donnees.prestataire);
    const reservationId = creee.donnees.id;

    const modifiee = await appel("/reservations/modifier", t, { reservationId, nouveauCreneauId: creneaux[1] });
    verifier(modifiee);
    complet(modifiee.donnees.prestataire);

    verifier(await appel("/reservations/recurrentes", t, { serviceId, creneauId: creneaux[0], nombreOccurrences: 2 }), 2);
    verifier(await appel("/packages/reserver", t, { packageId, items: [{ serviceId, creneauId: creneaux[2] }] }));
    verifier(await appel("/reservations/reproduire", t, { reservationId }));

    for (const x of verifier(await appel("/reservations/moi", t), 5)) complet(x);
    const detail = await appel(`/reservations/${reservationId}`, t);
    verifier(detail);
    complet(detail.donnees.prestataire);
    expect(detail.donnees.prestataire.utilisateurId).toBe(pro.id);
  });

  it("l'empreinte du PIN ne sort jamais, même vers son propriétaire", async () => {
    const r = await fetch(`${base}/api/auth/photo`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session(client, "CLIENT")}` },
      body: JSON.stringify({ photoUrl: "https://exemple.cd/p.jpg" }),
    });
    const { donnees } = (await r.json()) as { donnees: Record<string, unknown> };
    expect(donnees).toMatchObject({ id: client.id, photoUrl: "https://exemple.cd/p.jpg" });
    expect(donnees).not.toHaveProperty("bloqueJusquA");
    const reponse = app.get("json replacer") as (cle: string, valeur: unknown) => unknown;
    expect(JSON.stringify({ a: [{ pinHash: SECRET, nom: "x" }] }, reponse)).toBe('{"a":[{"nom":"x"}]}');
  });

  it("le prestataire voit toujours son propre dossier", async () => {
    const t = session(pro, "PRESTATAIRE");
    expect((await appel("/prestataires/moi", t)).donnees.kycStatut).toBe("VALIDE");
    expect((await appel("/prestataires/moi/kyc", t)).donnees.rccm).toBe(SECRET);
  });
});
