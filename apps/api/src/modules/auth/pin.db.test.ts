/**
 * Création du PIN : jamais sans preuve (code SMS validé, ou session de ce même compte).
 * Nécessite une base Postgres jetable : PIN_TEST_DB=1 + DATABASE_URL.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../../app";
import { prisma } from "../../config/prisma";
import { genererToken } from "../../middlewares/auth";

const actif = process.env.PIN_TEST_DB === "1";
const numero = () => `+24399${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const creer = (o: Record<string, unknown> = {}) =>
  prisma.utilisateur.create({ data: { telephone: numero(), nom: "Essai PIN", telephoneVerifie: true, ...o } });

describe.skipIf(!actif)("création du PIN", () => {
  let serveur: Server;
  let base = "";
  const appel = async (chemin: string, corps: unknown, token?: string) => {
    const r = await fetch(`${base}/api/auth${chemin}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(corps),
    });
    const j = (await r.json()) as { donnees?: any; data?: any; erreur?: { message: string } };
    return { statut: r.status, donnees: j.donnees ?? j.data ?? {}, message: j.erreur?.message ?? "" };
  };
  const session = (u: { id: string; telephone: string }) =>
    genererToken({ utilisateurId: u.id, telephone: u.telephone, role: "CLIENT" as never });

  beforeAll(async () => {
    serveur = app.listen(0);
    await new Promise((r) => serveur.once("listening", r));
    base = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await prisma.utilisateur.deleteMany({ where: { nom: "Essai PIN" } });
    serveur.close();
    await prisma.$disconnect();
  });

  it("refuse de remplacer le PIN d'un compte existant, admin compris", async () => {
    for (const role of ["CLIENT", "ADMIN"]) {
      const u = await creer({ pinHash: "ancien", role });
      const r = await appel("/pin/definir", { telephone: u.telephone, pin: "9999" });
      expect(r.statut).toBeGreaterThanOrEqual(400);
      expect(r.donnees.token).toBeUndefined();
      expect((await prisma.utilisateur.findUnique({ where: { id: u.id } }))?.pinHash).toBe("ancien");
    }
  });

  it("refuse un compte sans PIN si rien ne prouve que c'est la bonne personne", async () => {
    const u = await creer();
    const autre = await creer();
    expect((await appel("/pin/definir", { telephone: u.telephone, pin: "9999" })).donnees.token).toBeUndefined();
    expect((await appel("/pin/definir", { telephone: u.telephone, pin: "9999" }, session(autre))).donnees.token).toBeUndefined();
  });

  it("accepte la session de ce compte (Google, Apple), une seule fois", async () => {
    const u = await creer();
    expect((await appel("/pin/definir", { telephone: u.telephone, pin: "1234" }, session(u))).donnees.token).toBeTruthy();
    expect((await appel("/pin/definir", { telephone: u.telephone, pin: "9999" }, session(u))).statut).toBe(400);
  });

  it("inscription : le code SMS validé donne droit à un seul PIN", async () => {
    const telephone = numero();
    await appel("/inscription", { telephone, nom: "Essai PIN" });
    const otp = await prisma.otp.findFirstOrThrow({ where: { utilisateur: { telephone } } });
    expect((await appel("/pin/definir", { telephone, pin: "1234" })).donnees.token).toBeUndefined();
    expect((await appel("/otp/verifier", { telephone, code: otp.code })).statut).toBe(200);
    expect((await appel("/pin/definir", { telephone, pin: "1234" })).donnees.token).toBeTruthy();
    expect((await appel("/connexion", { telephone, pin: "1234" })).donnees.token).toBeTruthy();
    expect((await appel("/pin/definir", { telephone, pin: "9999" })).donnees.token).toBeUndefined();
  });

  it("une validation trop ancienne ne suffit plus", async () => {
    const u = await creer();
    await prisma.otp.create({
      data: { utilisateurId: u.id, code: "1", purpose: "PIN_AUTORISE", utilise: true, expireLe: new Date(), creeLe: new Date(Date.now() - 3_600_000) },
    });
    expect((await appel("/pin/definir", { telephone: u.telephone, pin: "9999" })).donnees.token).toBeUndefined();
  });

  it("numéro vérifié sans PIN : un nouveau code SMS est exigé", async () => {
    const u = await creer();
    const r = await appel("/inscription", { telephone: u.telephone, nom: "Essai PIN" });
    expect(r.donnees.pinRequis).toBeUndefined();
    expect(await prisma.otp.count({ where: { utilisateurId: u.id, purpose: "INSCRIPTION" } })).toBe(1);
  });
});
