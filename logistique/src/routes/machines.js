// Parc machines : une fiche par machine (poids, dimensions, lieu, état) et ses indisponibilités.
// Rôles de l'app « machines » du Hub : user (consulte) et gestionnaire (crée, modifie, déclare les indisponibilités).
// Une machine est aussi occupée quand elle est affectée à un chantier (module chantiers) : tout est vu d'un coup d'œil.
import { Router } from 'express';
import express from 'express';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { HttpError, wrap } from '../utils.js';
import { toDate, occupations } from '../services/chantiers.js';
import { lireInventaire, modeleInventaire } from '../services/machines-import.js';
import { labelsPdf, qrPng, FORMATS, formatKey, perPage } from '../services/labels.js';

const router = Router();
const user = requireApp('machines', 'user');
const manager = requireApp('machines', 'gestionnaire');
const ETATS = ['disponible', 'en_maintenance', 'hors_service'];
const clean = (v, max = 500) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

function toNum(v, label, { int = false, max = 1e7 } = {}) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > max || (int && !Number.isInteger(n))) throw new HttpError(400, `${label} : ${int ? 'nombre entier' : 'nombre'} positif attendu.`);
  return n;
}

// Champs d'une fiche, validés. `partial` : on ne touche qu'aux champs envoyés (PATCH).
function fiche(b = {}, partial = false) {
  const out = {};
  const has = (k) => !partial || b[k] !== undefined;
  if (has('designation')) { out.designation = clean(b.designation, 200); if (!out.designation) throw new HttpError(400, 'La désignation est obligatoire.'); }
  for (const k of ['reference', 'categorie', 'marque', 'modele', 'lieu']) if (has(k)) out[k] = clean(b[k], 200);
  for (const k of ['caracteristiques', 'notes']) if (has(k)) out[k] = clean(b[k], 4000);
  if (has('poids_kg')) out.poids_kg = toNum(b.poids_kg, 'Poids (kg)', { max: 1e6 });
  for (const [k, label] of [['longueur_mm', 'Longueur'], ['largeur_mm', 'Largeur'], ['hauteur_mm', 'Hauteur']]) if (has(k)) out[k] = toNum(b[k], `${label} (mm)`, { int: true, max: 100000 });
  if (b.etat !== undefined || !partial) {
    out.etat = b.etat || 'disponible';
    if (!ETATS.includes(out.etat)) throw new HttpError(400, 'État inconnu.');
  }
  return out;
}

const LIST_SQL = `
  SELECT m.*,
    (SELECT row_to_json(i) FROM (SELECT id, debut, fin, motif FROM machine_indispos WHERE machine_id = m.id AND debut <= $1::date AND fin >= $1::date ORDER BY fin DESC LIMIT 1) i) AS indispo_en_cours,
    (SELECT row_to_json(c) FROM (SELECT ch.id, ch.nom, ch.affaire, cm.debut, cm.fin FROM chantier_machines cm JOIN chantiers ch ON ch.id = cm.chantier_id
        WHERE cm.machine_id = m.id AND cm.fin >= $1::date AND ch.statut <> 'annule' ORDER BY cm.debut LIMIT 1) c) AS prochain_chantier
  FROM machines m`;

router.get('/me', user, (req, res) => res.json({ user: req.user }));

router.get('/', user, wrap(async (req, res) => {
  const { rows } = await pool.query(`${LIST_SQL} ${req.query.inactifs === '1' ? '' : 'WHERE m.actif'} ORDER BY lower(m.categorie), lower(m.designation)`, [today()]);
  res.json(rows);
}));

// Machines libres sur une période (jours inclus) : ni indisponibles, ni affectées à un chantier, ni hors service.
router.get('/disponibles', user, wrap(async (req, res) => {
  const du = toDate(req.query.du, 'Début');
  const au = toDate(req.query.au, 'Fin');
  if (!du || !au || au < du) throw new HttpError(400, 'Indiquez une période valide (du / au).');
  const { rows } = await pool.query(
    `SELECT m.id, m.code, m.designation, m.categorie, m.poids_kg, m.lieu, m.etat FROM machines m
      WHERE m.actif AND m.etat <> 'hors_service'
        AND NOT EXISTS (SELECT 1 FROM machine_indispos i WHERE i.machine_id = m.id AND i.debut <= $2::date AND i.fin >= $1::date)
        AND NOT EXISTS (SELECT 1 FROM chantier_machines cm JOIN chantiers c ON c.id = cm.chantier_id
                         WHERE cm.machine_id = m.id AND c.statut <> 'annule' AND cm.debut <= $2::date AND cm.fin >= $1::date)
      ORDER BY lower(m.categorie), lower(m.designation)`, [du, au]);
  res.json(rows);
}));

// ── Import de l'inventaire (Excel) ───────────────────────────────────────
// ?apercu=1 : on lit le fichier et on montre ce qui serait créé, sans rien écrire.
// Une machine déjà présente (même référence non vide) est ignorée, sauf ?maj=1 (mise à jour des champs renseignés).
router.get('/modele.xlsx', manager, wrap(async (_req, res) => {
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', 'attachment; filename="modele-inventaire-machines.xlsx"');
  res.send(Buffer.from(await modeleInventaire()));
}));

router.post('/import', manager, express.raw({ type: '*/*', limit: '8mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Envoyez le fichier .xlsx.');
  const { lignes } = await lireInventaire(req.body);
  const apercu = req.query.apercu === '1';
  const maj = req.query.maj === '1';
  const report = { crees: 0, mis_a_jour: 0, ignores: 0, erreurs: [], total: lignes.length, apercu, exemples: lignes.slice(0, 5).map((l) => l.data.designation) };
  for (const { ligne, data } of lignes) {
    try {
      const f = fiche(data);
      const ref = f.reference ? (await pool.query('SELECT id FROM machines WHERE lower(reference) = lower($1)', [f.reference])).rows[0] : null;
      if (ref && !maj) { report.ignores++; continue; }
      if (apercu) { report[ref ? 'mis_a_jour' : 'crees']++; continue; }
      if (ref) {
        const cols = Object.keys(f);
        await pool.query(`UPDATE machines SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, version = version + 1, updated_at = now(), updated_by_nom = $2 WHERE id = $1`,
          [ref.id, req.user.nom, ...cols.map((c) => f[c])]);
        report.mis_a_jour++;
      } else {
        const cols = Object.keys(f);
        await pool.query(`INSERT INTO machines (${cols.join(', ')}, updated_by_nom) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1})`, [...cols.map((c) => f[c]), req.user.nom]);
        report.crees++;
      }
    } catch (e) {
      report.erreurs.push({ ligne, designation: data.designation, message: e.status ? e.message : 'Erreur interne' });
    }
  }
  res.json(report);
}));

// ── Étiquettes QR (le QR ouvre la fiche sur le téléphone : /q/M00001 -> /m/machine/M00001) ──
router.get('/etiquettes/formats', user, (_req, res) =>
  res.json(Object.entries(FORMATS).map(([key, f]) => ({ key, nom: f.nom, par_page: f.cols * f.rows }))));

router.get('/etiquettes.pdf', manager, wrap(async (req, res) => {
  const codes = String(req.query.codes || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!codes.length || codes.some((c) => !/^M\d{5,}$/.test(c))) throw new HttpError(400, 'Codes invalides (ex. M00001).');
  const copies = req.query.copies === undefined ? 1 : Number(req.query.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 50) throw new HttpError(400, 'Nombre d’exemplaires : de 1 à 50.');
  if (codes.length * copies > 500) throw new HttpError(400, '500 étiquettes au maximum à la fois.');
  const fmt = formatKey(req.query.format || 'a4_8');
  if (!fmt) throw new HttpError(400, 'Format d’étiquette inconnu.');
  const depart = req.query.depart === undefined ? 1 : Number(req.query.depart);
  if (!Number.isInteger(depart) || depart < 1 || depart > perPage(fmt)) throw new HttpError(400, `Case de départ : de 1 à ${perPage(fmt)}.`);
  const { rows } = await pool.query('SELECT code, designation AS nom FROM machines WHERE code = ANY($1)', [codes]);
  const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
  const items = codes.map((c) => byCode[c]).filter(Boolean);
  if (!items.length) throw new HttpError(404, 'Aucune machine trouvée.');
  res.type('application/pdf').set('Content-Disposition', 'inline; filename="etiquettes-machines.pdf"');
  const pdf = labelsPdf(items, { format: fmt, copies, depart, traits: req.query.traits === '1' });
  pdf.on('error', (err) => { console.error('PDF étiquettes :', err.message); res.destroy(); });
  pdf.pipe(res);
}));

// Fiche par code (page téléphone ouverte par le QR) ou par numéro.
router.get('/:id', user, wrap(async (req, res) => {
  const byCode = /^M\d{5,}$/i.test(req.params.id);
  const id = byCode ? null : Number(req.params.id);
  if (!byCode && !Number.isInteger(id)) throw new HttpError(404, 'Machine introuvable.');
  const { rows: [m] } = byCode
    ? await pool.query('SELECT * FROM machines WHERE code = $1', [req.params.id.toUpperCase()])
    : await pool.query('SELECT * FROM machines WHERE id = $1', [id]);
  if (!m) throw new HttpError(404, 'Machine introuvable.');
  await sendFiche(res, m);
}));

async function sendFiche(res, m) {
  const id = m.id;
  const { rows: indispos } = await pool.query('SELECT id, debut, fin, motif, created_by_nom FROM machine_indispos WHERE machine_id = $1 AND fin >= $2::date - 30 ORDER BY debut', [id, today()]);
  const { rows: chantiers } = await pool.query(
    `SELECT c.id, c.nom, c.affaire, cm.debut, cm.fin FROM chantier_machines cm JOIN chantiers c ON c.id = cm.chantier_id
      WHERE cm.machine_id = $1 AND cm.fin >= $2::date - 30 AND c.statut <> 'annule' ORDER BY cm.debut`, [id, today()]);
  res.json({ machine: m, indispos, chantiers });
}

router.post('/', manager, wrap(async (req, res) => {
  const f = fiche(req.body);
  const cols = Object.keys(f);
  const { rows: [m] } = await pool.query(
    `INSERT INTO machines (${cols.join(', ')}, updated_by_nom) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING *`,
    [...cols.map((c) => f[c]), req.user.nom]);
  res.status(201).json(m);
}));

router.patch('/:id', manager, wrap(async (req, res) => {
  const f = fiche(req.body, true);
  if (req.body.actif !== undefined) f.actif = !!req.body.actif;
  const cols = Object.keys(f);
  if (!cols.length) throw new HttpError(400, 'Rien à modifier.');
  const version = Number(req.body.version);
  if (!Number.isInteger(version)) throw new HttpError(400, 'Version manquante : rechargez la fiche.');
  const { rows: [m] } = await pool.query(
    `UPDATE machines SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}, version = version + 1, updated_at = now(), updated_by_nom = $2
      WHERE id = $1 AND version = ${version} RETURNING *`,
    [Number(req.params.id), req.user.nom, ...cols.map((c) => f[c])]);
  if (!m) {
    const { rowCount } = await pool.query('SELECT 1 FROM machines WHERE id = $1', [Number(req.params.id)]);
    throw new HttpError(rowCount ? 409 : 404, rowCount ? 'Cette fiche a été modifiée par quelqu’un d’autre : rechargez-la.' : 'Machine introuvable.');
  }
  res.json(m);
}));

router.post('/:id/indispos', manager, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const debut = toDate(req.body.debut, 'Début');
  const fin = toDate(req.body.fin, 'Fin') || debut;
  if (!debut) throw new HttpError(400, 'Date de début obligatoire.');
  if (fin < debut) throw new HttpError(400, 'La fin est avant le début.');
  const { rowCount } = await pool.query('SELECT 1 FROM machines WHERE id = $1', [id]);
  if (!rowCount) throw new HttpError(404, 'Machine introuvable.');
  const clash = (await occupations(pool, id, debut, fin)).find((o) => o.source === 'chantier');
  if (clash) throw new HttpError(409, `Cette machine est déjà affectée au chantier « ${clash.detail} » du ${clash.debut} au ${clash.fin}. Retirez-la du chantier d’abord.`);
  const { rows: [r] } = await pool.query(
    'INSERT INTO machine_indispos (machine_id, debut, fin, motif, created_by_nom) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [id, debut, fin, clean(req.body.motif, 300), req.user.nom]);
  res.status(201).json(r);
}));

router.delete('/:id/indispos/:iid', manager, wrap(async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM machine_indispos WHERE id = $1 AND machine_id = $2', [Number(req.params.iid), Number(req.params.id)]);
  if (!rowCount) throw new HttpError(404, 'Indisponibilité introuvable.');
  res.json({ ok: true });
}));

export default router;
