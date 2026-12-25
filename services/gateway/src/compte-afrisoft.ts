import crypto from "node:crypto";
import type { RequestHandler } from "express";

const DUREE_CACHE_MS = 60_000;
const TAILLE_CACHE = 10_000;

/**
 * Chaque service vérifie les sessions seul, sans base commune. Pour les sessions ouvertes par le
 * Compte AfriSoft, la passerelle demande donc au core si l'accès n'a pas été retiré.
 * Les autres sessions passent directement. Core injoignable : on laisse passer.
 */
export function controleCompteAfrisoft(coreUrl: string): RequestHandler {
  const valides = new Map<string, number>();

  return async (req, res, next) => {
    const autorisation = req.headers.authorization;
    if (!autorisation?.startsWith("Bearer ") || !vientDuCompteAfrisoft(autorisation.slice(7))) return next();

    const cle = crypto.createHash("sha256").update(autorisation).digest("base64");
    if ((valides.get(cle) ?? 0) > Date.now()) return next();
    try {
      const rep = await fetch(`${coreUrl}/interne/compte-afrisoft/session`, {
        headers: { Authorization: autorisation },
        signal: AbortSignal.timeout(12_000),
      });
      if (rep.status === 401) {
        valides.delete(cle);
        // La connexion reste possible même si l'application envoie encore l'ancienne session.
        if (req.path.startsWith("/api/auth/") && req.method === "POST") {
          delete req.headers.authorization;
          return next();
        }
        return res.status(401).json({
          succes: false,
          erreur: { code: "NON_AUTORISE", message: "Session expirée. Reconnectez-vous." },
        });
      }
      if (rep.ok) {
        if (valides.size >= TAILLE_CACHE) valides.clear();
        valides.set(cle, Date.now() + DUREE_CACHE_MS);
      }
    } catch (e) {
      console.error("[gateway] contrôle Compte AfriSoft", e instanceof Error ? e.message : e);
    }
    next();
  };
}

/** Lecture sans vérification : la signature est contrôlée par le core, puis par chaque service. */
function vientDuCompteAfrisoft(token: string): boolean {
  try {
    return Boolean(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")).afs);
  } catch {
    return false;
  }
}
