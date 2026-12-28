import type { Request, Response } from "express";
import { asyncHandler } from "@reserva/service-kit";
import { env } from "../config/env";
import { prisma } from "../config/prisma";

/**
 * Appelé par le core quand une personne supprime son Compte AfriSoft. Hors de /api : la passerelle n'y mène pas.
 * Séjours, billets et paiements restent (comptabilité), sans texte libre.
 */
export const supprimerClient = asyncHandler(async (req: Request, res: Response) => {
  if (req.headers["x-service-secret"] !== env.SERVICE_SECRET) return void res.sendStatus(401);
  const { clientId, action } = req.body as { clientId?: unknown; action?: unknown };
  if (typeof clientId !== "string" || !clientId || !["verifier", "supprimer"].includes(String(action))) {
    return void res.sendStatus(400);
  }

  const maintenant = new Date();
  // Date UTC : jamais en avance sur celle de la RDC, donc jamais de voyage du jour oublié.
  const jour = maintenant.toISOString().slice(0, 10);
  const enAttente = { statut: "HOLD", OR: [{ expireLe: { gt: maintenant } }, { montantPaye: { gt: 0 } }] };
  const [sejours, billets] = await Promise.all([
    prisma.sejourHotel.count({ where: { clientId, OR: [enAttente, { statut: "CONFIRME", depart: { gte: jour } }] } }),
    prisma.billetTransport.count({ where: { clientId, OR: [enAttente, { statut: "CONFIRME", dateDepart: { gte: jour } }] } }),
  ]);
  if (sejours || billets) {
    return void res.json({
      raison: sejours
        ? "un séjour à l'hôtel est en cours ou à venir. Terminez-le ou annulez-le d'abord."
        : "un billet de transport est encore valable. Utilisez-le ou annulez-le d'abord.",
    });
  }
  if (action === "supprimer") {
    await prisma.$transaction([
      prisma.sejourHotel.updateMany({ where: { clientId }, data: { notes: null } }),
      prisma.billetTransport.updateMany({ where: { clientId }, data: { notes: null } }),
    ]);
  }
  res.json({ raison: null });
});
