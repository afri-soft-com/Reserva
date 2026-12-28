import type { Prestataire, Prisma } from "@prisma/client";

/**
 * Seuls champs d'un prestataire envoyés à une autre personne que lui-même ou l'administration.
 * Toute réponse publique ou destinée à un client passe par cette liste, jamais par `prestataire: true` :
 * une nouvelle colonne reste ainsi privée tant qu'on ne l'ajoute pas ici.
 * Les applications installées lisent ces champs (Prestataire.fromJson) : ne pas en retirer.
 */
export const CHAMPS_PUBLICS_PRESTATAIRE = {
  id: true,
  utilisateurId: true, // destinataire de la messagerie
  nomEntreprise: true,
  categorie: true,
  ville: true,
  quartier: true,
  adresse: true,
  description: true,
  latitude: true,
  longitude: true,
  statut: true,
  noteMoyenne: true,
  nombreAvis: true,
  scoreConfiance: true,
  badgeVerifieTerrain: true,
  tauxCompletionPourcent: true,
  delaiAnnulationGratuiteHeures: true,
  fraisAnnulationTardivePourcent: true,
  creeLe: true,
} as const satisfies Prisma.PrestataireSelect;

type ChampPublic = keyof typeof CHAMPS_PUBLICS_PRESTATAIRE;

/** Réduit une ligne complète, quand le service a d'abord besoin des autres champs pour ses contrôles */
export function prestatairePublic(prestataire: Prestataire): Pick<Prestataire, ChampPublic> {
  const cles = Object.keys(CHAMPS_PUBLICS_PRESTATAIRE) as ChampPublic[];
  return Object.fromEntries(cles.map((cle) => [cle, prestataire[cle]])) as Pick<Prestataire, ChampPublic>;
}
