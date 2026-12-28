import { Request, Response } from "express";
import * as authService from "./auth.service";
import * as compteAfrisoft from "./compte-afrisoft.service";
import { envoyerSucces } from "../../utils/reponse";
import { asyncHandler } from "../../middlewares/erreurs";
import { ErreurNonAutorise } from "../../utils/erreurs";

export const inscrire = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.demarrerInscription(req.body);
  envoyerSucces(res, resultat, 201);
});

export const renvoyerCode = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.renvoyerOtp(req.body.telephone, req.body.smsAppHash);
  envoyerSucces(res, resultat);
});

export const verifierCodeOtp = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.verifierOtp(req.body);
  envoyerSucces(res, resultat);
});

export const definirCodePin = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.definirPin(req.body, req.utilisateur);
  envoyerSucces(res, resultat, 201);
});

export const connexion = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.connecterParPin(req.body);
  envoyerSucces(res, resultat);
});

export const connexionGoogle = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.connecterAvecGoogle(req.body);
  envoyerSucces(res, resultat);
});

export const connexionGoogleAdmin = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.connecterAvecGoogleAdmin(req.body);
  envoyerSucces(res, resultat);
});

const applicationReserva = (req: Request) => req.params.application as compteAfrisoft.ApplicationReserva;

export const afrisoftConfig = asyncHandler(async (req: Request, res: Response) => {
  envoyerSucces(res, await compteAfrisoft.configuration(applicationReserva(req)));
});

export const afrisoftRetour = (req: Request, res: Response) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.redirect(302, compteAfrisoft.lienRetour(applicationReserva(req), req.query));
};

export const connexionAfrisoft = asyncHandler(async (req: Request, res: Response) => {
  envoyerSucces(res, await compteAfrisoft.connecter(req.body));
});

export const lierAfrisoft = asyncHandler(async (req: Request, res: Response) => {
  envoyerSucces(res, await compteAfrisoft.lier(req.body));
});

export const connexionApple = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.connecterAvecApple(req.body);
  envoyerSucces(res, resultat);
});

export const supprimerCompte = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.supprimerMonCompte(req.utilisateur.utilisateurId);
  envoyerSucces(res, resultat);
});

export const profil = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.obtenirProfil(req.utilisateur.utilisateurId);
  envoyerSucces(res, resultat);
});

export const mettreAJourPhoto = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.mettreAJourPhoto(req.utilisateur.utilisateurId, req.body.photoUrl);
  envoyerSucces(res, resultat);
});

export const mettreAJourProfil = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.mettreAJourProfil(req.utilisateur.utilisateurId, req.body);
  envoyerSucces(res, resultat);
});

export const demanderChangementTelephone = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.demanderChangementTelephone(
    req.utilisateur.utilisateurId,
    req.body.nouveauTelephone,
    req.body.smsAppHash
  );
  envoyerSucces(res, resultat);
});

export const confirmerChangementTelephone = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.confirmerChangementTelephone(req.utilisateur.utilisateurId, req.body);
  envoyerSucces(res, resultat);
});

export const definir2FA = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.definir2FA(req.utilisateur.utilisateurId, req.body.actif);
  envoyerSucces(res, resultat);
});

export const verifier2FA = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.verifier2FA(req.body);
  envoyerSucces(res, resultat);
});

export const demanderReinitialisation = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.demanderReinitialisationPin(req.body.telephone, req.body.smsAppHash);
  envoyerSucces(res, resultat);
});

export const reinitialiserPin = asyncHandler(async (req: Request, res: Response) => {
  const resultat = await authService.reinitialiserPin(req.body);
  envoyerSucces(res, resultat);
});

export const codeParrainage = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.monCodeParrainage(req.utilisateur.utilisateurId);
  envoyerSucces(res, resultat);
});

export const parrainages = asyncHandler(async (req: Request, res: Response) => {
  if (!req.utilisateur) throw new ErreurNonAutorise();
  const resultat = await authService.mesParrainages(req.utilisateur.utilisateurId);
  envoyerSucces(res, resultat);
});
