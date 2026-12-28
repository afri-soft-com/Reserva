/**
 * Compte AfriSoft : une seule connexion pour les applications AfriSoft (OpenID Connect).
 * Désactivé tant que COMPTE_AFRISOFT_URL, _CLIENT_ID, _CLIENT_SECRET et _RETOUR_URL ne sont pas remplis.
 * Voir docs/compte-afrisoft.md
 */
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { normaliserTelephone, type RoleUtilisateur } from "@reserva/shared";
import { Prisma, type Utilisateur } from "@prisma/client";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { genererToken, type PayloadToken } from "../../middlewares/auth";
import { ErreurApplication, ErreurValidation } from "../../utils/erreurs";
import { telephoneSynthetiqueApple } from "./apple.service";
import { telephoneSynthetiqueGoogle } from "./google.service";
import { creerCompteVerifie, formaterUtilisateurPublic, verifierPinOuEchouer } from "./auth.service";

export type ApplicationReserva = "client" | "pro";

const CONTROLE_MS = 15 * 60_000;
const NOUVEL_ESSAI_MS = 60_000;
const TOLERANCE_PANNE_MS = 24 * 3_600_000;
const DUREE_TICKET_SECONDES = 600;
const DELAI_HTTP_MS = 8000;
const DELAI_ETAT_MS = 3000;
const DUREE_ETAT_MS = 30_000;

const LIENS_APPLICATION: Record<ApplicationReserva, string> = {
  client: "com.reserva.client://afrisoft",
  pro: "com.reserva.pro://afrisoft",
};

const ERREURS = {
  AFRISOFT_DESACTIVE: [404, "Le Compte AfriSoft n'est pas disponible."],
  AFRISOFT_CODE_INVALIDE: [401, "Connexion expirée. Recommencez."],
  AFRISOFT_JETON_INVALIDE: [401, "Connexion refusée. Recommencez."],
  AFRISOFT_TICKET_EXPIRE: [401, "Délai dépassé. Recommencez la connexion."],
  AFRISOFT_NUMERO_NON_VERIFIE: [403, "Votre numéro n'est pas vérifié sur le Compte AfriSoft."],
  AFRISOFT_ASSISTANCE: [409, "Ce numéro ne peut pas être lié automatiquement. Contactez l'assistance."],
  AFRISOFT_PLUSIEURS_COMPTES: [409, "Vous avez plusieurs comptes RESERVA. Contactez l'assistance pour les réunir."],
  AFRISOFT_ADMIN: [403, "Les comptes administrateurs se connectent avec leur PIN."],
  AFRISOFT_DOUBLE_VERIFICATION: [403, "La double vérification est activée : connectez-vous avec votre PIN."],
  AFRISOFT_COMPTE_BLOQUE: [403, "Ce compte est bloqué pour le moment."],
  AFRISOFT_INDISPONIBLE: [503, "Le Compte AfriSoft ne répond pas. Connectez-vous avec votre PIN."],
} as const;
type CodeErreur = keyof typeof ERREURS;

const erreur = (code: CodeErreur) => new ErreurApplication(ERREURS[code][1], ERREURS[code][0], code);

function reglages() {
  const url = env.COMPTE_AFRISOFT_URL.trim().replace(/\/+$/, "");
  const retour = env.COMPTE_AFRISOFT_RETOUR_URL.trim().replace(/\/+$/, "");
  const clientId = env.COMPTE_AFRISOFT_CLIENT_ID.trim();
  const secret = env.COMPTE_AFRISOFT_CLIENT_SECRET.trim();
  if (!url || !retour || !clientId || !secret) return null;
  return { url, emetteur: `${url}/oidc`, retour, clientId, secret };
}
type Reglages = NonNullable<ReturnType<typeof reglages>>;

function exigerReglages(): Reglages {
  const r = reglages();
  if (!r) throw erreur("AFRISOFT_DESACTIVE");
  return r;
}

// Clés séparées : un ticket ne doit jamais passer pour une session.
const cle = (usage: string) =>
  crypto.createHmac("sha256", env.JWT_SECRET).update(`compte-afrisoft:${usage}`).digest();

function chiffrer(texte: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", cle("renouvellement"), iv);
  const corps = Buffer.concat([c.update(texte, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), corps]).toString("base64");
}

function dechiffrer(stocke: string): string {
  const brut = Buffer.from(stocke, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", cle("renouvellement"), brut.subarray(0, 12));
  d.setAuthTag(brut.subarray(12, 28));
  return Buffer.concat([d.update(brut.subarray(28)), d.final()]).toString("utf8");
}

type ReponseJetons = { access_token?: string; id_token?: string; refresh_token?: string; error?: string };

async function demanderJetons(r: Reglages, corps: Record<string, string>) {
  const rep = await fetch(`${r.emetteur}/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${r.clientId}:${r.secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(corps),
    signal: AbortSignal.timeout(DELAI_HTTP_MS),
  });
  return { statut: rep.status, ok: rep.ok, corps: (await rep.json().catch(() => ({}))) as ReponseJetons };
}

type Jwk = crypto.JsonWebKey & { kid?: string };
let cles: { emetteur: string; liste: Jwk[]; lueLe: number } = { emetteur: "", liste: [], lueLe: 0 };

async function clePublique(r: Reglages, kid?: string) {
  const trouver = () => (cles.emetteur === r.emetteur ? cles.liste.find((k) => k.kid === kid) : undefined);
  if (!trouver() && (cles.emetteur !== r.emetteur || Date.now() - cles.lueLe > 30_000)) {
    const rep = await fetch(`${r.emetteur}/jwks`, { signal: AbortSignal.timeout(DELAI_HTTP_MS) });
    if (!rep.ok) throw erreur("AFRISOFT_INDISPONIBLE");
    cles = { emetteur: r.emetteur, liste: ((await rep.json()) as { keys: Jwk[] }).keys, lueLe: Date.now() };
  }
  const jwk = trouver();
  if (!jwk) throw erreur("AFRISOFT_JETON_INVALIDE");
  return crypto.createPublicKey({ key: jwk, format: "jwk" });
}

type Identite = { sub: string; telephone: string | null; nom: string | null };

async function verifierIdentite(r: Reglages, idToken: string): Promise<Identite> {
  const publique = await clePublique(r, jwt.decode(idToken, { complete: true })?.header.kid);
  let c: jwt.JwtPayload;
  try {
    c = jwt.verify(idToken, publique, {
      algorithms: ["ES384", "RS256"],
      issuer: r.emetteur,
      audience: r.clientId,
      clockTolerance: 60,
    }) as jwt.JwtPayload;
  } catch {
    throw erreur("AFRISOFT_JETON_INVALIDE");
  }
  if (!c.sub) throw erreur("AFRISOFT_JETON_INVALIDE");
  return {
    sub: c.sub,
    telephone:
      c.phone_number_verified === true && c.phone_number ? normaliserTelephone(String(c.phone_number)) : null,
    nom: typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 100) : null,
  };
}

/** Comptes Google et Apple rattachés au Compte AfriSoft : ils servent à retrouver les anciens comptes RESERVA. */
type Externes = { googleId?: string; appleId?: string };

/** Null si le service central ne répond pas : on ne sait alors pas si un ancien compte existe. */
async function lireExternes(r: Reglages, jeton: string | undefined, sub: string): Promise<Externes | null> {
  try {
    const rep = await fetch(`${r.emetteur}/me`, {
      headers: { Authorization: `Bearer ${jeton}` },
      signal: AbortSignal.timeout(DELAI_HTTP_MS),
    });
    if (!rep.ok) return null;
    const c = (await rep.json()) as { sub?: string; identities?: Record<string, { userId?: unknown } | undefined> };
    if (c.sub !== sub) return null;
    const id = (cible: string) => {
      const v = c.identities?.[cible]?.userId;
      return typeof v === "string" && v ? v : undefined;
    };
    return { googleId: id("google"), appleId: id("apple") };
  } catch {
    return null;
  }
}

let etat: { url: string; luLe: number; moyens: Promise<string[] | null> } | null = null;

/** Moyens de connexion ouverts sur le Compte AfriSoft, ou null s'il est en panne. Gardé 30 secondes. */
function moyensOuverts(r: Reglages): Promise<string[] | null> {
  if (!etat || etat.url !== r.url || Date.now() - etat.luLe > DUREE_ETAT_MS) {
    const lire = async () => {
      const rep = await fetch(`${r.url}/api/.well-known/sign-in-exp`, { signal: AbortSignal.timeout(DELAI_ETAT_MS) });
      if (!rep.ok) return null;
      const { socialConnectors = [] } = (await rep.json()) as { socialConnectors?: { target?: string }[] };
      return ["telephone", ...["google", "apple"].filter((m) => socialConnectors.some((c) => c.target === m))];
    };
    etat = { url: r.url, luLe: Date.now(), moyens: lire().catch(() => null) };
  }
  return etat.moyens;
}

/** Ce dont l'application a besoin pour ouvrir la page de connexion. En panne : éteint, l'ancienne connexion revient. */
export async function configuration(application: ApplicationReserva) {
  const r = reglages();
  const moyens = r && (await moyensOuverts(r));
  if (!r || !moyens) return { actif: false };
  return {
    actif: true,
    moyens,
    adresse: `${r.emetteur}/auth`,
    clientId: r.clientId,
    retour: `${r.retour}/${application}`,
    scope: "openid profile phone identities offline_access",
  };
}

/** La page de connexion revient ici ; le navigateur rouvre alors l'application. */
export function lienRetour(application: ApplicationReserva, requete: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const k of ["code", "state", "error"]) {
    const v = requete[k];
    if (typeof v === "string") q.set(k, v.slice(0, 512));
  }
  return `${LIENS_APPLICATION[application]}?${q}`;
}

function ouvrirSession(utilisateur: Utilisateur, sub: string) {
  const pinRequis = !utilisateur.pinHash;
  return {
    token: genererToken({
      utilisateurId: utilisateur.id,
      role: utilisateur.role as RoleUtilisateur,
      telephone: utilisateur.telephone,
      afs: sub,
    }),
    pinRequis,
    nouvelInscrit: pinRequis,
    utilisateur: formaterUtilisateurPublic(utilisateur),
  };
}

function refuserSiInterdit(u: Utilisateur) {
  // Un compte central ne doit jamais ouvrir l'administration.
  if (u.role === "ADMIN") throw erreur("AFRISOFT_ADMIN");
  if (u.deuxFAActif) throw erreur("AFRISOFT_DOUBLE_VERIFICATION");
  if (u.bloqueJusquA && u.bloqueJusquA > new Date()) throw erreur("AFRISOFT_COMPTE_BLOQUE");
}

/**
 * Inscrit sur le compte RESERVA ce que le Compte AfriSoft a prouvé : Google, Apple, et le vrai numéro si le compte
 * avait un numéro fictif. L'ancienne connexion (secours, anciennes versions) retrouve ainsi le même compte.
 */
async function completer(u: Utilisateur, telephone: string | null, externes: Externes | null): Promise<Utilisateur> {
  const fictif =
    (u.googleId && u.telephone === telephoneSynthetiqueGoogle(u.googleId)) ||
    (u.appleId && u.telephone === telephoneSynthetiqueApple(u.appleId));
  const ajouts: Prisma.UtilisateurUpdateInput[] = [];
  if (telephone && fictif) ajouts.push({ telephone, telephoneVerifie: true });
  if (externes?.googleId && !u.googleId) ajouts.push({ googleId: externes.googleId });
  if (externes?.appleId && !u.appleId) ajouts.push({ appleId: externes.appleId });
  let resultat = u;
  for (const data of ajouts) {
    try {
      resultat = await prisma.utilisateur.update({ where: { id: u.id }, data });
    } catch (e) {
      // Déjà pris par un autre compte RESERVA : on n'y touche pas.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
  }
  return resultat;
}

export async function connecter(input: { code: string; codeVerifier: string; application: ApplicationReserva }) {
  const r = exigerReglages();
  let identite: Identite;
  let externes: Externes | null;
  try {
    const rep = await demanderJetons(r, {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: `${r.retour}/${input.application}`,
    });
    if (!rep.ok && rep.corps.error === "invalid_grant") throw erreur("AFRISOFT_CODE_INVALIDE");
    if (!rep.ok || !rep.corps.id_token || !rep.corps.refresh_token) {
      console.error("[Compte AfriSoft] échange refusé", rep.statut, rep.corps.error ?? "");
      throw erreur("AFRISOFT_INDISPONIBLE");
    }
    identite = await verifierIdentite(r, rep.corps.id_token);
    externes = await lireExternes(r, rep.corps.access_token, identite.sub);
    const jeton = { jetonRenouvellement: chiffrer(rep.corps.refresh_token), controleLe: new Date(), essaiLe: null };
    // Accès retiré depuis le dernier contrôle ? À noter avant de remplacer l'ancien jeton,
    // sinon les sessions d'un voleur resteraient ouvertes. retireLe n'est jamais effacé.
    const avant = await prisma.compteAfrisoft.findUnique({ where: { sub: identite.sub } });
    if (avant?.jetonRenouvellement) await controler(identite.sub, avant.jetonRenouvellement);
    await prisma.compteAfrisoft.upsert({
      where: { sub: identite.sub },
      create: { sub: identite.sub, ...jeton },
      update: jeton,
    });
  } catch (e) {
    if (e instanceof ErreurApplication) throw e;
    console.error("[Compte AfriSoft]", e instanceof Error ? e.message : e);
    throw erreur("AFRISOFT_INDISPONIBLE");
  }

  const lien = await prisma.compteAfrisoft.findUnique({
    where: { sub: identite.sub },
    include: { utilisateur: true },
  });
  if (lien?.utilisateur) {
    refuserSiInterdit(lien.utilisateur);
    return ouvrirSession(await completer(lien.utilisateur, identite.telephone, externes), identite.sub);
  }
  if (!identite.telephone) throw erreur("AFRISOFT_NUMERO_NON_VERIFIE");
  // Sans cette réponse, on risquerait de créer un deuxième compte à la même personne.
  if (!externes) throw erreur("AFRISOFT_INDISPONIBLE");

  const { googleId, appleId } = externes;
  const existants = await prisma.utilisateur.findMany({
    where: {
      OR: [
        { telephone: identite.telephone },
        ...(googleId ? [{ googleId }] : []),
        ...(appleId ? [{ appleId }] : []),
      ],
    },
    include: { compteAfrisoft: true },
  });
  if (existants.length > 1) throw erreur("AFRISOFT_PLUSIEURS_COMPTES");
  const existant = existants[0];
  if (existant) {
    refuserSiInterdit(existant);
    // Le même compte Google ou Apple prouve que ce compte est bien à cette personne. Le numéro seul ne le prouve
    // pas (les opérateurs le redonnent) : il faut alors le PIN.
    const prouve = Boolean((googleId && existant.googleId === googleId) || (appleId && existant.appleId === appleId));
    if (existant.compteAfrisoft || (!prouve && !existant.pinHash)) throw erreur("AFRISOFT_ASSISTANCE");
    return {
      liaisonRequise: true as const,
      pinDemande: !prouve,
      ticket: jwt.sign(
        { utilisateurId: existant.id, connexion: existant.telephone, telephone: identite.telephone, externes, prouve },
        cle("ticket"),
        { subject: identite.sub, expiresIn: DUREE_TICKET_SECONDES }
      ),
      telephone: identite.telephone,
      message: prouve
        ? "Vous avez déjà un compte RESERVA ouvert avec Google ou Apple. Voulez-vous le relier ?"
        : "Un compte RESERVA existe déjà avec ce numéro. Saisissez votre PIN RESERVA pour le lier.",
    };
  }

  const utilisateur = await creerCompteVerifie({
    telephone: identite.telephone,
    nom: identite.nom ?? "Utilisateur AfriSoft",
    role: input.application === "pro" ? "PRESTATAIRE" : "CLIENT",
    googleId,
    appleId,
    compteAfrisoft: { connect: { sub: identite.sub } },
  });
  return ouvrirSession(utilisateur, identite.sub);
}

/** Lie un compte RESERVA existant : toujours avec l'accord de la personne, et son PIN si seul le numéro correspond. */
export async function lier(input: { ticket: string; pin?: string }) {
  exigerReglages();
  let ticket: jwt.JwtPayload;
  try {
    ticket = jwt.verify(input.ticket, cle("ticket"), { algorithms: ["HS256"] }) as jwt.JwtPayload;
  } catch {
    throw erreur("AFRISOFT_TICKET_EXPIRE");
  }
  const sub = String(ticket.sub);
  let utilisateur: Utilisateur | null;
  if (ticket.prouve === true) {
    utilisateur = await prisma.utilisateur.findUnique({ where: { id: String(ticket.utilisateurId) } });
  } else {
    if (!input.pin) throw new ErreurValidation("Saisissez votre PIN RESERVA");
    utilisateur = await verifierPinOuEchouer({ telephone: String(ticket.connexion), pin: input.pin });
  }
  // Le compte a changé depuis la création du ticket (supprimé, numéro repris) : recommencer.
  if (!utilisateur || utilisateur.id !== ticket.utilisateurId) throw erreur("AFRISOFT_TICKET_EXPIRE");
  refuserSiInterdit(utilisateur);

  const autre = await prisma.compteAfrisoft.findUnique({ where: { utilisateurId: utilisateur.id } });
  if (autre && autre.sub !== sub) throw erreur("AFRISOFT_ASSISTANCE");
  const { count } = await prisma.compteAfrisoft.updateMany({
    where: { sub, OR: [{ utilisateurId: null }, { utilisateurId: utilisateur.id }] },
    data: { utilisateurId: utilisateur.id },
  });
  if (count === 0) throw erreur("AFRISOFT_ASSISTANCE");
  return ouvrirSession(await completer(utilisateur, String(ticket.telephone), ticket.externes as Externes), sub);
}

async function controler(sub: string, stocke: string) {
  const r = reglages();
  if (!r) return;
  let rep: Awaited<ReturnType<typeof demanderJetons>>;
  try {
    rep = await demanderJetons(r, { grant_type: "refresh_token", refresh_token: dechiffrer(stocke) });
  } catch {
    return; // Panne : la tolérance de 24 h s'applique (sessionAutorisee).
  }
  // Seulement si une connexion plus récente n'a pas remplacé le jeton entre-temps.
  const where = { sub, jetonRenouvellement: stocke };
  if (rep.ok) {
    await prisma.compteAfrisoft.updateMany({
      where,
      data: {
        controleLe: new Date(),
        essaiLe: null,
        ...(rep.corps.refresh_token ? { jetonRenouvellement: chiffrer(rep.corps.refresh_token) } : {}),
      },
    });
  } else if (rep.corps.error === "invalid_grant") {
    await prisma.compteAfrisoft.updateMany({ where, data: { retireLe: new Date(), essaiLe: null } });
  } else {
    console.error("[Compte AfriSoft] contrôle", rep.statut, rep.corps.error ?? "");
  }
}

/** Session ouverte avant le retrait de l'accès (les connexions suivantes restent valables). */
const retiree = (lien: { retireLe: Date | null }, session: { iat?: number }) =>
  Boolean(lien.retireLe && (session.iat ?? 0) < Math.floor(lien.retireLe.getTime() / 1000));

/**
 * Faux si la session vient d'un Compte AfriSoft dont l'accès a été retiré,
 * ou si le service central est injoignable depuis plus de 24 heures.
 */
export async function sessionAutorisee(session: PayloadToken & { iat?: number }): Promise<boolean> {
  if (!session.afs) return true;
  const sub = session.afs;
  const lien = await prisma.compteAfrisoft.findUnique({ where: { sub } });
  if (!lien || lien.utilisateurId !== session.utilisateurId) return false;
  if (retiree(lien, session)) return false;

  const age = Date.now() - lien.controleLe.getTime();
  if (age < CONTROLE_MS || !reglages()) return true;
  // Un seul contrôle à la fois, toutes requêtes et tous serveurs confondus.
  const { count } = await prisma.compteAfrisoft.updateMany({
    where: {
      sub,
      controleLe: lien.controleLe,
      OR: [{ essaiLe: null }, { essaiLe: { lt: new Date(Date.now() - NOUVEL_ESSAI_MS) } }],
    },
    data: { essaiLe: new Date() },
  });
  const controle =
    count === 1 && lien.jetonRenouvellement
      ? controler(sub, lien.jetonRenouvellement).catch((e) => console.error("[Compte AfriSoft] contrôle", e))
      : null;
  if (age < TOLERANCE_PANNE_MS) return true; // Le contrôle continue en arrière-plan.

  // Pas de contrôle réussi depuis 24 h (panne, ou personne absente) : on attend la réponse.
  await controle;
  const limite = Date.now() + DELAI_HTTP_MS;
  for (;;) {
    const apres = await prisma.compteAfrisoft.findUnique({ where: { sub } });
    if (!apres || retiree(apres, session)) return false;
    if (Date.now() - apres.controleLe.getTime() < TOLERANCE_PANNE_MS) return true;
    // Une autre requête fait peut-être ce contrôle en ce moment : on attend son résultat.
    const enCours = !controle && apres.essaiLe && Date.now() - apres.essaiLe.getTime() < DELAI_HTTP_MS;
    if (!enCours || Date.now() > limite) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}
