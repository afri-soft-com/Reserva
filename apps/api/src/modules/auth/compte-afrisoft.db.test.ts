/** Compte AfriSoft, avec un faux service central. Nécessite une base jetable : PIN_TEST_DB=1 + DATABASE_URL. */
import crypto from "node:crypto";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { telephoneSynthetiqueApple } from "./apple.service";
import { telephoneSynthetiqueGoogle } from "./google.service";

const actif = process.env.PIN_TEST_DB === "1";
const NOM = "Essai AfriSoft";
const H = 3_600_000;

describe.skipIf(!actif)("Compte AfriSoft", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-384" });
  let central: Server;
  let api: Server;
  let base = "";
  let etat: { sub: string; tel: string; verifie: boolean; audience: string; renouvellement: number; erreur: string; identites: Record<string, { userId: string }>; panneMe: boolean };

  const ecouter = async (s: Server) => {
    s.listen(0);
    await new Promise((r) => s.once("listening", r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };
  const appel = async (chemin: string, corps?: unknown, entetes: Record<string, string> = {}) => {
    const r = await fetch(`${base}${chemin}`, {
      method: corps ? "POST" : "GET",
      redirect: "manual",
      headers: { "Content-Type": "application/json", ...entetes },
      ...(corps ? { body: JSON.stringify(corps) } : {}),
    });
    const j = (await r.json().catch(() => ({}))) as { donnees?: any; erreur?: { code: string } };
    return { statut: r.status, d: j.donnees ?? {}, code: j.erreur?.code, lieu: r.headers.get("location") };
  };
  const connecter = (application = "client") =>
    appel("/api/auth/afrisoft", { code: "c", codeVerifier: "v".repeat(43), application });
  const session = async (token: string) =>
    (await appel("/interne/compte-afrisoft/session", undefined, { Authorization: `Bearer ${token}` })).statut;
  const compte = async (o: Record<string, unknown> = {}) =>
    prisma.utilisateur.create({
      data: { telephone: `+${etat.tel}`, nom: NOM, telephoneVerifie: true, pinHash: await bcrypt.hash("1234", 4), ...o },
    });
  const vieillir = (ms: number) =>
    prisma.compteAfrisoft.update({ where: { sub: etat.sub }, data: { controleLe: new Date(Date.now() - ms), essaiLe: null } });

  beforeAll(async () => {
    central = http.createServer((req, res) => {
      let corps = "";
      req.on("data", (d) => (corps += d));
      req.on("end", () => {
        const envoyer = (s: number, j: unknown) => res.writeHead(s, { "Content-Type": "application/json" }).end(JSON.stringify(j));
        if (req.url?.endsWith("/jwks")) return envoyer(200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k" }] });
        if (new URLSearchParams(corps).get("grant_type") === "refresh_token")
          return envoyer(etat.renouvellement, etat.renouvellement === 200 ? { refresh_token: "r2" } : { error: etat.erreur });
        if (req.url?.endsWith("/me"))
          return envoyer(etat.panneMe ? 503 : 200, { sub: etat.sub, identities: etat.identites });
        if (req.url?.endsWith("/sign-in-exp"))
          return envoyer(200, { socialConnectors: [{ target: "google" }, { target: "apple" }, { target: "autre" }] });
        const id_token = jwt.sign(
          { sub: etat.sub, phone_number: etat.tel, phone_number_verified: etat.verifie, name: NOM },
          privateKey,
          { algorithm: "ES384", keyid: "k", issuer: `${env.COMPTE_AFRISOFT_URL}/oidc`, audience: etat.audience, expiresIn: 600 }
        );
        envoyer(200, { access_token: "a1", id_token, refresh_token: "r1" });
      });
    });
    api = http.createServer(app);
    Object.assign(env, {
      COMPTE_AFRISOFT_URL: await ecouter(central),
      COMPTE_AFRISOFT_CLIENT_ID: "reserva",
      COMPTE_AFRISOFT_CLIENT_SECRET: "secret-essai",
      COMPTE_AFRISOFT_RETOUR_URL: "https://api.test/api/auth/afrisoft/retour",
    });
    base = await ecouter(api);
  });
  beforeEach(() => {
    const n = String(crypto.randomInt(1e7)).padStart(7, "0");
    etat = { sub: `essai-${n}`, tel: `24398${n}`, verifie: true, audience: "reserva", renouvellement: 200, erreur: "invalid_grant", identites: {}, panneMe: false };
  });
  afterAll(async () => {
    await prisma.compteAfrisoft.deleteMany({ where: { sub: { startsWith: "essai-" } } });
    await prisma.utilisateur.deleteMany({ where: { nom: NOM } });
    central.close();
    api.close();
    await prisma.$disconnect();
  });

  it("désactivé si un réglage manque", async () => {
    const secret = env.COMPTE_AFRISOFT_CLIENT_SECRET;
    Object.assign(env, { COMPTE_AFRISOFT_CLIENT_SECRET: "" });
    expect((await appel("/api/auth/afrisoft/config/client")).d).toEqual({ actif: false });
    expect((await connecter()).statut).toBe(404);
    Object.assign(env, { COMPTE_AFRISOFT_CLIENT_SECRET: secret });
    const c = await appel("/api/auth/afrisoft/config/pro");
    expect(c.d.retour).toMatch(/\/retour\/pro$/);
    expect(JSON.stringify(c.d)).not.toContain(secret);
    expect(c.d.moyens).toEqual(["telephone", "google", "apple"]);
    expect(c.d.scope).toContain("identities");
  });

  it("service central en panne : bouton éteint, l'ancienne connexion revient", async () => {
    const url = env.COMPTE_AFRISOFT_URL;
    Object.assign(env, { COMPTE_AFRISOFT_URL: "http://127.0.0.1:9" });
    expect((await appel("/api/auth/afrisoft/config/client")).d).toEqual({ actif: false });
    Object.assign(env, { COMPTE_AFRISOFT_URL: url });
    expect((await appel("/api/auth/afrisoft/config/client")).d.actif).toBe(true);
  });

  const google = () => `g-${etat.sub}`;
  const apple = () => `a-${etat.sub}`;

  it("nouvelle personne avec Google : l'ancien bouton Google retrouvera le même compte", async () => {
    etat.identites = { google: { userId: google() } };
    const { d } = await connecter();
    expect(await prisma.utilisateur.findUniqueOrThrow({ where: { googleId: google() } })).toMatchObject({
      id: d.utilisateur.id,
      telephone: `+${etat.tel}`,
    });
    etat.identites.apple = { userId: apple() };
    expect((await connecter()).d.utilisateur.id).toBe(d.utilisateur.id);
    expect((await prisma.utilisateur.findUniqueOrThrow({ where: { appleId: apple() } })).id).toBe(d.utilisateur.id);
  });

  it.each(["google", "apple"] as const)("ancien compte %s sans numéro : relié avec l'accord, sans PIN, et reçoit le vrai numéro", async (moyen) => {
    const id = moyen === "google" ? google() : apple();
    const fictif = moyen === "google" ? telephoneSynthetiqueGoogle(id) : telephoneSynthetiqueApple(id);
    const u = await compte({ telephone: fictif, [`${moyen}Id`]: id, pinHash: null });
    etat.identites = { [moyen]: { userId: id } };
    const r = await connecter();
    expect(r.d).toMatchObject({ liaisonRequise: true, pinDemande: false, telephone: `+${etat.tel}` });
    expect(r.d.token).toBeUndefined();
    expect((await appel("/api/auth/afrisoft/lier", { ticket: r.d.ticket })).statut).toBe(400);
    const l = await appel("/api/auth/afrisoft/lier", { ticket: r.d.ticket, accord: true });
    expect(l.d.utilisateur).toMatchObject({ id: u.id, telephone: `+${etat.tel}` });
    expect(await session(l.d.token)).toBe(204);
  });

  it("numéro seul : le PIN reste obligatoire", async () => {
    await compte();
    etat.identites = { google: { userId: google() } };
    const r = await connecter();
    expect(r.d.pinDemande).toBe(true);
    expect((await appel("/api/auth/afrisoft/lier", { ticket: r.d.ticket, accord: true })).statut).toBe(400);
    await appel("/api/auth/afrisoft/lier", { ticket: r.d.ticket, pin: "1234", accord: true });
    expect((await prisma.utilisateur.findUniqueOrThrow({ where: { telephone: `+${etat.tel}` } })).googleId).toBe(google());
  });

  it("un compte par numéro et un autre par Google : rien n'est réuni tout seul", async () => {
    await compte();
    await compte({ telephone: telephoneSynthetiqueGoogle(google()), googleId: google() });
    etat.identites = { google: { userId: google() } };
    expect((await connecter()).code).toBe("AFRISOFT_PLUSIEURS_COMPTES");
  });

  it("administrateur retrouvé par Google : refusé", async () => {
    await compte({ telephone: telephoneSynthetiqueGoogle(google()), googleId: google(), role: "ADMIN" });
    etat.identites = { google: { userId: google() } };
    expect((await connecter()).code).toBe("AFRISOFT_ADMIN");
  });

  it("identifiants illisibles : aucun compte créé ; une personne déjà reliée entre quand même", async () => {
    etat.panneMe = true;
    expect((await connecter()).code).toBe("AFRISOFT_INDISPONIBLE");
    expect(await prisma.utilisateur.count({ where: { telephone: `+${etat.tel}` } })).toBe(0);
    etat.panneMe = false;
    await connecter();
    etat.panneMe = true;
    expect((await connecter()).d.token).toBeTruthy();
  });

  it("nouvelle personne : compte créé, puis reconnue", async () => {
    const r = await connecter("pro");
    expect(r.d.utilisateur).toMatchObject({ telephone: `+${etat.tel}`, role: "PRESTATAIRE", telephoneVerifie: true });
    expect(r.d.pinRequis).toBe(true);
    expect((await connecter()).d.utilisateur.id).toBe(r.d.utilisateur.id);
    const lien = await prisma.compteAfrisoft.findUniqueOrThrow({ where: { sub: etat.sub } });
    expect(lien.jetonRenouvellement).not.toContain("r1");
  });

  it("PIN créé après la première connexion : la session reste contrôlée par le Compte AfriSoft", async () => {
    const { d } = await connecter();
    const r = await appel(
      "/api/auth/pin/definir",
      { telephone: `+${etat.tel}`, pin: "4821" },
      { Authorization: `Bearer ${d.token}` }
    );
    expect(r.statut).toBe(201);
    expect((jwt.decode(r.d.token) as jwt.JwtPayload).afs).toBe(etat.sub);
    expect(await session(r.d.token)).toBeLessThan(300);
    await prisma.compteAfrisoft.update({ where: { sub: etat.sub }, data: { retireLe: new Date(Date.now() + 2000) } });
    expect(await session(r.d.token)).toBe(401);
  });

  it("compte existant : lié seulement avec accord et bon PIN", async () => {
    const u = await compte();
    const r = await connecter();
    expect(r.d).toMatchObject({ liaisonRequise: true });
    expect(r.d.token).toBeUndefined();
    const { ticket } = r.d;
    expect((await appel("/api/auth/afrisoft/lier", { ticket, pin: "1234", accord: false })).statut).toBe(400);
    expect((await appel("/api/auth/afrisoft/lier", { ticket, pin: "9999", accord: true })).statut).toBe(401);
    expect((await appel("/api/auth/profil", undefined, { Authorization: `Bearer ${ticket}` })).statut).toBe(401);
    expect((await appel("/api/auth/afrisoft/lier", { ticket, pin: "1234", accord: true })).d.utilisateur.id).toBe(u.id);
    expect((await connecter()).d.token).toBeTruthy();
  });

  it.each([
    ["administrateur", { role: "ADMIN" }, "AFRISOFT_ADMIN"],
    ["compte bloqué", { bloqueJusquA: new Date("2099-01-01") }, "AFRISOFT_COMPTE_BLOQUE"],
    ["double vérification", { deuxFAActif: true }, "AFRISOFT_DOUBLE_VERIFICATION"],
    ["compte sans PIN", { pinHash: null }, "AFRISOFT_ASSISTANCE"],
  ])("refuse : %s", async (_nom, donnees, code) => {
    await compte(donnees);
    expect((await connecter()).code).toBe(code);
  });

  it("refuse un numéro non vérifié, ou un jeton destiné à une autre application", async () => {
    etat.verifie = false;
    expect((await connecter()).code).toBe("AFRISOFT_NUMERO_NON_VERIFIE");
    etat.audience = "autre-application";
    expect((await connecter()).code).toBe("AFRISOFT_JETON_INVALIDE");
  });

  it("le retour n'ouvre que l'application", async () => {
    const r = await appel("/api/auth/afrisoft/retour/client?code=c&state=s&suite=https://pirate.test");
    expect(r.lieu).toBe("com.reserva.client://afrisoft?code=c&state=s");
    expect((await appel("/api/auth/afrisoft/retour/autre?code=c")).statut).toBe(400);
  });

  it("accès retiré : la session se ferme, la suivante s'ouvre, l'ancienne reste fermée", async () => {
    const { token } = (await connecter()).d;
    expect(await session(token)).toBe(204);
    await new Promise((r) => setTimeout(r, 1100));
    await vieillir(H);
    etat.renouvellement = 400;
    await session(token);
    await new Promise((r) => setTimeout(r, 500));
    expect(await session(token)).toBe(401);
    etat.renouvellement = 200;
    expect(await session((await connecter()).d.token)).toBe(204);
    expect(await session(token)).toBe(401);
  });

  it("reconnexion avant le contrôle : la session du voleur est quand même fermée", async () => {
    const { token } = (await connecter()).d;
    await new Promise((r) => setTimeout(r, 1100));
    etat.renouvellement = 400;
    const nouvelle = (await connecter()).d.token;
    etat.renouvellement = 200;
    expect(await session(token)).toBe(401);
    expect(await session(nouvelle)).toBe(204);
  });

  it("panne : session gardée, 24 heures au plus ; un mauvais réglage n'est pas un retrait", async () => {
    const { token } = (await connecter()).d;
    etat.renouvellement = 503;
    await vieillir(H);
    expect(await session(token)).toBe(204);
    Object.assign(etat, { renouvellement: 401, erreur: "invalid_client" });
    await vieillir(2 * H);
    expect(await session(token)).toBe(204);
    await vieillir(25 * H);
    expect(await session(token)).toBe(401);
  });

  it("retour après plusieurs jours : des requêtes simultanées passent toutes", async () => {
    const { token } = (await connecter()).d;
    await vieillir(72 * H);
    expect(await Promise.all([session(token), session(token), session(token)])).toEqual([204, 204, 204]);
  });

  it("suppression du compte : le lien disparaît et la session se ferme", async () => {
    const { token } = (await connecter()).d;
    const r = await appel("/api/auth/compte/supprimer", { confirmation: "SUPPRIMER" }, { Authorization: `Bearer ${token}` });
    expect(r.statut).toBe(200);
    expect(await session(token)).toBe(401);
  });
});
