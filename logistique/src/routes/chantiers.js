// Suivi de chantier partagé : fiche, équipe, machines affectées, journal horodaté, points ouverts.
// Rôles de l'app « chantiers » du Hub : user (lit, écrit au journal, ouvre / clôt des points : bureau, atelier,
// équipe sur site) et gestionnaire (crée et modifie la fiche, l'équipe, les machines).
// Seules des métadonnées et des liens : aucun document client n'est copié dans le Hub.
// Les chantiers de QHSE (planning RH, plan EPI) restent dans QHSE : ils sont lisibles ici pour créer une fiche, jamais modifiés.
import { Router } from 'express';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { personnel, qhseDb } from '../services/personnel.js';
import { HttpError, wrap } from '../utils.js';
import { toDate, occupations, bilanTransport } from '../services/chantiers.js';

const router = Router();
const user = requireApp('chantiers', 'user');
const manager = requireApp('chantiers', 'gestionnaire');
const STATUTS = ['preparation', 'en_cours', 'pause', 'termine', 'annule'];
const TYPES = ['info', 'fait', 'decision', 'probleme'];
const ROLES_MEMBRE = ['chef', 'technicien', 'atelier', 'bureau', 'qhse'];
const clean = (v, max = 500) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
const id = (v, msg = 'Introuvable.') => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new HttpError(404, msg); return n; };

async function evenement(db, chantierId, type, texte, u) {
  await db.query('INSERT INTO chantier_evenements (chantier_id, type, texte, user_id, user_nom) VALUES ($1, $2, $3, $4, $5)', [chantierId, type, texte, u.id ?? null, u.nom]);
}

function fiche(b = {}, partial = false) {
  const out = {};
  const has = (k) => !partial || b[k] !== undefined;
  if (has('nom')) { out.nom = clean(b.nom, 200); if (!out.nom) throw new HttpError(400, 'Le nom du chantier est obligatoire.'); }
  for (const k of ['affaire', 'client', 'site', 'chef_nom']) if (has(k)) out[k] = clean(b[k], 200);
  if (has('notes')) out.notes = clean(b.notes, 4000);
  if (has('date_debut')) out.date_debut = toDate(b.date_debut, 'Début');
  if (has('date_fin')) out.date_fin = toDate(b.date_fin, 'Fin');
  if (b.statut !== undefined) { if (!STATUTS.includes(b.statut)) throw new HttpError(400, 'Statut inconnu.'); out.statut = b.statut; }
  if (out.date_debut && out.date_fin && out.date_fin < out.date_debut) throw new HttpError(400, 'La fin est avant le début.');
  return out;
}

router.get('/me', user, (req, res) => res.json({ user: req.user }));

// Personnes proposées pour l'équipe (personnel QHSE, sinon comptes du Hub).
router.get('/personnel', manager, wrap(async (req, res) => {
  const p = await personnel(req);
  res.json({ personnel: p ? p.rows : [], source: p ? p.source : null });
}));

// Chantiers de QHSE (lecture seule) pour créer une fiche sans tout ressaisir.
router.get('/qhse', manager, wrap(async (_req, res) => {
  const p = qhseDb();
  if (!p) return res.json([]);
  const [rows] = await p.query('SELECT id, nom, numero_affaire, client, localisation, date_debut, date_fin, statut, chef FROM chantier WHERE archived_at IS NULL ORDER BY nom');
  const date = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s || '')) ? String(s).slice(0, 10) : null);
  const { rows: deja } = await pool.query('SELECT qhse_id FROM chantiers WHERE qhse_id IS NOT NULL');
  const pris = new Set(deja.map((r) => r.qhse_id));
  res.json(rows.filter((r) => !pris.has(String(r.id))).map((r) => ({
    qhse_id: String(r.id), nom: r.nom, affaire: r.numero_affaire || null, client: r.client || null, site: r.localisation || null,
    date_debut: date(r.date_debut), date_fin: date(r.date_fin), chef_nom: r.chef || null,
    statut: r.statut === 'termine' ? 'termine' : r.statut === 'pause' ? 'pause' : 'en_cours',
  })));
}));

router.get('/', user, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*,
       (SELECT count(*)::int FROM chantier_points p WHERE p.chantier_id = c.id AND p.statut = 'ouvert') AS points_ouverts,
       (SELECT count(*)::int FROM chantier_membres m WHERE m.chantier_id = c.id) AS nb_membres,
       (SELECT row_to_json(e) FROM (SELECT type, texte, user_nom, created_at FROM chantier_evenements WHERE chantier_id = c.id ORDER BY id DESC LIMIT 1) e) AS dernier_evenement
       FROM chantiers c ${req.query.tous === '1' ? '' : "WHERE c.statut NOT IN ('termine', 'annule')"}
      ORDER BY c.date_debut NULLS LAST, c.id DESC`);
  res.json(rows);
}));

router.get('/:id', user, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const { rows: [c] } = await pool.query('SELECT * FROM chantiers WHERE id = $1', [cid]);
  if (!c) throw new HttpError(404, 'Chantier introuvable.');
  const [membres, machines, evenements, points] = await Promise.all([
    pool.query('SELECT * FROM chantier_membres WHERE chantier_id = $1 ORDER BY role, lower(nom)', [cid]),
    pool.query(`SELECT cm.id, cm.machine_id, cm.debut, cm.fin, m.code, m.designation, m.poids_kg, m.categorie
                  FROM chantier_machines cm JOIN machines m ON m.id = cm.machine_id WHERE cm.chantier_id = $1 ORDER BY cm.debut, m.designation`, [cid]),
    pool.query('SELECT * FROM chantier_evenements WHERE chantier_id = $1 ORDER BY id DESC LIMIT 200', [cid]),
    pool.query("SELECT * FROM chantier_points WHERE chantier_id = $1 ORDER BY (statut = 'clos'), echeance NULLS LAST, id", [cid]),
  ]);
  res.json({ chantier: c, membres: membres.rows, machines: machines.rows, evenements: evenements.rows, points: points.rows });
}));

router.post('/', manager, wrap(async (req, res) => {
  const f = fiche(req.body);
  f.statut ||= 'preparation';
  if (req.body.qhse_id) f.qhse_id = clean(req.body.qhse_id, 40);
  const cols = Object.keys(f);
  const { rows: [c] } = await pool.query(
    `INSERT INTO chantiers (${cols.join(', ')}, created_by_nom) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING *`,
    [...cols.map((k) => f[k]), req.user.nom]);
  await evenement(pool, c.id, 'changement', 'Chantier créé.', req.user);
  res.status(201).json(c);
}));

const LABELS = { nom: 'Nom', affaire: 'N° d’affaire', client: 'Client', site: 'Site', chef_nom: 'Chef de chantier', date_debut: 'Début', date_fin: 'Fin', statut: 'Statut' };
const show = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

// Chaque changement de la fiche est écrit au journal : chacun voit ce qui a changé, quand et par qui.
router.patch('/:id', manager, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const f = fiche(req.body, true);
  const cols = Object.keys(f);
  if (!cols.length) throw new HttpError(400, 'Rien à modifier.');
  const version = Number(req.body.version);
  if (!Number.isInteger(version)) throw new HttpError(400, 'Version manquante : rechargez la fiche.');
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    const { rows: [avant] } = await conn.query('SELECT * FROM chantiers WHERE id = $1 FOR UPDATE', [cid]);
    if (!avant) throw new HttpError(404, 'Chantier introuvable.');
    if (avant.version !== version) throw new HttpError(409, 'Cette fiche a été modifiée par quelqu’un d’autre : rechargez-la.');
    const { rows: [apres] } = await conn.query(
      `UPDATE chantiers SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
      [cid, ...cols.map((c) => f[c])]);
    const changes = cols.filter((c) => LABELS[c] && show(avant[c]) !== show(apres[c]))
      .map((c) => `${LABELS[c]} : ${show(avant[c])} → ${show(apres[c])}`);
    if (changes.length) await evenement(conn, cid, 'changement', changes.join(' · '), req.user);
    await conn.query('COMMIT');
    res.json(apres);
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}));

// ── Journal et points ouverts (tout utilisateur de l'app) ───────────────
router.post('/:id/evenements', user, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const type = req.body.type || 'info';
  if (!TYPES.includes(type)) throw new HttpError(400, 'Type inconnu.');
  const texte = clean(req.body.texte, 2000);
  if (!texte) throw new HttpError(400, 'Écrivez quelque chose.');
  const { rowCount } = await pool.query('SELECT 1 FROM chantiers WHERE id = $1', [cid]);
  if (!rowCount) throw new HttpError(404, 'Chantier introuvable.');
  await evenement(pool, cid, type, texte, req.user);
  res.status(201).json({ ok: true });
}));

router.post('/:id/points', user, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const texte = clean(req.body.texte, 500);
  if (!texte) throw new HttpError(400, 'Décrivez le point à traiter.');
  const { rowCount } = await pool.query('SELECT 1 FROM chantiers WHERE id = $1', [cid]);
  if (!rowCount) throw new HttpError(404, 'Chantier introuvable.');
  const resp = clean(req.body.responsable_nom, 200);
  const echeance = toDate(req.body.echeance, 'Échéance');
  const { rows: [p] } = await pool.query(
    'INSERT INTO chantier_points (chantier_id, texte, responsable_nom, echeance, created_by_nom) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [cid, texte, resp, echeance, req.user.nom]);
  await evenement(pool, cid, 'info', `Point ouvert : ${texte}${resp ? ` (responsable : ${resp})` : ''}${echeance ? ` — avant le ${echeance}` : ''}`, req.user);
  res.status(201).json(p);
}));

router.patch('/:id/points/:pid', user, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const pid = id(req.params.pid, 'Point introuvable.');
  const statut = req.body.statut;
  if (!['ouvert', 'clos'].includes(statut)) throw new HttpError(400, 'Statut inconnu.');
  const { rows: [p] } = await pool.query(
    `UPDATE chantier_points SET statut = $3, clos_at = CASE WHEN $3 = 'clos' THEN now() END, clos_par_nom = CASE WHEN $3 = 'clos' THEN $4 END
      WHERE id = $2 AND chantier_id = $1 RETURNING *`, [cid, pid, statut, req.user.nom]);
  if (!p) throw new HttpError(404, 'Point introuvable.');
  await evenement(pool, cid, 'info', `Point ${statut === 'clos' ? 'clos' : 'rouvert'} : ${p.texte}`, req.user);
  res.json(p);
}));

// Transport : les machines du chantier passent-elles dans les véhicules réservés sur la même affaire ?
router.get('/:id/transport', user, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const { rows: [c] } = await pool.query('SELECT affaire, date_debut, date_fin FROM chantiers WHERE id = $1', [cid]);
  if (!c) throw new HttpError(404, 'Chantier introuvable.');
  const { rows: machines } = await pool.query(
    'SELECT m.designation, m.poids_kg FROM chantier_machines cm JOIN machines m ON m.id = cm.machine_id WHERE cm.chantier_id = $1', [cid]);
  const { rows: vehicules } = c.affaire ? await pool.query(
    `SELECT DISTINCT v.id, v.plaque, v.modele, v.charge_utile_kg FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id
      WHERE r.statut IN ('active', 'en_attente') AND lower(trim(r.affaire)) = lower(trim($1))
        AND ($2::date IS NULL OR r.fin::date >= $2::date) AND ($3::date IS NULL OR r.debut::date <= $3::date) ORDER BY v.plaque`,
    [c.affaire, c.date_debut, c.date_fin]) : { rows: [] };
  res.json({ ...bilanTransport(machines, vehicules), vehicules, affaire: c.affaire });
}));

// ── Équipe (gestionnaire) ───────────────────────────────────────────────
router.post('/:id/membres', manager, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const nom = clean(req.body.nom, 200);
  if (!nom) throw new HttpError(400, 'Choisissez une personne.');
  const role = req.body.role || 'technicien';
  if (!ROLES_MEMBRE.includes(role)) throw new HttpError(400, 'Rôle inconnu.');
  const userId = Number.isInteger(Number(req.body.user_id)) && Number(req.body.user_id) > 0 ? Number(req.body.user_id) : null;
  const { rows: [m] } = await pool.query(
    'INSERT INTO chantier_membres (chantier_id, user_id, nom, role) VALUES ($1, $2, $3, $4) ON CONFLICT (chantier_id, nom) DO UPDATE SET role = EXCLUDED.role, user_id = coalesce(EXCLUDED.user_id, chantier_membres.user_id) RETURNING *',
    [cid, userId, nom, role]).catch((e) => { if (e.code === '23503') throw new HttpError(404, 'Chantier introuvable.'); throw e; });
  await evenement(pool, cid, 'changement', `Équipe : ${nom} (${role}) ajouté.`, req.user);
  res.status(201).json(m);
}));

router.delete('/:id/membres/:mid', manager, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const { rows: [m] } = await pool.query('DELETE FROM chantier_membres WHERE id = $1 AND chantier_id = $2 RETURNING nom', [id(req.params.mid), cid]);
  if (!m) throw new HttpError(404, 'Membre introuvable.');
  await evenement(pool, cid, 'changement', `Équipe : ${m.nom} retiré.`, req.user);
  res.json({ ok: true });
}));

// ── Machines affectées (gestionnaire) : refusées si elles sont déjà prises ──
router.get('/:id/machines-disponibles', manager, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const du = toDate(req.query.du, 'Début');
  const au = toDate(req.query.au, 'Fin');
  if (!du || !au || au < du) throw new HttpError(400, 'Indiquez une période valide.');
  const { rows } = await pool.query(
    `SELECT m.id, m.code, m.designation, m.categorie, m.poids_kg, m.lieu FROM machines m
      WHERE m.actif AND m.etat <> 'hors_service'
        AND NOT EXISTS (SELECT 1 FROM machine_indispos i WHERE i.machine_id = m.id AND i.debut <= $2::date AND i.fin >= $1::date)
        AND NOT EXISTS (SELECT 1 FROM chantier_machines cm JOIN chantiers c ON c.id = cm.chantier_id
                         WHERE cm.machine_id = m.id AND c.statut <> 'annule' AND cm.chantier_id <> $3 AND cm.debut <= $2::date AND cm.fin >= $1::date)
      ORDER BY lower(m.categorie), lower(m.designation)`, [du, au, cid]);
  res.json(rows);
}));

router.post('/:id/machines', manager, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const { rows: [c] } = await pool.query('SELECT date_debut, date_fin FROM chantiers WHERE id = $1', [cid]);
  if (!c) throw new HttpError(404, 'Chantier introuvable.');
  const debut = toDate(req.body.debut, 'Début') || c.date_debut;
  const fin = toDate(req.body.fin, 'Fin') || c.date_fin || debut;
  if (!debut) throw new HttpError(400, 'Indiquez les dates d’utilisation (le chantier n’a pas encore de dates).');
  if (fin < debut) throw new HttpError(400, 'La fin est avant le début.');
  const mid = id(req.body.machine_id, 'Machine introuvable.');
  const { rows: [m] } = await pool.query('SELECT id, designation, code, actif, etat FROM machines WHERE id = $1', [mid]);
  if (!m || !m.actif) throw new HttpError(404, 'Machine introuvable.');
  if (m.etat === 'hors_service') throw new HttpError(409, `${m.designation} est hors service.`);
  const clash = await occupations(pool, mid, debut, fin, cid);
  if (clash.length) throw new HttpError(409, `${m.designation} n’est pas disponible du ${debut} au ${fin} : ${clash[0].detail} (${clash[0].debut} → ${clash[0].fin}).`);
  const { rows: [r] } = await pool.query('INSERT INTO chantier_machines (chantier_id, machine_id, debut, fin) VALUES ($1, $2, $3, $4) RETURNING *', [cid, mid, debut, fin]);
  await evenement(pool, cid, 'changement', `Machine affectée : ${m.designation} (${m.code}) du ${debut} au ${fin}.`, req.user);
  res.status(201).json(r);
}));

router.delete('/:id/machines/:cmid', manager, wrap(async (req, res) => {
  const cid = id(req.params.id, 'Chantier introuvable.');
  const { rows: [r] } = await pool.query(
    `DELETE FROM chantier_machines cm USING machines m WHERE cm.id = $1 AND cm.chantier_id = $2 AND m.id = cm.machine_id RETURNING m.designation, m.code`, [id(req.params.cmid), cid]);
  if (!r) throw new HttpError(404, 'Affectation introuvable.');
  await evenement(pool, cid, 'changement', `Machine retirée : ${r.designation} (${r.code}).`, req.user);
  res.json({ ok: true });
}));

export default router;
