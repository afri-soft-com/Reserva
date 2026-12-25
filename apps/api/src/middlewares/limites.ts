import type { Express } from "express";
import rateLimit from "express-rate-limit";

const FENETRE_MS = 15 * 60 * 1000;

/** Routes qui font partir un SMS payant */
const ROUTES_SMS = [
  "/api/auth/inscription",
  "/api/auth/otp/renvoyer",
  "/api/auth/pin/reinitialiser/demander",
  "/api/auth/telephone/demander",
];

/**
 * Limites par visiteur, sur 15 minutes.
 *
 * Les demandes arrivent par Caddy puis la passerelle, sur le réseau privé du serveur. On ne fait
 * confiance qu'aux relais privés : req.ip est alors l'adresse vue par Caddy, impossible à imiter.
 *
 * Les opérateurs mobiles en RDC font passer beaucoup d'abonnés par une même adresse : ces limites
 * restent donc larges. Chaque compte a en plus ses propres limites (PIN bloqué, codes SMS).
 */
export function installerLimites(app: Express, max = { global: 1200, connexion: 60, sms: 20 }) {
  app.set("trust proxy", ["loopback", "linklocal", "uniquelocal"]);

  const limite = (limit: number, code: string, message: string) =>
    rateLimit({
      windowMs: FENETRE_MS,
      limit,
      standardHeaders: true,
      legacyHeaders: false,
      // Lire son profil n'est pas une tentative de connexion
      skip: (req) => code === "TROP_DE_TENTATIVES" && req.method === "GET",
      message: { succes: false, erreur: { code, message } },
    });

  app.use(limite(max.global, "TROP_DE_REQUETES", "Trop de requêtes. Veuillez réessayer plus tard."));
  const tentatives = "Trop de tentatives. Veuillez réessayer plus tard.";
  app.use("/api/auth", limite(max.connexion, "TROP_DE_TENTATIVES", tentatives));
  app.use(ROUTES_SMS, limite(max.sms, "TROP_DE_TENTATIVES", tentatives));
}
