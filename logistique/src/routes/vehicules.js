// Véhicules : parc, échéances (contrôle technique…), prise/retour avec kilométrage,
// dernier utilisateur, planning de réservations. Rôles de l'app « vehicules » du Hub :
// user (réserve, prend, rend) et gestionnaire (gère le parc, reçoit les rappels).
import { Router } from 'express';
import express from 'express';
import ExcelJS from 'exceljs';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { personnel, normNom } from '../services/personnel.js';
import { HttpError, wrap } from '../utils.js';
import { logHistory, historyOf, updateRecord } from '../services/modifs.js';
import { labelsPdf, qrPng, FORMATS, formatKey, perPage } from '../services/labels.js';

const router = Router();
const user = requireApp('vehicules', 'user');
const manager = requireApp('vehicules', 'gestionnaire');
const clean = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const TZ = 'Europe/Paris';
const ALERT_DAYS = 30;
const ECHEANCES = [
  ['controle_technique', 'Contrôle technique', 'date_controle_technique'],
  ['pollution', 'Contrôle pollution', 'date_controle_pollution'],
  ['assurance', 'Assurance', 'date_assurance'],
  ['entretien', 'Entretien', 'date_entretien'],
];
const ETATS = ['disponible', 'en_maintenance', 'hors_service'];

// "ed 760 pm" -> "ED-760-PM" (format SIV) ; autres formats : majuscules, sans espaces de bord.
export function normPlaque(v) {
  const raw = clean(v);
  if (!raw) return null;
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = /^([A-Z]{2})(\d{3})([A-Z]{2})$/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw.toUpperCase();
}
function toDate(v, label) {
  const s = clean(v);
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) throw new HttpError(400, `${label} : date invalide (attendu AAAA-MM-JJ).`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1) throw new HttpError(400, `${label} : date inexistante.`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}
const toKm = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
  if (!Number.isInteger(n) || n < 0 || n > 3000000) throw new HttpError(400, `${label} : nombre entier de kilomètres attendu.`);
  return n;
};
const parisToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ }); // AAAA-MM-JJ
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const fmtDate = (d) => new Date(d).toLocaleString('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// Échéances d'un véhicule : retard / urgent (≤ 7 j) / bientôt (≤ 30 j) / ok / inconnue.
export function echeancesOf(v, today = parisToday()) {
  return ECHEANCES.map(([type, label, col]) => {
    const date = v[col] ? String(v[col]).slice(0, 10) : null;
    if (!date) return { type, label, date: null, jours: null, niveau: 'inconnue' };
    const jours = daysBetween(today, date);
    return { type, label, date, jours, niveau: jours < 0 ? 'retard' : jours <= 7 ? 'urgent' : jours <= ALERT_DAYS ? 'bientot' : 'ok' };
  });
}

const LIST_SQL = `
  SELECT v.*,
    (SELECT row_to_json(u) FROM (SELECT user_nom, debut, km_debut, affaire FROM vehicule_usages WHERE vehicule_id = v.id AND fin IS NULL) u) AS en_cours,
    (SELECT row_to_json(u) FROM (SELECT user_nom, debut, fin, km_debut, km_fin, affaire, cloture_par_nom FROM vehicule_usages WHERE vehicule_id = v.id ORDER BY debut DESC LIMIT 1) u) AS dernier_usage,
    (SELECT row_to_json(r) FROM (SELECT id, user_nom, debut, fin FROM vehicule_reservations WHERE vehicule_id = v.id AND statut = 'active' AND fin > now() ORDER BY debut LIMIT 1) r) AS prochaine_reservation
  FROM vehicules v`;

const withEcheances = (rows, role) => rows.map((v) => ({ ...v, echeances: role === 'gestionnaire' ? echeancesOf(v) : undefined }));

// ── Parc ─────────────────────────────────────────────────
router.get('/me', user, (req, res) => res.json({ user: req.user }));

// Staff list (QHSE personnel, else Hub accounts) for the "booked for" picker.
router.get('/personnel', user, wrap(async (req, res) => {
  const p = await personnel(req);
  res.json({ personnel: p ? p.rows : [], source: p ? p.source : null });
}));

router.get('/', user, wrap(async (req, res) => {
  const where = req.query.inactifs === '1' ? '' : 'WHERE v.actif';
  const { rows } = await pool.query(`${LIST_SQL} ${where} ORDER BY lower(v.modele), v.plaque`);
  res.json(withEcheances(rows, req.user.role));
}));

// Rappels (contrôle technique…) : réservés au gestionnaire du parc. Utilisés par le Hub.
router.get('/alertes', manager, wrap(async (_req, res) => {
  const { rows } = await pool.query(`SELECT * FROM vehicules WHERE actif`);
  const items = [];
  for (const v of rows) {
    for (const e of echeancesOf(v)) {
      if (['retard', 'urgent', 'bientot'].includes(e.niveau)) {
        items.push({ code: v.code, plaque: v.plaque, modele: v.modele, attribution: v.attribution, type: e.type, label: e.label, date: e.date, jours: e.jours, niveau: e.niveau });
      }
    }
  }
  items.sort((a, b) => a.jours - b.jours);
  const manquantes = rows.filter((v) => echeancesOf(v).slice(0, 2).some((e) => e.niveau === 'inconnue')).map((v) => ({ code: v.code, plaque: v.plaque }));
  res.json({
    jours_alerte: ALERT_DAYS,
    retard: items.filter((i) => i.niveau === 'retard').length,
    bientot: items.filter((i) => i.niveau !== 'retard').length,
    total: items.length,
    items,
    dates_a_renseigner: manquantes,
  });
}));

router.post('/', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const plaque = normPlaque(b.plaque);
  if (!plaque) throw new HttpError(400, 'La plaque d’immatriculation est obligatoire.');
  const { rows } = await pool.query(
    `INSERT INTO vehicules (code, plaque, modele, attribution, etat, date_controle_technique, date_controle_pollution, date_assurance,
                            date_entretien, kilometrage, notes, created_by_id, created_by_nom, charge_utile_kg)
     VALUES ('V' || lpad(nextval('seq_vehicule')::text, 5, '0'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
    [plaque, clean(b.modele), clean(b.attribution), ETATS.includes(b.etat) ? b.etat : 'disponible',
      toDate(b.date_controle_technique, 'Contrôle technique'), toDate(b.date_controle_pollution, 'Contrôle pollution'),
      toDate(b.date_assurance, 'Assurance'), toDate(b.date_entretien, 'Entretien'), toKm(b.kilometrage, 'Kilométrage'),
      clean(b.notes), req.user.id, req.user.nom, toKm(b.charge_utile_kg, 'Charge utile')]
  ).catch((err) => {
    if (err.code === '23505') throw new HttpError(409, `La plaque ${plaque} existe déjà.`);
    throw err;
  });
  await logHistory(pool, { entite: 'vehicule', id: rows[0].id, action: 'creation', changes: { plaque: { de: null, vers: plaque } }, user: req.user });
  res.status(201).json(rows[0]);
}));

const VEH_FIELDS = {
  plaque: (v) => normPlaque(v) || (() => { throw new HttpError(400, 'La plaque est obligatoire.'); })(),
  modele: clean,
  attribution: clean,
  etat: (v) => (ETATS.includes(v) ? v : (() => { throw new HttpError(400, 'État invalide.'); })()),
  date_controle_technique: (v) => toDate(v, 'Contrôle technique'),
  date_controle_pollution: (v) => toDate(v, 'Contrôle pollution'),
  date_assurance: (v) => toDate(v, 'Assurance'),
  date_entretien: (v) => toDate(v, 'Entretien'),
  kilometrage: (v) => toKm(v, 'Kilométrage'),
  charge_utile_kg: (v) => toKm(v, 'Charge utile'),
  notes: clean,
  actif: (v) => !!v,
};

router.patch('/:id(\\d+)', manager, wrap(async (req, res) => {
  const changes = {};
  for (const [f, fn] of Object.entries(VEH_FIELDS)) if (f in (req.body || {})) changes[f] = fn(req.body[f]);
  if (!Object.keys(changes).length) throw new HttpError(400, 'Rien à modifier.');
  const row = await updateRecord('vehicule', req.params.id, changes, req.user, { version: req.body.version })
    .catch((err) => {
      if (err.code === '23505') throw new HttpError(409, 'Cette plaque existe déjà.');
      throw err.status === 404 ? new HttpError(404, 'Véhicule introuvable') : err;
    });
  res.json(row);
}));

// ── Import Excel (colonnes : immatriculation, modèle, attribution, contrôle pollution / technique…) ──
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const COLS = [
  ['plaque', (h) => /immatric|plaque/.test(h)],
  ['modele', (h) => /^modele|^marque|^vehicule$/.test(h)],
  ['attribution', (h) => /attribu|affect|conducteur/.test(h)],
  ['date_controle_pollution', (h) => /pollution/.test(h)],
  ['date_controle_technique', (h) => /technique|\bct\b/.test(h)],
  ['date_assurance', (h) => /assurance/.test(h)],
  ['date_entretien', (h) => /entretien|revision/.test(h)],
  ['kilometrage', (h) => /kilom|^km$/.test(h)],
];
const cellText = (c) => {
  const v = c.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return String(v.result ?? v.text ?? '');
  return String(v).trim();
};

export async function importVehicules(buffer, user, { maj = false } = {}) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw new HttpError(400, 'Fichier Excel (.xlsx) illisible.'); }
  const ws = wb.worksheets[0];
  if (!ws) throw new HttpError(400, 'Le classeur est vide.');
  let headerRow = 0;
  const col = {};
  for (let r = 1; r <= Math.min(ws.rowCount, 10) && !headerRow; r++) {
    const found = {};
    ws.getRow(r).eachCell({ includeEmpty: false }, (c, n) => {
      const h = norm(cellText(c));
      for (const [key, test] of COLS) if (!(key in found) && h && test(h)) found[key] = n;
    });
    if ('plaque' in found) { headerRow = r; Object.assign(col, found); }
  }
  if (!headerRow) throw new HttpError(400, 'Colonne « N° d’immatriculation » introuvable dans les 10 premières lignes.');

  const report = { crees: 0, mis_a_jour: 0, ignores: 0, erreurs: [] };
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const get = (k) => (k in col ? cellText(ws.getRow(r).getCell(col[k])) : '');
    const rawPlaque = get('plaque');
    if (/immatric|plaque/.test(norm(rawPlaque))) continue; // titre répété (cellules fusionnées)
    const plaque = normPlaque(rawPlaque);
    if (!plaque) continue;
    try {
      const data = {
        modele: clean(get('modele')), attribution: clean(get('attribution')),
        date_controle_technique: toDate(get('date_controle_technique'), 'Contrôle technique'),
        date_controle_pollution: toDate(get('date_controle_pollution'), 'Contrôle pollution'),
        date_assurance: toDate(get('date_assurance'), 'Assurance'), date_entretien: toDate(get('date_entretien'), 'Entretien'),
        kilometrage: toKm(get('kilometrage'), 'Kilométrage'),
      };
      const ex = await pool.query(`SELECT id, version FROM vehicules WHERE upper(replace(replace(plaque, '-', ''), ' ', '')) = $1`, [plaque.replace(/[^A-Z0-9]/g, '')]);
      if (ex.rows[0]) {
        if (!maj) { report.ignores++; continue; }
        const changes = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null));
        if (Object.keys(changes).length) await updateRecord('vehicule', ex.rows[0].id, changes, user);
        report.mis_a_jour++;
        continue;
      }
      const ins = await pool.query(
        `INSERT INTO vehicules (code, plaque, modele, attribution, date_controle_technique, date_controle_pollution, date_assurance,
                                date_entretien, kilometrage, created_by_id, created_by_nom)
         VALUES ('V' || lpad(nextval('seq_vehicule')::text, 5, '0'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [plaque, data.modele, data.attribution, data.date_controle_technique, data.date_controle_pollution, data.date_assurance,
          data.date_entretien, data.kilometrage, user.id, user.nom]);
      await logHistory(pool, { entite: 'vehicule', id: ins.rows[0].id, action: 'creation', changes: { plaque: { de: null, vers: plaque }, source: { de: null, vers: 'import Excel' } }, user });
      report.crees++;
    } catch (err) {
      report.erreurs.push({ ligne: r, plaque, message: err.status ? err.message : 'Erreur interne' });
    }
  }
  return report;
}

router.post('/import', manager, express.raw({ type: '*/*', limit: '8mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Envoyez le fichier .xlsx.');
  res.json(await importVehicules(req.body, req.user, { maj: req.query.maj === '1' }));
}));

// ── Export Excel : le parc (avec échéances) et l'historique des utilisations ──
router.get('/export.xlsx', manager, wrap(async (_req, res) => {
  const wb = new ExcelJS.Workbook();
  const { rows } = await pool.query(`${LIST_SQL} ORDER BY lower(v.modele), v.plaque`);
  const NIV = { retard: 'EN RETARD', urgent: 'Sous 7 jours', bientot: 'Sous 30 jours', ok: '', inconnue: 'À renseigner' };
  const s1 = wb.addWorksheet('Parc');
  s1.columns = [
    { header: 'Code', key: 'code', width: 10 }, { header: 'Plaque', key: 'plaque', width: 14 }, { header: 'Modèle', key: 'modele', width: 24 },
    { header: 'Attribué à', key: 'attribution', width: 22 }, { header: 'État', key: 'etat', width: 16 }, { header: 'Dans le parc', key: 'actif', width: 12 },
    { header: 'Kilométrage', key: 'km', width: 12 }, { header: 'En ce moment', key: 'encours', width: 24 }, { header: 'Dernier utilisateur', key: 'dernier', width: 24 },
    { header: 'Dernière utilisation', key: 'dernierdate', width: 18 },
    { header: 'Contrôle technique', key: 'ct', width: 16 }, { header: 'Alerte CT', key: 'ctn', width: 14 },
    { header: 'Contrôle pollution', key: 'po', width: 16 }, { header: 'Alerte pollution', key: 'pon', width: 14 },
    { header: 'Assurance', key: 'as', width: 14 }, { header: 'Entretien', key: 'en', width: 14 },
  ];
  for (const v of rows) {
    const e = Object.fromEntries(echeancesOf(v).map((x) => [x.type, x]));
    s1.addRow({
      code: v.code, plaque: v.plaque, modele: v.modele, attribution: v.attribution, etat: v.etat.replace('_', ' '), actif: v.actif ? 'oui' : 'non',
      km: v.kilometrage, encours: v.en_cours ? v.en_cours.user_nom : '', dernier: v.dernier_usage?.user_nom || '',
      dernierdate: v.dernier_usage ? new Date(v.dernier_usage.debut) : null,
      ct: v.date_controle_technique ? new Date(`${v.date_controle_technique}T12:00:00`) : null, ctn: NIV[e.controle_technique.niveau],
      po: v.date_controle_pollution ? new Date(`${v.date_controle_pollution}T12:00:00`) : null, pon: NIV[e.pollution.niveau],
      as: v.date_assurance ? new Date(`${v.date_assurance}T12:00:00`) : null, en: v.date_entretien ? new Date(`${v.date_entretien}T12:00:00`) : null,
    });
  }
  for (const c of ['dernierdate']) s1.getColumn(c).numFmt = 'dd/mm/yyyy hh:mm';
  for (const c of ['ct', 'po', 'as', 'en']) s1.getColumn(c).numFmt = 'dd/mm/yyyy';
  s1.getRow(1).font = { bold: true };
  s1.views = [{ state: 'frozen', ySplit: 1 }];
  const s2 = wb.addWorksheet('Utilisations');
  s2.columns = [
    { header: 'Plaque', key: 'plaque', width: 14 }, { header: 'Qui', key: 'qui', width: 24 }, { header: 'Début', key: 'debut', width: 18 }, { header: 'Fin', key: 'fin', width: 18 },
    { header: 'Km départ', key: 'kd', width: 11 }, { header: 'Km retour', key: 'kf', width: 11 }, { header: 'Km parcourus', key: 'kp', width: 13 },
    { header: 'Affaire', key: 'aff', width: 16 }, { header: 'Commentaire', key: 'com', width: 30 }, { header: 'Clôturé par', key: 'clo', width: 22 },
  ];
  const us = await pool.query(
    `SELECT u.*, v.plaque FROM vehicule_usages u JOIN vehicules v ON v.id = u.vehicule_id ORDER BY u.debut DESC LIMIT 20000`);
  for (const u of us.rows) {
    s2.addRow({ plaque: u.plaque, qui: u.user_nom, debut: new Date(u.debut), fin: u.fin ? new Date(u.fin) : null, kd: u.km_debut, kf: u.km_fin,
      kp: u.km_fin !== null && u.km_debut !== null ? u.km_fin - u.km_debut : null, aff: u.affaire, com: u.commentaire, clo: u.cloture_par_nom });
  }
  s2.getColumn('debut').numFmt = 'dd/mm/yyyy hh:mm';
  s2.getColumn('fin').numFmt = 'dd/mm/yyyy hh:mm';
  s2.getRow(1).font = { bold: true };
  s2.views = [{ state: 'frozen', ySplit: 1 }];
  const s3 = wb.addWorksheet('Réservations');
  s3.columns = [
    { header: 'Plaque', key: 'plaque', width: 14 }, { header: 'Pour', key: 'pour', width: 24 }, { header: 'Du', key: 'du', width: 18 }, { header: 'Au', key: 'au', width: 18 },
    { header: 'Affaire', key: 'aff', width: 16 }, { header: 'Motif', key: 'motif', width: 30 }, { header: 'Statut', key: 'statut', width: 10 }, { header: 'Réservé par', key: 'par', width: 24 },
  ];
  const rs = await pool.query(`SELECT r.*, v.plaque FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id ORDER BY r.debut DESC LIMIT 20000`);
  for (const r of rs.rows) {
    s3.addRow({ plaque: r.plaque, pour: r.user_nom, du: new Date(r.debut), au: new Date(r.fin), aff: r.affaire, motif: r.motif, statut: { active: 'confirmée', en_attente: 'en attente', refusee: 'refusée' }[r.statut] || 'annulée', par: r.created_by_nom });
  }
  s3.getColumn('du').numFmt = 'dd/mm/yyyy hh:mm';
  s3.getColumn('au').numFmt = 'dd/mm/yyyy hh:mm';
  s3.getRow(1).font = { bold: true };
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', 'attachment; filename="vehicules.xlsx"');
  await wb.xlsx.write(res);
  res.end();
}));

// ── Planning (réservations) ──────────────────────────────
const RESA_SQL = `
  SELECT r.*, v.code AS vehicule_code, v.plaque, v.modele
    FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id`;

// Le planning montre les réservations confirmées ET celles en attente (elles bloquent le créneau).
// Avec moi=1, on voit aussi ses demandes refusées des 3 derniers jours (la raison est affichée) tant qu'on ne les a pas fermées.
router.get('/reservations', user, wrap(async (req, res) => {
  const moi = req.query.moi === '1';
  const params = moi ? [req.user.id] : [];
  const where = [moi ? "(r.statut IN ('active', 'en_attente') OR (r.statut = 'refusee' AND r.decide_at > now() - interval '3 days' AND NOT EXISTS (SELECT 1 FROM notif_vues n WHERE n.user_id = $1 AND n.cle = 'resa:' || r.id || ':refusee')))" : "r.statut IN ('active', 'en_attente')"];
  const du = req.query.du ? new Date(String(req.query.du)) : null;
  const au = req.query.au ? new Date(String(req.query.au)) : null;
  if ((du && Number.isNaN(du.getTime())) || (au && Number.isNaN(au.getTime()))) throw new HttpError(400, 'Dates invalides.');
  if (du) { params.push(du.toISOString()); where.push(`r.fin > $${params.length}`); }
  if (au) { params.push(au.toISOString()); where.push(`r.debut < $${params.length}`); }
  if (req.query.vehicule) { params.push(Number(req.query.vehicule)); where.push(`r.vehicule_id = $${params.length}`); }
  if (req.query.moi === '1') { params.push(req.user.id); where.push(`r.user_id = $${params.length}`); }
  const { rows } = await pool.query(`${RESA_SQL} WHERE ${where.join(' AND ')} ORDER BY r.debut LIMIT 1000`, params);
  res.json(rows);
}));

function parseSlot(b) {
  const debut = new Date(b.debut);
  const fin = new Date(b.fin);
  if (Number.isNaN(debut.getTime()) || Number.isNaN(fin.getTime())) throw new HttpError(400, 'Indiquez le début et la fin de la réservation.');
  if (fin <= debut) throw new HttpError(400, 'La fin doit être après le début.');
  if (fin - debut > 92 * 86400000) throw new HttpError(400, 'Une réservation ne peut pas dépasser 3 mois.');
  return { debut: debut.toISOString(), fin: fin.toISOString() };
}

// Under the vehicle's lock: two people booking the same slot together cannot both win.
async function lockedVehicle(client, id) {
  const { rows } = await client.query('SELECT * FROM vehicules WHERE id = $1 FOR UPDATE', [Number(id)]);
  if (!rows[0]) throw new HttpError(404, 'Véhicule introuvable');
  return rows[0];
}
async function assertFree(client, vehiculeId, slot, ignoreId = null) {
  const { rows } = await client.query(
    `SELECT user_nom, debut, fin FROM vehicule_reservations
      WHERE vehicule_id = $1 AND statut IN ('active', 'en_attente') AND debut < $3 AND fin > $2 AND id <> COALESCE($4, 0) ORDER BY debut LIMIT 1`,
    [vehiculeId, slot.debut, slot.fin, ignoreId]);
  if (rows[0]) throw new HttpError(409, `Déjà réservé (ou demandé) par ${rows[0].user_nom} du ${fmtDate(rows[0].debut)} au ${fmtDate(rows[0].fin)}.`);
}

router.post('/:id(\\d+)/reservations', user, wrap(async (req, res) => {
  const b = req.body || {};
  const slot = parseSlot(b);
  // Booked for: a person picked from the staff list (anyone may book for a colleague; the booking
  // keeps who entered it), or a free name (outside staff) for a manager only. Default: yourself.
  let pour = req.user.nom;
  let pourId = req.user.id;
  if (clean(b.pour_ref)) {
    const p = await personnel(req);
    const hit = p && p.rows.find((x) => x.ref === clean(b.pour_ref));
    if (!hit) throw new HttpError(p ? 400 : 503, p ? 'Personne introuvable dans la liste du personnel.' : 'La liste du personnel n’est pas disponible pour le moment. Réessayez.');
    pour = hit.nom;
    pourId = hit.ref === `hub:${req.user.id}` || normNom(hit.nom) === normNom(req.user.nom) ? req.user.id : null;
  } else if (req.user.role === 'gestionnaire' && clean(b.pour)) {
    pour = clean(b.pour); pourId = null;
  }
  // Un gestionnaire réserve directement ; la demande de tout autre utilisateur attend sa confirmation.
  const statut = req.user.role === 'gestionnaire' ? 'active' : 'en_attente';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const v = await lockedVehicle(client, req.params.id);
    if (!v.actif || v.etat !== 'disponible') throw new HttpError(409, `Ce véhicule n’est pas réservable (${v.actif ? v.etat.replace('_', ' ') : 'retiré du parc'}).`);
    if (new Date(slot.fin) < new Date()) throw new HttpError(400, 'Cette période est déjà passée.');
    await assertFree(client, v.id, slot);
    const { rows } = await client.query(
      `INSERT INTO vehicule_reservations (vehicule_id, user_id, user_nom, debut, fin, affaire, motif, created_by_id, created_by_nom, statut, decide_par_nom, decide_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [v.id, pourId, pour, slot.debut, slot.fin, clean(b.affaire), clean(b.motif), req.user.id, req.user.nom, statut, statut === 'active' ? req.user.nom : null, statut === 'active' ? new Date().toISOString() : null]);
    await logHistory(client, { entite: 'vehicule', id: v.id, action: 'reservation', changes: { [statut === 'active' ? 'reservation' : 'reservation_demandee']: { de: null, vers: `${pour} · ${fmtDate(slot.debut)} → ${fmtDate(slot.fin)}` } }, user: req.user });
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

async function ownResa(client, id, u) {
  const { rows } = await client.query('SELECT * FROM vehicule_reservations WHERE id = $1 FOR UPDATE', [Number(id)]);
  const r = rows[0];
  if (!r) throw new HttpError(404, 'Réservation introuvable');
  if (!['active', 'en_attente'].includes(r.statut)) throw new HttpError(409, r.statut === 'refusee' ? 'Cette demande a été refusée.' : 'Cette réservation est annulée.');
  if (u.role !== 'gestionnaire' && r.created_by_id !== u.id && r.user_id !== u.id) {
    throw new HttpError(403, `Cette réservation est au nom de ${r.user_nom} : seul lui (ou un gestionnaire) peut la modifier.`);
  }
  return r;
}

router.patch('/reservations/:rid(\\d+)', user, wrap(async (req, res) => {
  const b = req.body || {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(4, 0)');
    const r = await ownResa(client, req.params.rid, req.user);
    await lockedVehicle(client, r.vehicule_id);
    if (b.version !== undefined && Number(b.version) !== r.version) {
      throw new HttpError(409, 'Cette réservation vient d’être modifiée par quelqu’un d’autre : rouvrez-la.');
    }
    const slot = parseSlot({ debut: b.debut ?? r.debut, fin: b.fin ?? r.fin });
    await assertFree(client, r.vehicule_id, slot, r.id);
    // Changer les dates d'une réservation confirmée la remet en attente (sauf pour un gestionnaire).
    const moved = new Date(slot.debut).getTime() !== new Date(r.debut).getTime() || new Date(slot.fin).getTime() !== new Date(r.fin).getTime();
    const back = r.statut === 'active' && moved && req.user.role !== 'gestionnaire';
    const { rows } = await client.query(
      `UPDATE vehicule_reservations SET debut = $1, fin = $2, affaire = $3, motif = $4, statut = $6, version = version + 1 WHERE id = $5 RETURNING *`,
      [slot.debut, slot.fin, 'affaire' in b ? clean(b.affaire) : r.affaire, 'motif' in b ? clean(b.motif) : r.motif, r.id, back ? 'en_attente' : r.statut]);
    await logHistory(client, { entite: 'vehicule', id: r.vehicule_id, action: 'reservation', changes: { reservation: { de: `${fmtDate(r.debut)} → ${fmtDate(r.fin)}`, vers: `${fmtDate(slot.debut)} → ${fmtDate(slot.fin)}` } }, user: req.user });
    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// À confirmer : la file d'attente du gestionnaire (les plus anciennes demandes d'abord).
router.get('/reservations/a-confirmer', manager, wrap(async (_req, res) => {
  const { rows } = await pool.query(`${RESA_SQL} WHERE r.statut = 'en_attente' AND r.fin > now() ORDER BY r.created_at LIMIT 200`);
  res.json(rows);
}));

async function decide(req, res, statut) {
  const motif = clean((req.body || {}).motif);
  if (statut === 'refusee' && !motif) throw new HttpError(400, 'Indiquez la raison du refus : le demandeur la verra.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: found } = await client.query('SELECT * FROM vehicule_reservations WHERE id = $1 FOR UPDATE', [Number(req.params.rid)]);
    const r = found[0];
    if (!r) throw new HttpError(404, 'Réservation introuvable');
    if (r.statut !== 'en_attente') throw new HttpError(409, r.statut === 'active' ? 'Cette réservation est déjà confirmée.' : `Cette demande est déjà « ${r.statut === 'refusee' ? 'refusée' : 'annulée'} ».`);
    const v = await lockedVehicle(client, r.vehicule_id);
    if (statut === 'active') {
      if (!v.actif || v.etat !== 'disponible') throw new HttpError(409, `Ce véhicule n’est plus réservable (${v.actif ? v.etat.replace('_', ' ') : 'retiré du parc'}) : refusez la demande en expliquant pourquoi.`);
      if (new Date(r.fin) < new Date()) throw new HttpError(409, 'Cette période est déjà passée : refusez la demande.');
    }
    await client.query(
      `UPDATE vehicule_reservations SET statut = $1, decide_par_nom = $2, decide_at = now(), motif_refus = $3, version = version + 1 WHERE id = $4`,
      [statut, req.user.nom, statut === 'refusee' ? motif : null, r.id]);
    await logHistory(client, { entite: 'vehicule', id: r.vehicule_id, action: 'reservation', changes: { [statut === 'active' ? 'reservation_confirmee' : 'reservation_refusee']: { de: `${r.user_nom} · ${fmtDate(r.debut)} → ${fmtDate(r.fin)}`, vers: statut === 'refusee' ? motif : null } }, user: req.user });
    await client.query('COMMIT');
    res.json({ ok: true, statut });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
router.post('/reservations/:rid(\\d+)/confirmer', manager, wrap((req, res) => decide(req, res, 'active')));
router.post('/reservations/:rid(\\d+)/refuser', manager, wrap((req, res) => decide(req, res, 'refusee')));

router.post('/reservations/:rid(\\d+)/annuler', user, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await ownResa(client, req.params.rid, req.user);
    await client.query(`UPDATE vehicule_reservations SET statut = 'annulee', annulee_par_nom = $1, annulee_at = now(), version = version + 1 WHERE id = $2`, [req.user.nom, r.id]);
    await logHistory(client, { entite: 'vehicule', id: r.vehicule_id, action: 'reservation', changes: { reservation_annulee: { de: `${r.user_nom} · ${fmtDate(r.debut)} → ${fmtDate(r.fin)}`, vers: null } }, user: req.user });
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ── Prise / retour ───────────────────────────────────────
// Prise : refusée si quelqu'un l'a déjà (sauf `forcer` : oubli de retour, clôturé au nom de celui qui prend)
// ou si une réservation d'une autre personne commence dans l'heure. Une seule sortie en cours par véhicule.
router.post('/:id(\\d+)/prise', user, wrap(async (req, res) => {
  const b = req.body || {};
  const kmDebut = toKm(b.km_debut, 'Kilométrage de départ');
  const forcer = b.forcer === true || b.forcer === 'true';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const v = await lockedVehicle(client, req.params.id);
    if (!v.actif || v.etat !== 'disponible') throw new HttpError(409, `Ce véhicule n’est pas disponible (${v.actif ? v.etat.replace('_', ' ') : 'retiré du parc'}).`);
    const open = (await client.query('SELECT * FROM vehicule_usages WHERE vehicule_id = $1 AND fin IS NULL', [v.id])).rows[0];
    if (open) {
      if (open.user_id === req.user.id) throw new HttpError(409, 'Vous avez déjà ce véhicule. Rendez-le d’abord pour le reprendre.');
      if (!forcer) {
        const e = new HttpError(409, `${open.user_nom} l’a pris le ${fmtDate(open.debut)} et ne l’a pas rendu. S’il est bien revenu, confirmez pour le prendre.`);
        e.code = 'DEJA_PRIS';
        throw e;
      }
      await client.query(
        `UPDATE vehicule_usages SET fin = now(), cloture_par_nom = $1, cloture_note = 'Retour non saisi : clôturé à la prise du véhicule par ' || $1 WHERE id = $2`,
        [req.user.nom, open.id]);
    }
    if (!forcer) {
      const soon = (await client.query(
        `SELECT user_nom, debut, fin FROM vehicule_reservations
          WHERE vehicule_id = $1 AND statut IN ('active', 'en_attente') AND debut < now() + interval '1 hour' AND fin > now()
            AND COALESCE(user_id, 0) <> $2 AND user_nom <> $3 ORDER BY debut LIMIT 1`, [v.id, req.user.id, req.user.nom])).rows[0];
      if (soon) {
        const e = new HttpError(409, `Réservé par ${soon.user_nom} du ${fmtDate(soon.debut)} au ${fmtDate(soon.fin)}. Le prendre quand même ?`);
        e.code = 'RESERVE';
        throw e;
      }
    }
    if (kmDebut !== null && v.kilometrage !== null && kmDebut < v.kilometrage) {
      throw new HttpError(400, `Kilométrage inférieur au dernier relevé (${v.kilometrage} km). Vérifiez le compteur.`);
    }
    const km = kmDebut ?? v.kilometrage;
    const { rows } = await client.query(
      `INSERT INTO vehicule_usages (vehicule_id, user_id, user_nom, km_debut, affaire, commentaire, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [v.id, req.user.id, req.user.nom, km, clean(b.affaire), clean(b.commentaire), b.source === 'telephone' ? 'telephone' : 'hub']);
    if (kmDebut !== null && kmDebut !== v.kilometrage) await client.query('UPDATE vehicules SET kilometrage = $1 WHERE id = $2', [kmDebut, v.id]);
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') throw new HttpError(409, 'Quelqu’un vient de prendre ce véhicule. Actualisez la page.');
    throw err;
  } finally {
    client.release();
  }
}));

router.post('/:id(\\d+)/retour', user, wrap(async (req, res) => {
  const b = req.body || {};
  const kmFin = toKm(b.km_fin, 'Kilométrage de retour');
  if (kmFin === null) throw new HttpError(400, 'Indiquez le kilométrage au compteur au retour.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const v = await lockedVehicle(client, req.params.id);
    const open = (await client.query('SELECT * FROM vehicule_usages WHERE vehicule_id = $1 AND fin IS NULL', [v.id])).rows[0];
    if (!open) throw new HttpError(409, 'Ce véhicule n’est pas sorti (déjà rendu ?).');
    if (open.user_id !== req.user.id && req.user.role !== 'gestionnaire') {
      throw new HttpError(403, `C’est ${open.user_nom} qui l’a pris : seul lui (ou un gestionnaire) peut le rendre.`);
    }
    if (open.km_debut !== null && kmFin < open.km_debut) throw new HttpError(400, `Le retour (${kmFin} km) ne peut pas être inférieur au départ (${open.km_debut} km).`);
    const { rows } = await client.query(
      `UPDATE vehicule_usages SET fin = now(), km_fin = $1, commentaire = COALESCE($2, commentaire),
              cloture_par_nom = CASE WHEN user_id = $3 THEN NULL ELSE $4 END WHERE id = $5 RETURNING *`,
      [kmFin, clean(b.commentaire), req.user.id, req.user.nom, open.id]);
    await client.query('UPDATE vehicules SET kilometrage = GREATEST(COALESCE(kilometrage, 0), $1) WHERE id = $2', [kmFin, v.id]);
    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ── Étiquettes QR des véhicules (pare-soleil) ────────────
router.get('/etiquettes/formats', user, (_req, res) =>
  res.json(Object.entries(FORMATS).map(([key, f]) => ({ key, nom: f.nom, par_page: f.cols * f.rows }))));

router.get('/etiquettes.pdf', manager, wrap(async (req, res) => {
  const codes = String(req.query.codes || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!codes.length || codes.some((c) => !/^V\d{5,}$/.test(c))) throw new HttpError(400, 'Codes invalides (ex. V00001).');
  const copies = req.query.copies === undefined ? 1 : Number(req.query.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 50) throw new HttpError(400, 'Nombre d’exemplaires : de 1 à 50.');
  if (codes.length * copies > 500) throw new HttpError(400, '500 étiquettes au maximum à la fois.');
  const fmt = formatKey(req.query.format || 'a4_8');
  if (!fmt) throw new HttpError(400, 'Format d’étiquette inconnu.');
  const depart = req.query.depart === undefined ? 1 : Number(req.query.depart);
  if (!Number.isInteger(depart) || depart < 1 || depart > perPage(fmt)) throw new HttpError(400, `Case de départ : de 1 à ${perPage(fmt)}.`);
  const { rows } = await pool.query("SELECT code, plaque || COALESCE(' · ' || modele, '') AS nom FROM vehicules WHERE code = ANY($1)", [codes]);
  const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
  const items = codes.map((c) => byCode[c]).filter(Boolean);
  if (!items.length) throw new HttpError(404, 'Aucun véhicule trouvé.');
  res.type('application/pdf').set('Content-Disposition', 'inline; filename="etiquettes-vehicules.pdf"');
  const pdf = labelsPdf(items, { format: fmt, copies, depart, traits: req.query.traits === '1' });
  pdf.on('error', (err) => { console.error('PDF étiquettes :', err.message); res.destroy(); });
  pdf.pipe(res);
}));

router.get('/qr/:code.png', user, wrap(async (req, res) => {
  const code = req.params.code.toUpperCase();
  if (!/^V\d{5,}$/.test(code)) throw new HttpError(400, 'Code invalide');
  res.type('png').set('Cache-Control', 'private, max-age=3600').send(await qrPng(code, 400));
}));

// ── Fiche ────────────────────────────────────────────────
router.get('/:code', user, wrap(async (req, res) => {
  const key = String(req.params.code).toUpperCase();
  const { rows } = await pool.query(`${LIST_SQL} WHERE v.code = $1`, [key]);
  const v = rows[0];
  if (!v) throw new HttpError(404, 'Véhicule introuvable');
  const usages = await pool.query(
    `SELECT id, user_nom, debut, fin, km_debut, km_fin, affaire, commentaire, source, cloture_par_nom, cloture_note
       FROM vehicule_usages WHERE vehicule_id = $1 ORDER BY debut DESC LIMIT 30`, [v.id]);
  const resas = await pool.query(
    `${RESA_SQL} WHERE r.vehicule_id = $1 AND r.statut IN ('active', 'en_attente') AND r.fin > now() ORDER BY r.debut LIMIT 30`, [v.id]);
  res.json({ vehicule: withEcheances([v], req.user.role)[0], usages: usages.rows, reservations: resas.rows, moi: req.user.id });
}));

router.get('/:code/historique', manager, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT id FROM vehicules WHERE code = $1', [String(req.params.code).toUpperCase()]);
  if (!rows[0]) throw new HttpError(404, 'Véhicule introuvable');
  res.json(await historyOf('vehicule', rows[0].id));
}));

export default router;
