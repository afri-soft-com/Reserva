import { z } from "zod";

/**
 * Numéro de téléphone congolais : accepte les formats locaux et internationaux.
 * Ex: 0991234567, 991234567, +243991234567, 243991234567
 * Préfixes opérateurs courants en RDC : 080-089 (Vodacom/Airtel/Orange...), 09x
 */
const REGEX_TELEPHONE_RDC = /^(\+?243|0)?[89]\d{8}$/;

export const schemaTelephone = z
  .string()
  .trim()
  .regex(REGEX_TELEPHONE_RDC, "Numéro de téléphone congolais invalide (ex: 0991234567)");

/** Hash SMS Retriever Android (11 car.) — calculé par l'app, sans permission READ_SMS. */
const schemaSmsAppHash = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9+/=_-]{11}$/, "Hash SMS app invalide")
  .optional();

export const schemaInscription = z.object({
  telephone: schemaTelephone,
  nom: z.string().trim().min(2, "Le nom doit contenir au moins 2 caractères").max(100),
  email: z.string().email("Adresse email invalide").optional().or(z.literal("")),
  langue: z.enum(["fr", "ln", "sw"]).default("fr"),
  codeParrainage: z.string().trim().min(3).max(20).optional(),
  /** Rôle demandé par l'app (Client vs RESERVA Pro). ADMIN interdit. */
  role: z.enum(["CLIENT", "PRESTATAIRE"]).default("CLIENT"),
  /** Hash SMS Retriever (autofill sans dialogue de permission). */
  smsAppHash: schemaSmsAppHash,
});
export type InscriptionInput = z.infer<typeof schemaInscription>;

export const schemaVerifierOtp = z.object({
  telephone: schemaTelephone,
  code: z
    .string()
    .length(6, "Le code OTP doit contenir 6 chiffres")
    .regex(/^\d{6}$/, "Le code OTP ne doit contenir que des chiffres"),
});
export type VerifierOtpInput = z.infer<typeof schemaVerifierOtp>;

export const schemaDefinirPin = z.object({
  telephone: schemaTelephone,
  pin: z
    .string()
    .length(4, "Le code PIN doit contenir 4 chiffres")
    .regex(/^\d{4}$/, "Le code PIN ne doit contenir que des chiffres"),
});
export type DefinirPinInput = z.infer<typeof schemaDefinirPin>;

export const schemaConnexionPin = z.object({
  telephone: schemaTelephone,
  pin: z.string().length(4).regex(/^\d{4}$/),
});
export type ConnexionPinInput = z.infer<typeof schemaConnexionPin>;

/** Connexion / inscription via Google ID token (vérifié côté serveur). */
export const schemaAuthGoogle = z.object({
  idToken: z.string().trim().min(20),
  role: z.enum(["CLIENT", "PRESTATAIRE"]).default("CLIENT"),
});
export type AuthGoogleInput = z.infer<typeof schemaAuthGoogle>;

/** Compte AfriSoft (voir docs/compte-afrisoft.md) */
export const schemaApplicationAfrisoft = z.object({ application: z.enum(["client", "pro"]) });
export const schemaAuthAfrisoft = schemaApplicationAfrisoft.extend({
  code: z.string().min(1).max(512),
  codeVerifier: z.string().min(43).max(128),
});
export const schemaLierAfrisoft = z.object({
  ticket: z.string().min(20).max(2000),
  /** Inutile si le compte est prouvé par Google ou Apple. */
  pin: z.string().regex(/^\d{4}$/, "Le code PIN doit contenir 4 chiffres").optional(),
  accord: z.literal(true),
});

/** Connexion Google console admin — aucun auto-compte, ADMIN existant uniquement */
export const schemaAuthGoogleAdmin = z.object({
  idToken: z.string().trim().min(20),
});
export type AuthGoogleAdminInput = z.infer<typeof schemaAuthGoogleAdmin>;

/** Connexion / inscription via Apple identity token (guideline App Store 4.8). */
export const schemaAuthApple = z.object({
  identityToken: z.string().trim().min(20),
  /** Nom fourni par Apple uniquement à la 1ʳᵉ autorisation (optionnel). */
  nom: z.string().trim().min(1).max(100).optional(),
  role: z.enum(["CLIENT", "PRESTATAIRE"]).default("CLIENT"),
});
export type AuthAppleInput = z.infer<typeof schemaAuthApple>;

/** Suppression définitive du compte (App Store 5.1.1). */
export const schemaSupprimerCompte = z.object({
  confirmation: z.literal("SUPPRIMER"),
});
export type SupprimerCompteInput = z.infer<typeof schemaSupprimerCompte>;

export const schemaPhotoProfil = z.object({
  photoUrl: z.string().url("URL de photo invalide").or(z.string().startsWith("data:image")),
});
export type PhotoProfilInput = z.infer<typeof schemaPhotoProfil>;

export const schemaDefinir2FA = z.object({
  actif: z.boolean(),
});
export type Definir2FAInput = z.infer<typeof schemaDefinir2FA>;

export const schemaVerifier2FA = z.object({
  telephone: z.string(),
  code: z.string().length(6),
});
export type Verifier2FAInput = z.infer<typeof schemaVerifier2FA>;

export const schemaDemandeRenvoiOtp = z.object({
  telephone: schemaTelephone,
  smsAppHash: schemaSmsAppHash,
});
export type DemandeRenvoiOtpInput = z.infer<typeof schemaDemandeRenvoiOtp>;

export const schemaDemandeReinitialisationPin = z.object({
  telephone: schemaTelephone,
  smsAppHash: schemaSmsAppHash,
});
export type DemandeReinitialisationPinInput = z.infer<typeof schemaDemandeReinitialisationPin>;

export const schemaReinitialiserPin = z.object({
  telephone: schemaTelephone,
  code: z
    .string()
    .length(6, "Le code OTP doit contenir 6 chiffres")
    .regex(/^\d{6}$/, "Le code OTP ne doit contenir que des chiffres"),
  nouveauPin: z
    .string()
    .length(4, "Le code PIN doit contenir 4 chiffres")
    .regex(/^\d{4}$/, "Le code PIN ne doit contenir que des chiffres"),
});
export type ReinitialiserPinInput = z.infer<typeof schemaReinitialiserPin>;
