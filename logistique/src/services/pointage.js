// Pointage hebdomadaire (modèle CMP-FOR-05) : semaines ISO, calcul des heures au quart d'heure.
// Fonctions pures, sans base : testées dans tests/pointage.test.js.
import { HttpError } from '../utils.js';

const DAY_MS = 86400000;
export const JOURS = ['LUNDI', 'MARDI', 'MERCREDI', 'JEUDI', 'VENDREDI', 'SAMEDI', 'DIMANCHE'];
export const POSTES = ['Jour', 'Matin', 'Ap M', 'Nuit'];
export const NUIT_DEBUT = 22 * 60;   // 22h
export const NUIT_FIN = 6 * 60;      // 6h

const iso = (d) => d.toISOString().slice(0, 10);

// Lundi de la semaine ISO (UTC, sans décalage horaire). Semaine 1 = celle du 4 janvier.
export function lundiIso(annee, semaine) {
  const jan4 = new Date(Date.UTC(annee, 0, 4));
  const lundiS1 = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * DAY_MS);
  return new Date(lundiS1.getTime() + (semaine - 1) * 7 * DAY_MS);
}

// Nombre de semaines ISO d'une année (52 ou 53) : celle du 28 décembre est toujours la dernière.
export function semainesDe(annee) {
  return isoWeekOf(new Date(Date.UTC(annee, 11, 28))).semaine;
}

export function isoWeekOf(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));   // jeudi de la semaine
  const annee = d.getUTCFullYear();
  const semaine = Math.ceil(((d - Date.UTC(annee, 0, 1)) / DAY_MS + 1) / 7);
  return { annee, semaine };
}

// 'AAAA-MM-JJ' (jour local) -> { annee, semaine }
export function semaineDu(jour) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(jour);
  if (!m) throw new HttpError(400, 'Date invalide.');
  return isoWeekOf(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
}

export function checkSemaine(annee, semaine) {
  const a = Number(annee);
  const s = Number(semaine);
  if (!Number.isInteger(a) || a < 2000 || a > 2100) throw new HttpError(400, 'Année invalide.');
  if (!Number.isInteger(s) || s < 1 || s > semainesDe(a)) throw new HttpError(400, `Semaine invalide (1 à ${Number.isInteger(a) ? semainesDe(a) : 53}).`);
  return { annee: a, semaine: s };
}

// Les 7 jours de la semaine : [{ jour: 'AAAA-MM-JJ', nom: 'LUNDI', numero: 20 }]
export function joursDe(annee, semaine) {
  const lundi = lundiIso(annee, semaine);
  return JOURS.map((nom, i) => {
    const d = new Date(lundi.getTime() + i * DAY_MS);
    return { jour: iso(d), nom, numero: d.getUTCDate() };
  });
}

const minutes = (hhmm) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::\d\d)?$/.exec(String(hhmm || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
// Au quart d'heure le plus proche (0,25 h).
export const quart = (h) => Math.round(h * 4) / 4;

// Minutes de [a, b[ qui tombent dans la nuit (22h-6h), a et b en minutes depuis minuit, b pouvant dépasser 24h.
function minutesDeNuit(a, b) {
  let n = 0;
  for (const [x, y] of [[0, NUIT_FIN], [NUIT_DEBUT, 24 * 60 + NUIT_FIN], [24 * 60 + NUIT_DEBUT, 48 * 60]]) {
    n += Math.max(0, Math.min(b, y) - Math.max(a, x));
  }
  return n;
}

// Une plage « de 8h00 à 12h30 ». Si la fin est avant ou égale au début, elle passe minuit (21h -> 00h).
// -> { total, nuit } en heures décimales, ou null si la plage est vide.
export function dureePlage(debut, fin) {
  const a = minutes(debut);
  let b = minutes(fin);
  if (a === null && b === null) return null;
  if (a === null || b === null) throw new HttpError(400, 'Une plage doit avoir une heure de début et une heure de fin.');
  if (b <= a) b += 24 * 60;
  const nuit = minutesDeNuit(a, b);
  return { total: (b - a) / 60, nuit: nuit / 60 };
}

// Totaux d'un jour (ses 2 plages) : voyage, heures de jour, heures de nuit.
// Les heures de voyage sont comprises dans les plages : elles sont retirées des heures de jour
// (puis de nuit si le jour ne suffit pas). Hypothèse à confirmer avec la gestion.
export function totauxJour(plages) {
  let total = 0;
  let nuit = 0;
  let voyage = 0;
  for (const p of plages) {
    const d = dureePlage(p.debut, p.fin);
    if (d) { total += d.total; nuit += d.nuit; }
    voyage += Number(p.h_voyage) || 0;
  }
  if (voyage > total + 1e-9) throw new HttpError(400, 'Les heures de voyage dépassent les heures de la journée.');
  let jour = total - nuit;
  const surJour = Math.min(voyage, jour);
  jour -= surJour;
  nuit -= voyage - surJour;
  return { voyage: quart(voyage), jour: quart(jour), nuit: quart(nuit), total: quart(total) };
}

// Valide et normalise les lignes envoyées par l'écran. -> lignes propres (heures 'HH:MM' ou null).
export function lignesValides(lignes, annee, semaine) {
  if (!Array.isArray(lignes)) throw new HttpError(400, 'Lignes de pointage manquantes.');
  const ok = new Set(joursDe(annee, semaine).map((j) => j.jour));
  const vus = new Set();
  const clean = (v, max) => String(v ?? '').trim().slice(0, max) || null;
  return lignes.map((l) => {
    if (!ok.has(l.jour)) throw new HttpError(400, `Le ${l.jour} n’est pas dans la semaine ${semaine}.`);
    const plage = Number(l.plage);
    if (![1, 2].includes(plage)) throw new HttpError(400, 'Plage inconnue (1 ou 2).');
    if (vus.has(`${l.jour}#${plage}`)) throw new HttpError(400, `Plage ${plage} du ${l.jour} en double.`);
    vus.add(`${l.jour}#${plage}`);
    const d = dureePlage(l.debut, l.fin);
    const voyage = l.h_voyage === '' || l.h_voyage == null ? 0 : Number(String(l.h_voyage).replace(',', '.'));
    if (!Number.isFinite(voyage) || voyage < 0 || voyage > 24 || Math.abs(voyage * 4 - Math.round(voyage * 4)) > 1e-6) {
      throw new HttpError(400, 'Heures de voyage : un nombre au quart d’heure (0,25 ; 0,5 ; 0,75).');
    }
    if (l.poste && !POSTES.includes(l.poste)) throw new HttpError(400, 'Poste inconnu.');
    return {
      jour: l.jour, plage,
      debut: d ? hhmm(minutes(l.debut)) : null,
      fin: d ? hhmm(minutes(l.fin)) : null,
      h_voyage: voyage,
      poste: l.poste || null,
      vehicule: clean(l.vehicule, 80),
      equipe: clean(l.equipe, 200),
      affaire: clean(l.affaire, 200),
    };
  }).filter((l) => l.debut || l.h_voyage || l.affaire || l.vehicule || l.equipe);
}

// Totaux par jour et de la semaine à partir de lignes propres.
export function totauxSemaine(lignes, annee, semaine) {
  const parJour = {};
  const tot = { voyage: 0, jour: 0, nuit: 0, total: 0 };
  for (const j of joursDe(annee, semaine)) {
    const t = totauxJour(lignes.filter((l) => l.jour === j.jour));
    parJour[j.jour] = t;
    for (const k of Object.keys(tot)) tot[k] += t[k];
  }
  return { parJour, semaine: tot };
}

// ── Note de frais ─────────────────────────────────────────────────────────
// Forfaits rappelés sur la feuille CMP-FOR-05 : à confirmer avec la gestion avant la mise en service.
export const FORFAITS = { repas: 20.7, hotel: 55.1, hotel_paris: 74.3 };
export const PAYS = ['Suisse', 'Allemagne', 'Autre'];   // vide = France
export const HOTELS = ['standard', 'paris'];            // paris = Paris et départements 92, 93, 94

// Valide les frais envoyés par l'écran (un enregistrement par jour avec au moins une dépense).
export function fraisValides(frais, annee, semaine) {
  if (frais === undefined) return undefined;
  if (!Array.isArray(frais)) throw new HttpError(400, 'Frais invalides.');
  const ok = new Set(joursDe(annee, semaine).map((j) => j.jour));
  const vus = new Set();
  const clean = (v, max) => String(v ?? '').trim().slice(0, max) || null;
  return frais.map((f) => {
    if (!ok.has(f.jour)) throw new HttpError(400, `Frais : le ${f.jour} n’est pas dans la semaine ${semaine}.`);
    if (vus.has(f.jour)) throw new HttpError(400, `Frais du ${f.jour} en double.`);
    vus.add(f.jour);
    if (f.pays && !PAYS.includes(f.pays)) throw new HttpError(400, 'Pays inconnu.');
    if (f.hotel && !HOTELS.includes(f.hotel)) throw new HttpError(400, 'Type d’hôtel inconnu.');
    const raw = f.divers_montant === '' || f.divers_montant == null ? 0 : Number(String(f.divers_montant).replace(',', '.'));
    if (!Number.isFinite(raw) || raw < 0 || raw > 10000) throw new HttpError(400, 'Frais divers : un montant entre 0 et 10 000 €.');
    return {
      jour: f.jour, pays: f.pays || null, pays_autre: f.pays === 'Autre' ? clean(f.pays_autre, 60) : null,
      repas: !!f.repas, hotel: f.hotel || null, divers_libelle: clean(f.divers_libelle, 100), divers_montant: Math.round(raw * 100) / 100,
    };
  }).filter((f) => f.pays || f.repas || f.hotel || f.divers_libelle || f.divers_montant);
}

export const montantsFrais = (f) => {
  const repas = f.repas ? FORFAITS.repas : 0;
  const hotel = f.hotel === 'paris' ? FORFAITS.hotel_paris : f.hotel === 'standard' ? FORFAITS.hotel : 0;
  const divers = Number(f.divers_montant) || 0;
  return { repas, hotel, divers, total: Math.round((repas + hotel + divers) * 100) / 100 };
};
