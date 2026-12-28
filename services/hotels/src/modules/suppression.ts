import type { Request, Response } from "express";
import { asyncHandler } from "@reserva/service-kit";
import { env } from "../config/env";
import { prisma } from "../config/prisma";

/**
 * Appelé par le core quand une personne supprime son Compte AfriSoft. Hors de /api : la passerelle n'y mène pas.
 * La note reste dans la moyenne de l'hôtel, sans nom ni commentaire. Un hôtel en vente bloque : des clients peuvent arriver.
 */
export const supprimerClient = asyncHandler(async (req: Request, res: Response) => {
  if (req.headers["x-service-secret"] !== env.SERVICE_SECRET) return void res.sendStatus(401);
  const { clientId, prestataireId, action } = req.body as { clientId?: unknown; prestataireId?: unknown; action?: unknown };
  if (typeof clientId !== "string" || !clientId || !["verifier", "supprimer"].includes(String(action))) {
    return void res.sendStatus(400);
  }
  // Hotel.prestataireId contient l'identifiant de l'utilisateur, ou du prestataire s'il a été saisi par l'administration.
  const aLui = { prestataireId: { in: [clientId, ...(typeof prestataireId === "string" ? [prestataireId] : [])] } };
  if (await prisma.hotel.count({ where: { ...aLui, actif: true } })) {
    return void res.json({ raison: "votre hôtel est encore en vente. Contactez l'assistance pour le retirer d'abord." });
  }
  if (action === "supprimer") {
    await prisma.hotel.updateMany({ where: aLui, data: { telephone: null } });
    await prisma.avisHotel.updateMany({
      where: { clientId },
      data: { clientId: null, auteurNom: "Ancien client", commentaire: null },
    });
  }
  res.json({ raison: null });
});
