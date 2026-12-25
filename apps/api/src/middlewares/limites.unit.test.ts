import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { installerLimites } from "./limites";

let serveur: Server | undefined;
afterEach(() => void serveur?.close());

async function demarrer(max = { global: 6, connexion: 3, sms: 2 }) {
  const app = express();
  installerLimites(app, max);
  app.use((_req, res) => void res.sendStatus(200));
  serveur = http.createServer(app).listen(0, "127.0.0.1");
  await new Promise((r) => serveur!.once("listening", r));
  const base = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  return async (n: number, visiteur: string, chemin = "/api/auth/connexion", method = "POST") => {
    const statuts: number[] = [];
    for (let i = 0; i < n; i++)
      statuts.push((await fetch(base + chemin, { method, headers: { "X-Forwarded-For": visiteur } })).status);
    return statuts;
  };
}

describe("limites par visiteur", () => {
  it("un visiteur bloqué ne bloque pas les autres", async () => {
    const envoyer = await demarrer();
    expect(await envoyer(4, "41.243.0.1")).toEqual([200, 200, 200, 429]);
    expect(await envoyer(3, "41.243.0.2")).toEqual([200, 200, 200]);
  });

  it("inventer une adresse ne permet pas d'échapper à la limite", async () => {
    const envoyer = await demarrer();
    await envoyer(3, "41.243.0.1");
    expect(await envoyer(1, "9.9.9.9, 41.243.0.1")).toEqual([429]);
    expect(await envoyer(1, "9.9.9.9, 41.243.0.1, 172.18.0.6")).toEqual([429]);
  });

  it("les envois de SMS ont une limite plus basse", async () => {
    const envoyer = await demarrer({ global: 20, connexion: 10, sms: 2 });
    expect(await envoyer(3, "41.243.0.1", "/api/auth/inscription")).toEqual([200, 200, 429]);
    expect(await envoyer(1, "41.243.0.1")).toEqual([200]);
  });

  it("lire son profil ne compte que dans la limite générale", async () => {
    const envoyer = await demarrer();
    expect(await envoyer(7, "41.243.0.1", "/api/auth/profil", "GET")).toEqual([200, 200, 200, 200, 200, 200, 429]);
  });
});
