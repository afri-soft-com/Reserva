import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import path from "path";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { swaggerSpec } from "./config/swagger";
import { routesApi } from "./routes";
import { gestionnaireErreurs } from "./middlewares/erreurs";
import { fluxLogsJson, formatLogsJson } from "./utils/logger";
import { prisma } from "./config/prisma";
import { authentifier } from "./middlewares/auth";
import { sessionAutorisee } from "./modules/auth/compte-afrisoft.service";

export const app = express();

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", "cdn.jsdelivr.net"],
        imgSrc: ["'self'", "data:", "blob:", "cdn.jsdelivr.net"],
        connectSrc: ["'self'", env.WEB_URL],
        fontSrc: ["'self'", "cdn.jsdelivr.net", "fonts.gstatic.com"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);
app.use(
  cors({
    origin: [env.WEB_URL, "http://localhost:3001", "http://127.0.0.1:3001"],
    credentials: true,
  })
);
app.use(
  express.json({
    limit: "2mb",
    verify: (req, _res, buf) => {
      // Corps brut requis pour vérifier le HMAC des webhooks AfriSoft
      const url = (req as { originalUrl?: string; url?: string }).originalUrl || req.url || "";
      if (url.includes("/webhooks/afrisoft")) {
        (req as { rawBody?: string }).rawBody = buf?.length ? buf.toString("utf8") : "";
      }
    },
  })
);
app.use(express.urlencoded({ extended: true }));
app.use(morgan(env.NODE_ENV === "development" ? "dev" : "combined"));
app.use(morgan(formatLogsJson, { stream: fluxLogsJson }));

// Appelé par la passerelle, avant les limites par adresse : toutes ses demandes viennent de la même.
app.get("/interne/compte-afrisoft/session", authentifier, (req, res, next) => {
  sessionAutorisee(req.utilisateur!)
    .then((ok) => res.sendStatus(ok ? 204 : 401))
    .catch(next);
});

const limiteurGlobal = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { succes: false, erreur: { code: "TROP_DE_REQUETES", message: "Trop de requêtes. Veuillez réessayer plus tard." } },
});
app.use(limiteurGlobal);

const limiteurAuth = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === "development" ? 100 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { succes: false, erreur: { code: "TROP_DE_TENTATIVES", message: "Trop de tentatives. Veuillez réessayer plus tard." } },
});
app.use("/api/auth", limiteurAuth);

app.get("/api/sante", async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    let redis: "ok" | "absent" | "erreur" = "absent";
    try {
      const { redisPing } = await import("@reserva/service-kit");
      redis = await redisPing();
    } catch {
      redis = env.REDIS_URL ? "erreur" : "absent";
    }
    const ok = redis !== "erreur";
    res.status(ok ? 200 : 503).json({
      statut: ok ? "operationnel" : "degrade",
      base: "ok",
      redis,
      modeSms: env.MODE_SMS,
      hubSms: env.AFRISOFT_SMS_HUB_URL ? "configure" : "absent",
      horodatage: new Date().toISOString(),
      environnement: env.NODE_ENV,
    });
  } catch {
    res.status(503).json({
      statut: "indisponible",
      base: "erreur",
      horodatage: new Date().toISOString(),
    });
  }
});

app.get("/api-docs.json", (_req: Request, res: Response) => {
  res.json(swaggerSpec);
});
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec, { explorer: true }));

app.use("/uploads", express.static(path.join(__dirname, "../uploads")));

app.use("/api", routesApi);

app.use((req: Request, res: Response) => {
  res.status(404).json({ succes: false, erreur: { code: "ROUTE_NON_TROUVEE", message: `Route non trouvée : ${req.method} ${req.path}` } });
});

app.use(gestionnaireErreurs);
