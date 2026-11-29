import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  ligne: { upsert: vi.fn() },
  operateur: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  trajet: { create: vi.fn(), createMany: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
}));
vi.mock("../config/prisma", () => ({ prisma }));

import {
  creerTrajetAdmin,
  creerTrajetsRecurrentsAdmin,
  datesRecurrence,
  modifierTrajetAdmin,
  retirerTrajetAdmin,
} from "./transport.service";

const saisie = {
  origine: "Kinshasa",
  destination: "Matadi",
  dateDepart: "2026-12-15",
  heureDepart: "07:30",
  dureeMinutes: 360,
  prix: 25000,
  placesTotales: 40,
  operateurNom: "Trans-Congo",
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.ligne.upsert.mockResolvedValue({ id: "ligne-1" });
  prisma.operateur.findFirst.mockResolvedValue({ id: "op-1", actif: true });
  prisma.trajet.create.mockImplementation(async ({ data }) => ({ id: "trajet-1", ...data }));
  prisma.trajet.update.mockImplementation(async ({ data }) => ({ id: "trajet-1", ...data }));
});

describe("creerTrajetAdmin", () => {
  it("crée le trajet avec la ligne et l'opérateur trouvés", async () => {
    const trajet = await creerTrajetAdmin(saisie);
    expect(trajet).toMatchObject({ ligneId: "ligne-1", operateurId: "op-1", placesTotales: 40, confort: "STANDARD" });
  });

  it.each([
    ["une date impossible", { dateDepart: "2026-02-31" }],
    ["une heure hors limites", { heureDepart: "24:10" }],
    ["une origine égale à la destination", { destination: "kinshasa" }],
    ["un prix nul", { prix: 0 }],
    ["trop de places", { placesTotales: 81 }],
    ["une durée trop courte", { dureeMinutes: 5 }],
    ["un opérateur manquant", { operateurNom: "  " }],
  ])("refuse %s", async (_cas, champ) => {
    await expect(creerTrajetAdmin({ ...saisie, ...champ })).rejects.toThrow();
    expect(prisma.trajet.create).not.toHaveBeenCalled();
  });
});

describe("modifierTrajetAdmin", () => {
  beforeEach(() => {
    prisma.trajet.findUnique.mockResolvedValue({
      id: "trajet-1",
      placesVendues: 10,
      placesReservees: 5,
      ligne: { origine: "Kinshasa", destination: "Matadi" },
    });
  });

  it("refuse moins de places que celles déjà prises", async () => {
    await expect(modifierTrajetAdmin("trajet-1", { placesTotales: 12 })).rejects.toThrow(/places déjà prises/);
  });

  it("accepte un nombre de places couvrant les places prises", async () => {
    const trajet = await modifierTrajetAdmin("trajet-1", { placesTotales: 15 });
    expect(trajet).toMatchObject({ placesTotales: 15 });
  });

  it("signale un trajet introuvable", async () => {
    prisma.trajet.findUnique.mockResolvedValue(null);
    await expect(modifierTrajetAdmin("inconnu", { prix: 1000 })).rejects.toThrow(/introuvable/);
  });
});

describe("retirerTrajetAdmin", () => {
  it("désactive un trajet qui a des places vendues, sans le supprimer", async () => {
    prisma.trajet.findUnique.mockResolvedValue({ id: "trajet-1", placesVendues: 2, placesReservees: 0 });
    await retirerTrajetAdmin("trajet-1");
    expect(prisma.trajet.update).toHaveBeenCalledWith(expect.objectContaining({ data: { actif: false } }));
    expect(prisma.trajet.delete).not.toHaveBeenCalled();
  });

  it("supprime un trajet sans aucune place prise", async () => {
    prisma.trajet.findUnique.mockResolvedValue({ id: "trajet-1", placesVendues: 0, placesReservees: 0 });
    await expect(retirerTrajetAdmin("trajet-1")).resolves.toEqual({ supprime: true, id: "trajet-1" });
    expect(prisma.trajet.delete).toHaveBeenCalled();
  });
});

describe("datesRecurrence", () => {
  it("garde seulement les jours demandés, bornes incluses", () => {
    // 2026-12-14 est un lundi
    expect(datesRecurrence("2026-12-14", "2026-12-20", [1, 3, 5])).toEqual(["2026-12-14", "2026-12-16", "2026-12-18"]);
    expect(datesRecurrence("2026-12-14", "2026-12-20", [0])).toEqual(["2026-12-20"]);
  });

  it("traverse les fins de mois et d'année", () => {
    const dates = datesRecurrence("2026-12-30", "2027-01-02", [0, 1, 2, 3, 4, 5, 6]);
    expect(dates).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("refuse une saisie incohérente", () => {
    expect(() => datesRecurrence("2026-12-14", "2026-12-20", [])).toThrow(/au moins un jour/);
    expect(() => datesRecurrence("2026-12-14", "2026-12-10", [1])).toThrow(/fin/);
    expect(() => datesRecurrence("2026-12-14", "2026-02-31", [1])).toThrow(/fin invalide/);
    expect(() => datesRecurrence("2026-01-01", "2026-12-31", [1])).toThrow(/180/);
  });
});

describe("creerTrajetsRecurrentsAdmin", () => {
  it("crée un départ par jour choisi et ignore ceux déjà programmés", async () => {
    prisma.trajet.findMany.mockResolvedValue([{ dateDepart: "2026-12-16" }]);
    const r = await creerTrajetsRecurrentsAdmin({ ...saisie, dateDepart: "2026-12-14", dateFin: "2026-12-20", joursSemaine: [1, 3, 5] });
    expect(r).toEqual({ crees: 2, dejaProgrammes: 1, premier: "2026-12-14", dernier: "2026-12-18" });
    const { data } = prisma.trajet.createMany.mock.calls[0][0];
    expect(data.map((t: { dateDepart: string }) => t.dateDepart)).toEqual(["2026-12-14", "2026-12-18"]);
    expect(data[0]).toMatchObject({ ligneId: "ligne-1", operateurId: "op-1", heureDepart: "07:30", prix: 25000, placesTotales: 40, confort: "STANDARD" });
    expect(prisma.trajet.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ heureDepart: "07:30", dateDepart: { in: ["2026-12-14", "2026-12-16", "2026-12-18"] } }) }),
    );
  });

  it("ne crée rien si tout est déjà programmé", async () => {
    prisma.trajet.findMany.mockResolvedValue([{ dateDepart: "2026-12-14" }]);
    const r = await creerTrajetsRecurrentsAdmin({ ...saisie, dateDepart: "2026-12-14", dateFin: "2026-12-14", joursSemaine: [1] });
    expect(r.crees).toBe(0);
    expect(prisma.trajet.createMany).not.toHaveBeenCalled();
  });

  it("valide le trajet avant de chercher les dates", async () => {
    await expect(
      creerTrajetsRecurrentsAdmin({ ...saisie, prix: 0, dateDepart: "2026-12-14", dateFin: "2026-12-20", joursSemaine: [1] }),
    ).rejects.toThrow(/Prix/);
    expect(prisma.trajet.createMany).not.toHaveBeenCalled();
  });
});
