// Absences, semaines types, heures supplémentaires et compteurs (congés payés, récupération) du pointage.
// Fonctions pures, sans base : testées dans tests/pointage.test.js.
//
// Règles retenues (à confirmer avec la gestion avant la mise en service) :
//  - Heures de la semaine = toutes les heures des plages (jour + nuit + voyage).
//  - Seuil de la semaine = durée hebdomadaire du contrat, diminuée des absences (un jour d'absence = contrat / 5 h).
//  - Heures supplémentaires = heures de la semaine au-delà du seuil. Elles s'ajoutent au compteur de récupération.
//  - Une récupération prise (absence « recup ») retire contrat / 5 h par jour au compteur.
//  - Seules les feuilles signées ou saisies comptent. Congés payés : en jours, acquis saisis par la gestion.
import { HttpError } from '../utils.js';
import { joursDe, lignesValides, quart, totauxSemaine } from './pointage.js';

export const ABSENCES = { cp: 'Congé payé', recup: 'Récupération', maladie: 'Maladie', ferie: 'Jour férié', autre: 'Autre absence' };
export const HEURES_HEBDO_DEFAUT = 35;
const r2 = (n) => Math.round(n * 100) / 100;

// Valide les absences envoyées par l'écran. undefined = on ne touche pas aux absences enregistrées.
// Une absence d'une journée entière ne peut pas avoir d'heures ce jour-là.
export function absencesValides(absences, annee, semaine, lignes = []) {
  if (absences === undefined) return undefined;
  if (!Array.isArray(absences)) throw new HttpError(400, 'Absences invalides.');
  const ok = new Set(joursDe(annee, semaine).map((j) => j.jour));
  const vus = new Set();
  return absences.map((a) => {
    if (!ok.has(a.jour)) throw new HttpError(400, `Absence : le ${a.jour} n’est pas dans la semaine ${semaine}.`);
    if (vus.has(a.jour)) throw new HttpError(400, `Absence du ${a.jour} en double.`);
    vus.add(a.jour);
    if (!ABSENCES[a.type]) throw new HttpError(400, 'Type d’absence inconnu.');
    const duree = Number(a.duree);
    if (![0.5, 1].includes(duree)) throw new HttpError(400, 'Une absence dure une journée ou une demi-journée.');
    if (duree === 1 && lignes.some((l) => l.jour === a.jour && l.debut)) {
      throw new HttpError(400, `Le ${a.jour} est une journée d’absence : retirez les heures de ce jour ou choisissez une demi-journée.`);
    }
    return { jour: a.jour, type: a.type, duree };
  }).filter(Boolean);
}

// ── Semaines types ───────────────────────────────────────────────────────
const REF_ANNEE = 2001;   // le 1er janvier 2001 est un lundi : sert de semaine de référence (dow 0 = lundi)
const refJours = joursDe(REF_ANNEE, 1);

// Valide une semaine type : [{ dow, plage, debut, fin, poste, affaire, vehicule, equipe, h_voyage }]
export function modeleValide(nom, lignes) {
  const n = String(nom ?? '').trim().slice(0, 40);
  if (!n) throw new HttpError(400, 'Donnez un nom à la semaine type.');
  if (!Array.isArray(lignes)) throw new HttpError(400, 'Lignes de la semaine type manquantes.');
  const pseudo = lignes.map((l) => {
    const dow = Number(l.dow);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) throw new HttpError(400, 'Jour de la semaine type invalide.');
    return { ...l, jour: refJours[dow].jour };
  });
  const propres = lignesValides(pseudo, REF_ANNEE, 1).map(({ jour, ...l }) => ({ dow: refJours.findIndex((j) => j.jour === jour), ...l }));
  if (!propres.length) throw new HttpError(400, 'La semaine type est vide : remplissez des heures avant de l’enregistrer.');
  return { nom: n, lignes: propres };
}

// Applique une semaine type à une vraie semaine -> lignes datées.
export function appliquerModele(lignes, annee, semaine) {
  const jours = joursDe(annee, semaine);
  return (lignes || []).map(({ dow, ...l }) => ({ ...l, jour: jours[dow].jour }));
}

// Pour partir d'une semaine déjà saisie : lignes datées -> lignes de semaine type.
export function versModele(lignes, annee, semaine) {
  const jours = joursDe(annee, semaine).map((j) => j.jour);
  return lignes.filter((l) => l.debut).map(({ jour, ...l }) => ({ dow: jours.indexOf(jour), ...l })).filter((l) => l.dow >= 0);
}

// ── Heures supplémentaires et compteurs ──────────────────────────────────
export function heuresSemaine(totalHeures, absences, heuresHebdo = HEURES_HEBDO_DEFAUT) {
  const parJour = heuresHebdo / 5;
  const absH = (absences || []).reduce((t, a) => t + Number(a.duree) * parJour, 0);
  const seuil = Math.max(0, heuresHebdo - absH);
  const travaille = Number(totalHeures) || 0;
  return { travaille, seuil: r2(seuil), hs: Math.max(0, quart(travaille - seuil)) };
}

// feuilles : [{ annee, semaine, total, absences: [{ type, duree }] }] (signées ou saisies seulement, toutes années)
// soldes : { [annee]: { cp_acquis, recup_initial } } saisis par la gestion
export function calculCompteurs({ heuresHebdo = HEURES_HEBDO_DEFAUT, feuilles = [], soldes = {}, annee }) {
  const parJour = heuresHebdo / 5;
  const annees = [...feuilles.map((f) => f.annee), ...Object.keys(soldes).map(Number), annee];
  const debut = Math.min(...annees);
  let report = 0;   // récupération reportée d'une année sur l'autre quand la gestion n'a rien saisi
  let sortie = null;
  for (let a = debut; a <= annee; a++) {
    const fa = feuilles.filter((f) => f.annee === a);
    let hs = 0;
    let recupJours = 0;
    const jours = { cp: 0, recup: 0, maladie: 0, ferie: 0, autre: 0 };
    for (const f of fa) {
      hs += heuresSemaine(f.total, f.absences, heuresHebdo).hs;
      for (const x of f.absences || []) {
        jours[x.type] += Number(x.duree);
        if (x.type === 'recup') recupJours += Number(x.duree);
      }
    }
    const s = soldes[a] || {};
    const initial = s.recup_initial === null || s.recup_initial === undefined ? report : Number(s.recup_initial);
    const pris = r2(recupJours * parJour);
    const fin = r2(initial + hs - pris);
    if (a === annee) {
      const acquis = Number(s.cp_acquis) || 0;
      sortie = {
        annee, heures_hebdo: heuresHebdo, heures_jour: r2(parJour),
        cp: { acquis, pris: jours.cp, solde: r2(acquis - jours.cp) },
        recup: { initial: r2(initial), hs: r2(hs), pris, solde: fin, solde_jours: r2(fin / parJour), report_auto: s.recup_initial === null || s.recup_initial === undefined },
        absences: jours,
        feuilles: fa.length,
      };
    }
    report = fin;
  }
  return sortie;
}

// Phrase lisible : ce que la gestion a changé sur une feuille (envoyée à la personne avec la correction).
export function resumeCorrection(avant, apres, annee, semaine) {
  const tot = (l) => { try { return totauxSemaine(l, annee, semaine).semaine; } catch { return null; } };
  const h = (x) => String(Math.round(x * 100) / 100).replace('.', ',');
  const a = tot(avant.lignes);
  const b = tot(apres.lignes);
  const parts = [];
  if (a && b) for (const k of ['jour', 'nuit', 'voyage']) if (a[k] !== b[k]) parts.push(`heures de ${k} ${h(a[k])} → ${h(b[k])}`);
  const sig = (list, f) => (list || []).map(f).sort().join('|');
  const ligne = (l) => [l.jour, l.plage, l.debut, l.fin, Number(l.h_voyage) || 0, l.poste, l.affaire, l.vehicule, l.equipe].join('/');
  if (sig(avant.lignes, ligne) !== sig(apres.lignes, ligne) && !parts.length) parts.push('horaires ou détails modifiés');
  const abs = (x) => [x.jour, x.type, Number(x.duree)].join(':');
  if (sig(avant.absences, abs) !== sig(apres.absences, abs)) parts.push('absences modifiées');
  const frais = (x) => [x.jour, x.pays, x.repas, x.hotel, x.divers_libelle, Number(x.divers_montant) || 0].join('/');
  if (sig(avant.frais, frais) !== sig(apres.frais, frais)) parts.push('note de frais modifiée');
  return parts.join(' · ') || 'aucun changement de contenu';
}
