import bcrypt from "bcryptjs";
import { prisma } from "../../config/prisma";
import { genererToken, type PayloadToken } from "../../middlewares/auth";
import { envoyerOtpSms } from "../notifications/sms.adapter";
import { ErreurValidation, ErreurNonTrouve, ErreurNonAutorise } from "../../utils/erreurs";
import {
  genererOtp,
  normaliserTelephone,
  InscriptionInput,
  VerifierOtpInput,
  ConnexionPinInput,
  DefinirPinInput,
  AuthGoogleInput,
  AuthAppleInput,
  DUREE_VALIDITE_OTP_MINUTES,
  TENTATIVES_MAX_OTP,
  TENTATIVES_MAX_PIN,
  DUREE_BLOCAGE_PIN_MINUTES,
  RoleUtilisateur,
} from "@reserva/shared";
import { telephoneSynthetiqueGoogle, verifierIdTokenGoogle } from "./google.service";
import { telephoneSynthetiqueApple, verifierIdentityTokenApple } from "./apple.service";
import { estProduction } from "../../config/env";

/** Après validation du code SMS d'inscription, délai pour choisir son PIN. */
const DUREE_CREATION_PIN_MINUTES = 30;

type OtpPurpose = "INSCRIPTION" | "RESET_PIN" | "DEUX_FA" | "CHANGEMENT_TELEPHONE";

function reponseOtpPublic(envoi: { smsEnvoye: boolean; codeOtp?: string }) {
  // Jamais renvoyer le code OTP aux clients en production (même si SMS hub en panne)
  if (estProduction || !envoi.codeOtp) {
    return { smsEnvoye: envoi.smsEnvoye };
  }
  return { smsEnvoye: envoi.smsEnvoye, codeOtp: envoi.codeOtp };
}

/** Étape 1 de l'inscription : crée le compte (non vérifié) et envoie un OTP par SMS */
export async function demarrerInscription(input: InscriptionInput) {
  const telephone = normaliserTelephone(input.telephone);

  const utilisateurExistant = await prisma.utilisateur.findUnique({ where: { telephone } });
  if (utilisateurExistant) {
    // Compte avec PIN → connexion PIN. Sans PIN, même vérifié : nouveau code SMS avant d'en créer un.
    if (utilisateurExistant.telephoneVerifie && utilisateurExistant.pinHash) {
      throw new ErreurValidation(
        "Ce numéro est déjà inscrit. Connectez-vous avec votre PIN, ou utilisez « PIN oublié »."
      );
    }
    // Inscription inachevée (ex. SMS OTP a échoué après création en base) → renvoyer l'OTP
    if (!utilisateurExistant.telephoneVerifie && input.nom?.trim() && input.nom.trim() !== utilisateurExistant.nom) {
      await prisma.utilisateur.update({
        where: { id: utilisateurExistant.id },
        data: { nom: input.nom.trim() },
      });
    }
    const envoi = await genererEtEnvoyerOtp(utilisateurExistant.id, telephone, input.smsAppHash, {
      purpose: "INSCRIPTION",
    });
    return {
      utilisateurId: utilisateurExistant.id,
      telephone,
      reprise: true,
      ...reponseOtpPublic(envoi),
    };
  }

  // Parrainage : rattache le nouveau compte au parrain si le code est valide
  let parraineParId: string | null = null;
  if (input.codeParrainage) {
    const code = input.codeParrainage.trim().toUpperCase();
    const parrain = await prisma.utilisateur.findUnique({ where: { codeParrainage: code } });
    if (!parrain) {
      throw new ErreurValidation("Code de parrainage invalide");
    }
    parraineParId = parrain.id;
  }

  const role = input.role === "PRESTATAIRE" ? "PRESTATAIRE" : "CLIENT";

  const utilisateur = await prisma.utilisateur.create({
    data: {
      telephone,
      nom: input.nom,
      email: input.email || null,
      langue: input.langue,
      role,
      telephoneVerifie: false,
      codeParrainage: genererCodeParrainage(input.nom),
      parraineParId,
    },
  });

  // App Pro : fiche prestataire brouillon (validation admin)
  if (role === "PRESTATAIRE") {
    await prisma.prestataire.create({
      data: {
        utilisateurId: utilisateur.id,
        nomEntreprise: input.nom,
        categorie: "HOTELLERIE",
        ville: "À compléter",
        quartier: "À compléter",
        description: "Profil prestataire — à compléter après validation.",
        statut: "EN_ATTENTE_VALIDATION",
      },
    });
  }

  const envoi = await genererEtEnvoyerOtp(utilisateur.id, telephone, input.smsAppHash, {
    purpose: "INSCRIPTION",
  });

  return {
    utilisateurId: utilisateur.id,
    telephone,
    ...reponseOtpPublic(envoi),
  };
}

/** Génère un code de parrainage unique à partir du nom, ex: RESV-AGUY-4821 */
function genererCodeParrainage(nom: string): string {
  const prefixe = nom
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 4)
    .toUpperCase() || "USER";
  const numero = Math.floor(1000 + Math.random() * 9000);
  return `RESV-${prefixe}-${numero}`;
}

/** Crédite le parrain en points de fidélité lorsqu'un filleul active son compte (une seule fois) */
async function crediterParrainage(parrainId: string, filleulId: string): Promise<void> {
  const dejaCredite = await prisma.pointTransaction.findFirst({
    where: { utilisateurId: parrainId, description: `Parrainage de ${filleulId}` },
  });
  if (dejaCredite) return;

  const { obtenirConfigTarif } = await import("../economie/economie.service");
  const config = await obtenirConfigTarif();
  const POINTS_PARRAINAGE = config.pointsParrainage;

  const gains = await prisma.pointTransaction.aggregate({
    where: { utilisateurId: parrainId, type: "GAIN" },
    _sum: { montantPoints: true },
  });
  const depenses = await prisma.pointTransaction.aggregate({
    where: { utilisateurId: parrainId, type: "DEPENSE" },
    _sum: { montantPoints: true },
  });
  const solde = (gains._sum.montantPoints ?? 0) - (depenses._sum.montantPoints ?? 0);

  await prisma.pointTransaction.create({
    data: {
      utilisateurId: parrainId,
      type: "GAIN",
      montantPoints: POINTS_PARRAINAGE,
      soldeApres: solde + POINTS_PARRAINAGE,
      description: `Parrainage de ${filleulId}`,
    },
  });

  await prisma.notification.create({
    data: {
      utilisateurId: parrainId,
      titre: "Points de parrainage",
      message: `Vous avez gagné ${POINTS_PARRAINAGE} points ! Une personne s'est inscrite avec votre code de parrainage.`,
      type: "SYSTEME",
    },
  });
}

/** Génère un nouvel OTP scopé par purpose, l'enregistre et l'envoie par SMS. */
async function genererEtEnvoyerOtp(
  utilisateurId: string,
  telephone: string,
  smsAppHash?: string | null,
  opts: { purpose: OtpPurpose; telephoneCible?: string | null } = { purpose: "INSCRIPTION" }
): Promise<{ smsEnvoye: boolean; codeOtp?: string }> {
  const purpose = opts.purpose;
  const telephoneCible = opts.telephoneCible ?? null;

  const recent = await prisma.otp.findFirst({
    where: { utilisateurId, purpose, creeLe: { gte: new Date(Date.now() - 60_000) } },
    orderBy: { creeLe: "desc" },
  });
  if (recent) {
    throw new ErreurValidation("Veuillez patienter 60 secondes avant de renvoyer un SMS.");
  }

  const depuis = new Date(Date.now() - 15 * 60_000);
  const count = await prisma.otp.count({ where: { utilisateurId, creeLe: { gte: depuis } } });
  if (count >= 5) {
    throw new ErreurValidation("Trop de SMS envoyés. Réessayez dans 15 minutes.");
  }

  // Invalide les OTP non utilisés du même purpose (évite collision / réutilisation croisée)
  await prisma.otp.updateMany({
    where: { utilisateurId, purpose, utilise: false },
    data: { utilise: true },
  });

  const code = genererOtp();
  const expireLe = new Date(Date.now() + DUREE_VALIDITE_OTP_MINUTES * 60 * 1000);

  const otp = await prisma.otp.create({
    data: { utilisateurId, code, expireLe, purpose, telephoneCible },
  });

  try {
    await envoyerOtpSms(telephone, code, smsAppHash);
    return { smsEnvoye: true };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    console.error("[OTP SMS] échec envoi", telephone, detail);
    const providerDown =
      /MOVA_|SerdiPay|Hub SMS\s*[45]\d\d|DreamDigital|error occor/i.test(detail);
    if (providerDown) {
      // Mode dégradé local : code loggé serveur ; jamais renvoyé en prod (voir reponseOtpPublic)
      console.error(`[OTP CODE] telephone=${telephone} purpose=${purpose} code=${code} otpId=${otp.id}`);
      return { smsEnvoye: false, codeOtp: code };
    }
    await prisma.otp.delete({ where: { id: otp.id } }).catch(() => undefined);
    throw new ErreurValidation(
      "Impossible d'envoyer le SMS de vérification pour le moment. Vérifiez le numéro et réessayez dans une minute."
    );
  }
}

/** Consomme un OTP pour un purpose donné (et téléphone cible optionnel). */
async function verifierEtConsommerOtp(
  utilisateurId: string,
  code: string,
  purpose: OtpPurpose,
  telephoneCible?: string | null
) {
  const where: Record<string, unknown> = { utilisateurId, utilise: false, purpose };
  if (telephoneCible) where.telephoneCible = telephoneCible;

  const otp = await prisma.otp.findFirst({
    where,
    orderBy: { creeLe: "desc" },
  });

  if (!otp) {
    throw new ErreurValidation("Aucun code de vérification en attente. Demandez un nouveau code.");
  }
  if (otp.tentatives >= TENTATIVES_MAX_OTP) {
    throw new ErreurValidation("Nombre maximal de tentatives atteint. Demandez un nouveau code.");
  }
  if (new Date() > otp.expireLe) {
    throw new ErreurValidation("Ce code a expiré. Demandez un nouveau code.");
  }
  if (otp.code !== code) {
    await prisma.otp.update({ where: { id: otp.id }, data: { tentatives: { increment: 1 } } });
    throw new ErreurValidation("Code de vérification incorrect");
  }
  return otp;
}

/** Renvoie un nouvel OTP (ex: si le précédent a expiré ou n'est pas arrivé) */
export async function renvoyerOtp(telephone: string, smsAppHash?: string | null) {
  const telephoneNormalise = normaliserTelephone(telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone: telephoneNormalise } });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Aucun compte associé à ce numéro de téléphone");
  }
  if (utilisateur.telephoneVerifie && utilisateur.pinHash) {
    throw new ErreurValidation("Ce numéro de téléphone est déjà vérifié");
  }

  const envoi = await genererEtEnvoyerOtp(utilisateur.id, telephoneNormalise, smsAppHash, {
    purpose: "INSCRIPTION",
  });
  return {
    telephone: telephoneNormalise,
    ...reponseOtpPublic(envoi),
  };
}

/** Étape 2 de l'inscription : vérifie le code OTP reçu par SMS */
export async function verifierOtp(input: VerifierOtpInput) {
  const telephone = normaliserTelephone(input.telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone } });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Aucun compte associé à ce numéro de téléphone");
  }

  const otp = await verifierEtConsommerOtp(utilisateur.id, input.code, "INSCRIPTION");

  await prisma.$transaction([
    // PIN_AUTORISE : ce code validé donne droit à la création d'un seul PIN (voir definirPin)
    prisma.otp.update({ where: { id: otp.id }, data: { utilise: true, purpose: "PIN_AUTORISE" } }),
    prisma.utilisateur.update({ where: { id: utilisateur.id }, data: { telephoneVerifie: true } }),
  ]);

  return { utilisateurId: utilisateur.id, telephone, telephoneVerifie: true };
}

/**
 * Étape 3 de l'inscription : crée le premier code PIN.
 * Connaître un numéro ne suffit pas : il faut la session de ce compte (Google, Apple)
 * ou un code SMS d'inscription validé récemment. Un PIN existant se change par « PIN oublié ».
 */
export async function definirPin(input: DefinirPinInput, session?: Pick<PayloadToken, "utilisateurId" | "afs">) {
  const telephone = normaliserTelephone(input.telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone } });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Aucun compte associé à ce numéro de téléphone");
  }
  if (!utilisateur.telephoneVerifie) {
    throw new ErreurValidation("Le numéro de téléphone doit être vérifié avant de définir un code PIN");
  }
  if (utilisateur.pinHash) {
    throw new ErreurValidation(
      "Ce numéro est déjà inscrit. Connectez-vous avec votre PIN, ou utilisez « PIN oublié »."
    );
  }
  const connecte = session?.utilisateurId === utilisateur.id;
  if (!connecte) {
    const autorisation = await prisma.otp.updateMany({
      where: {
        utilisateurId: utilisateur.id,
        purpose: "PIN_AUTORISE",
        creeLe: { gte: new Date(Date.now() - DUREE_CREATION_PIN_MINUTES * 60_000) },
      },
      data: { purpose: "INSCRIPTION" },
    });
    if (autorisation.count === 0) {
      throw new ErreurValidation("Vérifiez d'abord votre numéro avec le code reçu par SMS.");
    }
  }

  const pinHash = await bcrypt.hash(input.pin, 10);
  // pinHash: null dans la condition : deux demandes simultanées ne créent qu'un PIN
  const { count } = await prisma.utilisateur.updateMany({
    where: { id: utilisateur.id, pinHash: null },
    data: { pinHash },
  });
  if (count === 0) throw new ErreurValidation("Ce compte a déjà un code PIN.");

  // Parrainage : crédite le parrain (une seule fois) lors de l'activation du compte du filleul
  const utilisateurComplet = await prisma.utilisateur.findUnique({
    where: { id: utilisateur.id },
    include: { parrainePar: { select: { id: true } } },
  });
  if (utilisateurComplet?.parrainePar) {
    await crediterParrainage(utilisateurComplet.parrainePar.id, utilisateur.id);
  }

  const token = genererToken({
    utilisateurId: utilisateur.id,
    role: utilisateur.role as RoleUtilisateur,
    telephone: utilisateur.telephone,
    // La session reste contrôlée par le Compte AfriSoft si elle en vient.
    ...(connecte && session.afs ? { afs: session.afs } : {}),
  });

  return {
    token,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

/** Vérifie le PIN, avec verrouillage temporaire après plusieurs échecs */
export async function verifierPinOuEchouer(input: ConnexionPinInput) {
  const telephone = normaliserTelephone(input.telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone } });

  if (!utilisateur || !utilisateur.pinHash) {
    throw new ErreurNonAutorise("Identifiants invalides");
  }

  if (utilisateur.bloqueJusquA && new Date() < utilisateur.bloqueJusquA) {
    const minutesRestantes = Math.ceil((utilisateur.bloqueJusquA.getTime() - Date.now()) / 60000);
    throw new ErreurNonAutorise(`Compte temporairement bloqué. Réessayez dans ${minutesRestantes} minute(s).`);
  }

  const pinValide = await bcrypt.compare(input.pin, utilisateur.pinHash);

  if (!pinValide) {
    const nouvellesTentatives = utilisateur.tentativesPin + 1;
    const doitBloquer = nouvellesTentatives >= TENTATIVES_MAX_PIN;

    await prisma.utilisateur.update({
      where: { id: utilisateur.id },
      data: {
        tentativesPin: doitBloquer ? 0 : nouvellesTentatives,
        bloqueJusquA: doitBloquer ? new Date(Date.now() + DUREE_BLOCAGE_PIN_MINUTES * 60 * 1000) : null,
      },
    });

    if (doitBloquer) {
      throw new ErreurNonAutorise(`Trop de tentatives échouées. Compte bloqué pendant ${DUREE_BLOCAGE_PIN_MINUTES} minutes.`);
    }
    throw new ErreurNonAutorise("Identifiants invalides");
  }

  // PIN correct : réinitialise le compteur de tentatives
  return prisma.utilisateur.update({
    where: { id: utilisateur.id },
    data: { tentativesPin: 0, bloqueJusquA: null },
  });
}

/** Connexion par code PIN */
export async function connecterParPin(input: ConnexionPinInput) {
  const utilisateur = await verifierPinOuEchouer(input);
  const { telephone } = utilisateur;

  // Si la 2FA est activée, on envoie un OTP et on exige une vérification supplémentaire
  if (utilisateur.deuxFAActif) {
    const envoi = await genererEtEnvoyerOtp(utilisateur.id, telephone, undefined, { purpose: "DEUX_FA" });
    const pub = reponseOtpPublic(envoi);
    return {
      deuxfaRequis: true,
      telephone,
      ...pub,
      message: pub.smsEnvoye
        ? "Code de vérification 2FA envoyé par SMS"
        : "Service SMS indisponible — réessayez dans quelques minutes ou contactez le support.",
    };
  }

  const token = genererToken({ utilisateurId: utilisateur.id, role: utilisateur.role as RoleUtilisateur, telephone: utilisateur.telephone });

  return {
    token,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

/** Demande la réinitialisation du code PIN — envoie un OTP par SMS */
export async function demanderReinitialisationPin(telephone: string, smsAppHash?: string | null) {
  const telephoneNormalise = normaliserTelephone(telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone: telephoneNormalise } });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Aucun compte associé à ce numéro de téléphone");
  }

  const envoi = await genererEtEnvoyerOtp(utilisateur.id, telephoneNormalise, smsAppHash, {
    purpose: "RESET_PIN",
  });
  return {
    telephone: telephoneNormalise,
    ...reponseOtpPublic(envoi),
  };
}

/** Réinitialise le code PIN après vérification OTP */
export async function reinitialiserPin(input: { telephone: string; code: string; nouveauPin: string }) {
  const telephone = normaliserTelephone(input.telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone } });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Aucun compte associé à ce numéro de téléphone");
  }

  const otp = await verifierEtConsommerOtp(utilisateur.id, input.code, "RESET_PIN");

  const pinHash = await bcrypt.hash(input.nouveauPin, 10);

  await prisma.$transaction([
    prisma.otp.update({ where: { id: otp.id }, data: { utilise: true } }),
    prisma.utilisateur.update({
      where: { id: utilisateur.id },
      data: { pinHash, tentativesPin: 0, bloqueJusquA: null },
    }),
  ]);

  const token = genererToken({ utilisateurId: utilisateur.id, role: utilisateur.role as RoleUtilisateur, telephone: utilisateur.telephone });

  return {
    token,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

/** Met à jour les informations du profil (nom, email, langue) */
export async function mettreAJourProfil(utilisateurId: string, donnees: { nom?: string; email?: string; langue?: string }) {
  const utilisateur = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!utilisateur) throw new ErreurNonTrouve("Utilisateur non trouvé");
  if (donnees.email && donnees.email !== utilisateur.email) {
    const existant = await prisma.utilisateur.findUnique({ where: { email: donnees.email } });
    if (existant) throw new ErreurValidation("Cet email est déjà utilisé par un autre compte");
  }
  const misAJour = await prisma.utilisateur.update({
    where: { id: utilisateurId },
    data: {
      ...(donnees.nom !== undefined && { nom: donnees.nom }),
      ...(donnees.email !== undefined && { email: donnees.email }),
      ...(donnees.langue !== undefined && { langue: donnees.langue }),
    },
  });
  return { utilisateur: formaterUtilisateurPublic(misAJour) };
}

/** Envoie un OTP au nouveau numéro pour changer le téléphone du compte connecté. */
export async function demanderChangementTelephone(
  utilisateurId: string,
  nouveauTelephoneBrut: string,
  smsAppHash?: string | null
) {
  const utilisateur = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!utilisateur) throw new ErreurNonTrouve("Utilisateur non trouvé");

  const nouveauTelephone = normaliserTelephone(nouveauTelephoneBrut);
  if (nouveauTelephone === utilisateur.telephone) {
    throw new ErreurValidation("Ce numéro est déjà associé à votre compte");
  }
  const pris = await prisma.utilisateur.findUnique({ where: { telephone: nouveauTelephone } });
  if (pris) throw new ErreurValidation("Ce numéro de téléphone est déjà utilisé");

  const envoi = await genererEtEnvoyerOtp(utilisateurId, nouveauTelephone, smsAppHash, {
    purpose: "CHANGEMENT_TELEPHONE",
    telephoneCible: nouveauTelephone,
  });
  const pub = reponseOtpPublic(envoi);
  return {
    telephone: nouveauTelephone,
    ...pub,
    message: pub.smsEnvoye
      ? "Code envoyé au nouveau numéro"
      : "SMS indisponible — réessayez dans quelques minutes.",
  };
}

/** Confirme le changement de téléphone après OTP, renvoie un nouveau token. */
export async function confirmerChangementTelephone(
  utilisateurId: string,
  input: { nouveauTelephone: string; code: string }
) {
  const utilisateur = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!utilisateur) throw new ErreurNonTrouve("Utilisateur non trouvé");

  const nouveauTelephone = normaliserTelephone(input.nouveauTelephone);
  if (nouveauTelephone === utilisateur.telephone) {
    throw new ErreurValidation("Ce numéro est déjà associé à votre compte");
  }
  const pris = await prisma.utilisateur.findUnique({ where: { telephone: nouveauTelephone } });
  if (pris) throw new ErreurValidation("Ce numéro de téléphone est déjà utilisé");

  const otp = await verifierEtConsommerOtp(
    utilisateurId,
    input.code,
    "CHANGEMENT_TELEPHONE",
    nouveauTelephone
  );

  const [, misAJour] = await prisma.$transaction([
    prisma.otp.update({ where: { id: otp.id }, data: { utilise: true } }),
    prisma.utilisateur.update({
      where: { id: utilisateurId },
      data: { telephone: nouveauTelephone, telephoneVerifie: true },
    }),
  ]);

  const token = genererToken({
    utilisateurId: misAJour.id,
    role: misAJour.role as RoleUtilisateur,
    telephone: misAJour.telephone,
  });

  return {
    token,
    utilisateur: formaterUtilisateurPublic(misAJour),
  };
}

/** Met à jour la photo de profil (reçoit une URL ou une data URI base64) */
export async function mettreAJourPhoto(utilisateurId: string, photoUrl: string) {
  const utilisateur = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!utilisateur) {
    throw new ErreurNonTrouve("Utilisateur non trouvé");
  }
  return formaterUtilisateurPublic(await prisma.utilisateur.update({ where: { id: utilisateurId }, data: { photoUrl } }));
}

/** Active ou désactive la 2FA pour un utilisateur */
export async function definir2FA(utilisateurId: string, active: boolean) {
  const utilisateur = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!utilisateur) {
    throw new ErreurNonTrouve("Utilisateur non trouvé");
  }
  if (active && !utilisateur.telephoneVerifie) {
    throw new ErreurValidation("Le numéro de téléphone doit être vérifié avant d'activer la 2FA");
  }
  const misAJour = await prisma.utilisateur.update({ where: { id: utilisateurId }, data: { deuxFAActif: active } });
  return { utilisateur: formaterUtilisateurPublic(misAJour) };
}

/** Vérifie le code 2FA après connexion par PIN */
export async function verifier2FA(input: { telephone: string; code: string }) {
  const telephone = normaliserTelephone(input.telephone);
  const utilisateur = await prisma.utilisateur.findUnique({ where: { telephone } });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Aucun compte associé à ce numéro de téléphone");
  }
  if (!utilisateur.deuxFAActif) {
    throw new ErreurValidation("La 2FA n'est pas activée sur ce compte");
  }

  const otp = await verifierEtConsommerOtp(utilisateur.id, input.code, "DEUX_FA");

  await prisma.otp.update({ where: { id: otp.id }, data: { utilise: true } });
  await prisma.utilisateur.update({ where: { id: utilisateur.id }, data: { tentativesPin: 0, bloqueJusquA: null } });

  const token = genererToken({ utilisateurId: utilisateur.id, role: utilisateur.role as RoleUtilisateur, telephone: utilisateur.telephone });

  return {
    token,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

/** Récupère le profil de l'utilisateur connecté */
export async function obtenirProfil(utilisateurId: string) {
  const utilisateur = await prisma.utilisateur.findUnique({
    where: { id: utilisateurId },
    include: { prestataire: true },
  });

  if (!utilisateur) {
    throw new ErreurNonTrouve("Utilisateur non trouvé");
  }

  return {
    ...formaterUtilisateurPublic(utilisateur),
    prestataire: utilisateur.prestataire,
  };
}

/** Renvoie le code de parrainage de l'utilisateur (le génère s'il est absent) */
export async function monCodeParrainage(utilisateurId: string) {
  const utilisateur = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!utilisateur) {
    throw new ErreurNonTrouve("Utilisateur non trouvé");
  }

  let codeParrainage = utilisateur.codeParrainage;
  if (!codeParrainage) {
    codeParrainage = genererCodeParrainage(utilisateur.nom);
    await prisma.utilisateur.update({ where: { id: utilisateurId }, data: { codeParrainage } });
  }

  const points = await prisma.pointTransaction.aggregate({
    where: { utilisateurId, description: { startsWith: "Parrainage de" } },
    _sum: { montantPoints: true },
  });

  return { codeParrainage, pointsGagnesParrainage: points._sum.montantPoints ?? 0 };
}

/** Liste les personnes inscrites avec le code de parrainage de l'utilisateur */
export async function mesParrainages(utilisateurId: string) {
  const filleuls = await prisma.utilisateur.findMany({
    where: { parraineParId: utilisateurId },
    select: { id: true, nom: true, telephone: true, creeLe: true },
    orderBy: { creeLe: "desc" },
  });

  return filleuls.map((f) => ({ id: f.id, nom: f.nom, telephone: f.telephone, creeLe: f.creeLe.toISOString() }));
}

/**
 * Connexion Google pour la console web admin.
 * N'autorise que les comptes déjà ADMIN (email ou googleId) — pas de création.
 */
export async function connecterAvecGoogleAdmin(input: { idToken: string }) {
  const profil = await verifierIdTokenGoogle(input.idToken);

  const utilisateur = await prisma.utilisateur.findFirst({
    where: {
      OR: [{ googleId: profil.googleId }, ...(profil.email ? [{ email: profil.email }] : [])],
    },
  });

  if (!utilisateur) {
    throw new ErreurValidation(
      "Aucun compte administrateur lié à ce Google. Connectez-vous d'abord par PIN, " +
        "ou associez l'email Google au compte ADMIN."
    );
  }
  if (utilisateur.role !== "ADMIN") {
    throw new ErreurValidation(
      "La console web est réservée aux administrateurs. Utilisez l'application mobile."
    );
  }
  if (utilisateur.bloqueJusquA && new Date() < utilisateur.bloqueJusquA) {
    throw new ErreurValidation("Compte administrateur temporairement bloqué");
  }

  const misAJour = await prisma.utilisateur.update({
    where: { id: utilisateur.id },
    data: {
      googleId: utilisateur.googleId || profil.googleId,
      email: utilisateur.email || profil.email,
      photoUrl: utilisateur.photoUrl || profil.photoUrl || null,
      telephoneVerifie: true,
      tentativesPin: 0,
      bloqueJusquA: null,
    },
  });

  const token = genererToken({
    utilisateurId: misAJour.id,
    role: "ADMIN",
    telephone: misAJour.telephone,
  });

  return {
    token,
    utilisateur: formaterUtilisateurPublic(misAJour),
  };
}

/**
 * Inscription / connexion Google.
 * Si le compte n'a pas encore de PIN → pinRequis=true (écran création PIN, sans SMS).
 */
export async function connecterAvecGoogle(input: AuthGoogleInput) {
  const profil = await verifierIdTokenGoogle(input.idToken);
  const role = input.role === "PRESTATAIRE" ? "PRESTATAIRE" : "CLIENT";

  let utilisateur = await prisma.utilisateur.findFirst({
    where: {
      OR: [{ googleId: profil.googleId }, ...(profil.email ? [{ email: profil.email }] : [])],
    },
  });

  if (!utilisateur) {
    const telephone = telephoneSynthetiqueGoogle(profil.googleId);
    utilisateur = await prisma.utilisateur.create({
      data: {
        telephone,
        email: profil.email,
        googleId: profil.googleId,
        nom: profil.nom,
        photoUrl: profil.photoUrl || null,
        role,
        telephoneVerifie: true,
        codeParrainage: genererCodeParrainage(profil.nom),
      },
    });

    if (role === "PRESTATAIRE") {
      await prisma.prestataire.create({
        data: {
          utilisateurId: utilisateur.id,
          nomEntreprise: profil.nom,
          categorie: "HOTELLERIE",
          ville: "Kinshasa",
          quartier: "À compléter",
          description: "Profil prestataire Google — à compléter après validation.",
          statut: "EN_ATTENTE_VALIDATION",
        },
      });
    }
  } else {
    // Lie googleId / email / photo si manquants
    utilisateur = await prisma.utilisateur.update({
      where: { id: utilisateur.id },
      data: {
        googleId: utilisateur.googleId || profil.googleId,
        email: utilisateur.email || profil.email,
        photoUrl: utilisateur.photoUrl || profil.photoUrl || null,
        telephoneVerifie: true,
      },
    });
  }

  const pinRequis = !utilisateur.pinHash;
  const token = genererToken({
    utilisateurId: utilisateur.id,
    role: utilisateur.role as RoleUtilisateur,
    telephone: utilisateur.telephone,
  });

  return {
    token,
    pinRequis,
    nouvelInscrit: pinRequis,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

/**
 * Inscription / connexion Sign in with Apple (App Store guideline 4.8).
 * Même contrat que Google : pinRequis si pas encore de PIN.
 */
export async function connecterAvecApple(input: AuthAppleInput) {
  const profil = await verifierIdentityTokenApple(input.identityToken, input.nom);
  const role = input.role === "PRESTATAIRE" ? "PRESTATAIRE" : "CLIENT";

  const orClauses: Array<{ appleId?: string; email?: string }> = [{ appleId: profil.appleId }];
  if (profil.email) orClauses.push({ email: profil.email });

  let utilisateur = await prisma.utilisateur.findFirst({
    where: { OR: orClauses },
  });

  if (!utilisateur) {
    const telephone = telephoneSynthetiqueApple(profil.appleId);
    utilisateur = await prisma.utilisateur.create({
      data: {
        telephone,
        email: profil.email,
        appleId: profil.appleId,
        nom: profil.nom,
        role,
        telephoneVerifie: true,
        codeParrainage: genererCodeParrainage(profil.nom),
      },
    });

    if (role === "PRESTATAIRE") {
      await prisma.prestataire.create({
        data: {
          utilisateurId: utilisateur.id,
          nomEntreprise: profil.nom,
          categorie: "HOTELLERIE",
          ville: "Kinshasa",
          quartier: "À compléter",
          description: "Profil prestataire Apple — à compléter après validation.",
          statut: "EN_ATTENTE_VALIDATION",
        },
      });
    }
  } else {
    utilisateur = await prisma.utilisateur.update({
      where: { id: utilisateur.id },
      data: {
        appleId: utilisateur.appleId || profil.appleId,
        email: utilisateur.email || profil.email,
        telephoneVerifie: true,
      },
    });
  }

  const pinRequis = !utilisateur.pinHash;
  const token = genererToken({
    utilisateurId: utilisateur.id,
    role: utilisateur.role as RoleUtilisateur,
    telephone: utilisateur.telephone,
  });

  return {
    token,
    pinRequis,
    nouvelInscrit: pinRequis,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

/** Compte dont le numéro a déjà été vérifié par le Compte AfriSoft */
export async function creerCompteVerifie(donnees: {
  telephone: string;
  nom: string;
  role: "CLIENT" | "PRESTATAIRE";
  googleId?: string;
  appleId?: string;
  compteAfrisoft: { connect: { sub: string } };
}) {
  return prisma.utilisateur.create({
    data: {
      ...donnees,
      telephoneVerifie: true,
      codeParrainage: genererCodeParrainage(donnees.nom),
      ...(donnees.role === "PRESTATAIRE"
        ? {
            prestataire: {
              create: {
                nomEntreprise: donnees.nom,
                categorie: "HOTELLERIE",
                ville: "À compléter",
                quartier: "À compléter",
                description: "Profil prestataire — à compléter après validation.",
                statut: "EN_ATTENTE_VALIDATION",
              },
            },
          }
        : {}),
    },
  });
}

/**
 * Suppression de compte initiée par l'utilisateur (App Store 5.1.1).
 * Anonymise + bloque — conserve l'historique transactions / obligations légales.
 */
export async function supprimerMonCompte(utilisateurId: string) {
  const u = await prisma.utilisateur.findUnique({ where: { id: utilisateurId } });
  if (!u) throw new ErreurNonTrouve("Compte introuvable");
  if (u.role === "ADMIN") {
    throw new ErreurValidation("Un compte administrateur ne peut pas être supprimé depuis l'application.");
  }

  const suffix = utilisateurId.replace(/\D/g, "0").padEnd(8, "0").slice(0, 8);
  await prisma.compteAfrisoft.deleteMany({ where: { utilisateurId } });
  await prisma.utilisateur.update({
    where: { id: utilisateurId },
    data: {
      nom: "Compte supprimé",
      email: null,
      googleId: null,
      appleId: null,
      photoUrl: null,
      pinHash: null,
      codeParrainage: null,
      deuxFAActif: false,
      bloqueJusquA: new Date("2099-12-31"),
      telephone: `+243000${suffix}`,
      telephoneVerifie: false,
    },
  });

  return { supprime: true };
}

/** Formate l'utilisateur pour exposition publique (jamais le pinHash) */
export function formaterUtilisateurPublic(utilisateur: {
  id: string;
  telephone: string;
  email: string | null;
  nom: string;
  role: string;
  langue: string;
  photoUrl: string | null;
  telephoneVerifie: boolean;
  deuxFAActif: boolean;
  creeLe: Date;
}) {
  return {
    id: utilisateur.id,
    telephone: utilisateur.telephone,
    email: utilisateur.email,
    nom: utilisateur.nom,
    role: utilisateur.role,
    langue: utilisateur.langue,
    photoUrl: utilisateur.photoUrl,
    telephoneVerifie: utilisateur.telephoneVerifie,
    deuxFAActif: utilisateur.deuxFAActif,
    creeLe: utilisateur.creeLe.toISOString(),
  };
}
