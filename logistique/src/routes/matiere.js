// Stock matière (matière brute) : catalogue des matières, morceaux réels (barre, tôle…) avec ce
// qu'il reste, retraits tracés, demandes des utilisateurs, fournisseurs par matière.
// Droits : tout le monde consulte, retire et fait une demande ; le gestionnaire crée les matières,
// réceptionne, corrige, traite les demandes.
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { HttpError, wrap, toQuantity } from '../utils.js';
import { logHistory, historyOf, updateRecord } from '../services/modifs.js';

const router = Router();
const user = requireApp('matiere', 'user');
const manager = requireApp('matiere', 'gestionnaire');
const buyer = requireApp('matiere', 'achat');   // Achat (et gestionnaire) : traite les demandes, passe les commandes
const clean = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const round3 = (n) => Math.round(n * 1000) / 1000;
const isMgr = (u) => u.role === 'gestionnaire';
const isBuyer = (u) => u.role === 'gestionnaire' || u.role === 'achat';

const statutOf = (restante, mini) => (restante <= 0 ? 'epuise' : mini > 0 && restante < mini ? 'chute' : 'stock');

router.get('/me', user, (req, res) => res.json({ user: req.user }));

// ── Catalogue des matières ───────────────────────────────
const MATIERE_SQL = `
  SELECT m.*,
         COALESCE(t.total, 0)::float8 AS total, COALESCE(t.nb, 0)::int AS nb_pieces, COALESCE(t.chutes, 0)::int AS nb_chutes,
         COALESCE(d.nb, 0)::int AS nb_demandes,
         (m.stock_mini > 0 AND COALESCE(t.total, 0) <= m.stock_mini) AS a_commander,
         (SELECT COALESCE(json_agg(json_build_object('fournisseur_id', f.id, 'nom', f.nom, 'contact', f.contact, 'tel', f.tel,
                    'email', f.email, 'lien', f.lien, 'reference', mf.reference, 'delai_jours', mf.delai_jours, 'prix', mf.prix)
                    ORDER BY lower(f.nom)), '[]'::json)
            FROM matiere_fournisseurs mf JOIN fournisseurs f ON f.id = mf.fournisseur_id WHERE mf.matiere_id = m.id) AS fournisseurs
    FROM matieres m
    LEFT JOIN (SELECT matiere_id, sum(quantite_restante) AS total, count(*) AS nb, count(*) FILTER (WHERE statut = 'chute') AS chutes
                 FROM matiere_pieces WHERE statut <> 'epuise' GROUP BY matiere_id) t ON t.matiere_id = m.id
    LEFT JOIN (SELECT matiere_id, count(*) AS nb FROM matiere_demandes
                WHERE statut IN ('demandee', 'validee', 'commandee') AND matiere_id IS NOT NULL GROUP BY matiere_id) d ON d.matiere_id = m.id`;

const hidePrix = (u) => (m) => (isBuyer(u) ? m : { ...m, fournisseurs: m.fournisseurs.map(({ prix, ...f }) => f) });

router.get('/matieres', user, wrap(async (req, res) => {
  const q = clean(req.query.q);
  const params = [];
  let where = req.query.inactives === '1' ? '' : 'WHERE m.actif';
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    where += `${where ? ' AND' : 'WHERE'} lower(m.nom || ' ' || coalesce(m.nuance, '') || ' ' || coalesce(m.forme, '') || ' ' || coalesce(m.dimensions, '')) LIKE $1`;
  }
  const { rows } = await pool.query(`${MATIERE_SQL} ${where} ORDER BY lower(m.nom)`, params);
  res.json(rows.map(hidePrix(req.user)));
}));

router.get('/matieres/:id(\\d+)', user, wrap(async (req, res) => {
  const { rows } = await pool.query(`${MATIERE_SQL} WHERE m.id = $1`, [Number(req.params.id)]);
  if (!rows[0]) throw new HttpError(404, 'Matière introuvable');
  const pieces = await pool.query(`${PIECE_SQL} WHERE p.matiere_id = $1 AND p.statut <> 'epuise' ORDER BY p.quantite_restante DESC, p.id`, [rows[0].id]);
  res.json({ matiere: hidePrix(req.user)(rows[0]), pieces: pieces.rows, historique: await historyOf('matiere', rows[0].id) });
}));

function matiereFields(b, { creation }) {
  const out = {};
  if (creation || 'nom' in b) {
    out.nom = clean(b.nom);
    if (!out.nom) throw new HttpError(400, 'La désignation de la matière est obligatoire.');
  }
  for (const f of ['nuance', 'forme', 'dimensions', 'notes']) if (f in b) out[f] = clean(b[f]);
  if ('unite' in b || creation) out.unite = clean(b.unite) || 'mm';
  for (const f of ['longueur_mini', 'stock_mini']) if (f in b) out[f] = b[f] === '' || b[f] === null ? 0 : toQuantity(b[f], { allowZero: true });
  if ('actif' in b) out.actif = !!b.actif;
  return out;
}

async function setFournisseurs(client, matiereId, list, user) {
  const items = (Array.isArray(list) ? list : []).map((x) => ({
    fournisseur_id: Number(x.fournisseur_id),
    reference: clean(x.reference),
    delai_jours: x.delai_jours === '' || x.delai_jours == null ? null : Number(x.delai_jours),
    prix: x.prix === '' || x.prix == null ? null : Number(String(x.prix).replace(',', '.')),
  }));
  const seen = new Set();
  for (const it of items) {
    if (!Number.isInteger(it.fournisseur_id) || seen.has(it.fournisseur_id)) throw new HttpError(400, 'Fournisseur invalide ou en double.');
    seen.add(it.fournisseur_id);
    if (it.delai_jours !== null && (!Number.isInteger(it.delai_jours) || it.delai_jours < 0)) throw new HttpError(400, 'Délai invalide (jours).');
    if (it.prix !== null && (!Number.isFinite(it.prix) || it.prix < 0)) throw new HttpError(400, 'Prix invalide.');
  }
  const before = await client.query(`SELECT string_agg(f.nom, ', ' ORDER BY lower(f.nom)) AS noms FROM matiere_fournisseurs mf JOIN fournisseurs f ON f.id = mf.fournisseur_id WHERE mf.matiere_id = $1`, [matiereId]);
  await client.query('DELETE FROM matiere_fournisseurs WHERE matiere_id = $1', [matiereId]);
  for (const it of items) {
    await client.query('INSERT INTO matiere_fournisseurs (matiere_id, fournisseur_id, reference, delai_jours, prix) VALUES ($1,$2,$3,$4,$5)',
      [matiereId, it.fournisseur_id, it.reference, it.delai_jours, it.prix]).catch((err) => {
      if (err.code === '23503') throw new HttpError(400, 'Fournisseur inconnu.');
      throw err;
    });
  }
  const after = await client.query(`SELECT string_agg(f.nom, ', ' ORDER BY lower(f.nom)) AS noms FROM matiere_fournisseurs mf JOIN fournisseurs f ON f.id = mf.fournisseur_id WHERE mf.matiere_id = $1`, [matiereId]);
  if ((before.rows[0].noms || null) !== (after.rows[0].noms || null)) {
    await logHistory(client, { entite: 'matiere', id: matiereId, action: 'modification', changes: { fournisseurs: { de: before.rows[0].noms, vers: after.rows[0].noms } }, user });
  }
}

router.post('/matieres', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const f = matiereFields(b, { creation: true });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO matieres (nom, nuance, forme, dimensions, unite, longueur_mini, stock_mini, notes, created_by_id, created_by_nom)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [f.nom, f.nuance ?? null, f.forme ?? null, f.dimensions ?? null, f.unite, f.longueur_mini ?? 0, f.stock_mini ?? 0, f.notes ?? null, req.user.id, req.user.nom]
    ).catch((err) => {
      if (err.code === '23505') throw new HttpError(409, `La matière « ${f.nom} » existe déjà dans la liste.`);
      throw err;
    });
    if ('fournisseurs' in b) await setFournisseurs(client, rows[0].id, b.fournisseurs, req.user);
    await logHistory(client, { entite: 'matiere', id: rows[0].id, action: 'creation', changes: { nom: { de: null, vers: f.nom } }, user: req.user });
    await client.query('COMMIT');
    const out = await pool.query(`${MATIERE_SQL} WHERE m.id = $1`, [rows[0].id]);
    res.status(201).json(out.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

router.patch('/matieres/:id(\\d+)', manager, wrap(async (req, res) => {
  const changes = matiereFields(req.body || {}, { creation: false });
  const hasF = req.body && 'fournisseurs' in req.body;
  if (!Object.keys(changes).length && !hasF) throw new HttpError(400, 'Rien à modifier.');
  const id = Number(req.params.id);
  try {
    if (Object.keys(changes).length) await updateRecord('matiere', id, changes, req.user, { version: req.body.version });
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'Une matière porte déjà ce nom.');
    throw err.status === 404 ? new HttpError(404, 'Matière introuvable') : err;
  }
  if (hasF) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await setFournisseurs(client, id, req.body.fournisseurs, req.user);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  const out = await pool.query(`${MATIERE_SQL} WHERE m.id = $1`, [id]);
  res.json(out.rows[0]);
}));

// ── Morceaux (barres, tôles…) ────────────────────────────
const PIECE_SQL = `
  SELECT p.*, p.quantite_initiale::float8 AS initiale, p.quantite_restante::float8 AS restante,
         m.nom AS matiere_nom, m.unite, m.longueur_mini::float8 AS longueur_mini, m.nuance, m.forme, m.dimensions,
         ec.chemin AS emplacement, f.nom AS fournisseur
    FROM matiere_pieces p
    JOIN matieres m ON m.id = p.matiere_id
    LEFT JOIN emplacements_chemin ec ON ec.id = p.emplacement_id
    LEFT JOIN fournisseurs f ON f.id = p.fournisseur_id`;

router.get('/pieces', user, wrap(async (req, res) => {
  const params = [];
  const where = [];
  if (req.query.tous !== '1') where.push(`p.statut <> 'epuise'`);
  if (req.query.matiere_id) { params.push(Number(req.query.matiere_id)); where.push(`p.matiere_id = $${params.length}`); }
  if (req.query.statut) { params.push(String(req.query.statut)); where.push(`p.statut = $${params.length}`); }
  const q = clean(req.query.q);
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    where.push(`lower(p.code || ' ' || m.nom || ' ' || coalesce(p.n_coulee, '') || ' ' || coalesce(ec.chemin, '')) LIKE $${params.length}`);
  }
  const { rows } = await pool.query(`${PIECE_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY lower(m.nom), p.quantite_restante DESC, p.id LIMIT 1000`, params);
  res.json(rows);
}));

async function createPieces(client, d, user) {
  const { rows: ms } = await client.query('SELECT id, longueur_mini, actif FROM matieres WHERE id = $1', [Number(d.matiere_id)]);
  if (!ms[0]) throw new HttpError(400, 'Choisissez une matière de la liste.');
  const quantite = toQuantity(d.quantite);
  const nombre = d.nombre === undefined || d.nombre === '' ? 1 : Number(d.nombre);
  if (!Number.isInteger(nombre) || nombre < 1 || nombre > 100) throw new HttpError(400, 'Nombre de morceaux : de 1 à 100.');
  const out = [];
  for (let i = 0; i < nombre; i++) {
    const { rows } = await client.query(
      `INSERT INTO matiere_pieces (code, matiere_id, quantite_initiale, quantite_restante, statut, emplacement_id, fournisseur_id, n_coulee, certificat, notes, demande_id, created_by_id, created_by_nom)
       VALUES ('B' || lpad(nextval('seq_matiere_piece')::text, 5, '0'), $1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [ms[0].id, quantite, statutOf(quantite, Number(ms[0].longueur_mini)), d.emplacement_id ? Number(d.emplacement_id) : null, d.fournisseur_id ? Number(d.fournisseur_id) : null,
        clean(d.n_coulee), clean(d.certificat), clean(d.notes), d.demande_id || null, user.id, user.nom]
    ).catch((err) => {
      if (err.code === '23503') throw new HttpError(400, 'Emplacement ou fournisseur inconnu.');
      throw err;
    });
    await client.query(
      `INSERT INTO matiere_mouvements (piece_id, type, delta, restant_apres, commentaire, user_id, user_nom)
       VALUES ($1, 'reception', $2, $2, $3, $4, $5)`, [rows[0].id, quantite, clean(d.commentaire) || (d.demande_id ? 'Réception de la demande' : 'Entrée en stock'), user.id, user.nom]);
    await logHistory(client, { entite: 'piece', id: rows[0].id, action: 'creation', changes: { quantite: { de: null, vers: String(quantite) } }, user });
    out.push(rows[0]);
  }
  return out;
}

router.post('/pieces', manager, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const made = await createPieces(client, req.body || {}, req.user);
    await client.query('COMMIT');
    const { rows } = await pool.query(`${PIECE_SQL} WHERE p.id = ANY($1) ORDER BY p.id`, [made.map((p) => p.id)]);
    res.status(201).json(rows);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

const codeOf = (p) => String(p).toUpperCase();
async function pieceByCode(code) {
  const { rows } = await pool.query(`${PIECE_SQL} WHERE p.code = $1`, [codeOf(code)]);
  if (!rows[0]) throw new HttpError(404, 'Morceau introuvable');
  return rows[0];
}

router.get('/pieces/:code(B\\d+)', user, wrap(async (req, res) => {
  const p = await pieceByCode(req.params.code);
  const mv = await pool.query(
    `SELECT id, type, delta::float8 AS delta, restant_apres::float8 AS restant_apres, affaire, commentaire, source, user_nom, created_at
       FROM matiere_mouvements WHERE piece_id = $1 ORDER BY id DESC LIMIT 200`, [p.id]);
  res.json({ piece: p, mouvements: mv.rows, historique: await historyOf('piece', p.id) });
}));

router.patch('/pieces/:code(B\\d+)', manager, wrap(async (req, res) => {
  const p = await pieceByCode(req.params.code);
  const b = req.body || {};
  const changes = {};
  for (const f of ['n_coulee', 'certificat', 'notes']) if (f in b) changes[f] = clean(b[f]);
  for (const f of ['emplacement_id', 'fournisseur_id']) if (f in b) changes[f] = b[f] ? Number(b[f]) : null;
  if (!Object.keys(changes).length) throw new HttpError(400, 'Rien à modifier.');
  await updateRecord('piece', p.id, changes, req.user, { version: b.version }).catch((err) => {
    if (err.code === '23503') throw new HttpError(400, 'Emplacement ou fournisseur inconnu.');
    throw err;
  });
  res.json(await pieceByCode(req.params.code));
}));

// Everything that changes a piece's remaining quantity goes through here: row lock, journal line,
// status recomputed (stock / chute / épuisé), all in one transaction.
async function move(code, user, { type, compute, affaire = null, commentaire = null, source = 'bureau', clientId = null }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (clientId) {
      const dup = await client.query('SELECT piece_id FROM matiere_mouvements WHERE client_id = $1', [clientId]);
      if (dup.rows[0]) { await client.query('ROLLBACK'); return { deja: true }; }
    }
    const { rows } = await client.query(
      `SELECT p.id, p.quantite_restante::float8 AS restante, p.statut, m.longueur_mini::float8 AS mini, m.unite
         FROM matiere_pieces p JOIN matieres m ON m.id = p.matiere_id WHERE p.code = $1 FOR UPDATE OF p`, [codeOf(code)]);
    const p = rows[0];
    if (!p) throw new HttpError(404, 'Morceau introuvable');
    const next = round3(compute(p));
    const statut = statutOf(next, p.mini);
    await client.query(
      `UPDATE matiere_pieces SET quantite_restante = $1, statut = $2, version = version + 1, updated_at = now(), updated_by_id = $3, updated_by_nom = $4 WHERE id = $5`,
      [next, statut, user.id, user.nom, p.id]);
    await client.query(
      `INSERT INTO matiere_mouvements (piece_id, type, delta, restant_apres, affaire, commentaire, source, client_id, user_id, user_nom)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [p.id, type, round3(next - p.restante), next, affaire, commentaire, source, clientId, user.id, user.nom]);
    await client.query('COMMIT');
    return { deja: false, statut };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505' && String(err.constraint).includes('client_id')) return { deja: true };
    throw err;
  } finally {
    client.release();
  }
}

// Anyone: « j'ai pris 350 mm dans ce morceau pour l'affaire X ».
router.post('/pieces/:code(B\\d+)/prelevement', user, wrap(async (req, res) => {
  const b = req.body || {};
  const q = toQuantity(b.quantite);
  const clientId = b.client_id ? String(b.client_id) : null;
  if (clientId && !UUID.test(clientId)) throw new HttpError(400, 'client_id invalide');
  const r = await move(req.params.code, req.user, {
    type: 'prelevement', affaire: clean(b.affaire), commentaire: clean(b.commentaire), source: b.source === 'telephone' ? 'telephone' : 'bureau', clientId,
    compute: (p) => {
      if (p.statut === 'epuise' || p.restante <= 0) throw new HttpError(409, 'Ce morceau est épuisé.');
      if (q > p.restante + 1e-9) throw new HttpError(409, `Il ne reste que ${p.restante} ${p.unite} dans ce morceau : vous ne pouvez pas en retirer ${q}.`);
      return p.restante - q;
    },
  });
  res.json({ ok: true, ...r, piece: await pieceByCode(req.params.code) });
}));

// Manager: the real remaining length differs from the book (measured) → set it, reason required.
router.post('/pieces/:code(B\\d+)/correction', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const restant = toQuantity(b.restant, { allowZero: true });
  const commentaire = clean(b.commentaire);
  if (!commentaire) throw new HttpError(400, 'Expliquez la correction (mesure, erreur de saisie…).');
  await move(req.params.code, req.user, { type: 'correction', commentaire, compute: () => restant });
  res.json({ ok: true, piece: await pieceByCode(req.params.code) });
}));

router.post('/pieces/:code(B\\d+)/rebut', manager, wrap(async (req, res) => {
  await move(req.params.code, req.user, { type: 'rebut', commentaire: clean(req.body?.commentaire) || 'Mis au rebut', compute: () => 0 });
  res.json({ ok: true, piece: await pieceByCode(req.params.code) });
}));

// Who took what, newest first.
router.get('/mouvements', user, wrap(async (req, res) => {
  const params = [];
  const where = [];
  if (req.query.matiere_id) { params.push(Number(req.query.matiere_id)); where.push(`p.matiere_id = $${params.length}`); }
  if (req.query.type) { params.push(String(req.query.type)); where.push(`mv.type = $${params.length}`); }
  const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 200, 1), 1000);
  const { rows } = await pool.query(
    `SELECT mv.id, mv.type, mv.delta::float8 AS delta, mv.restant_apres::float8 AS restant_apres, mv.affaire, mv.commentaire, mv.source, mv.user_nom, mv.created_at,
            p.code, m.nom AS matiere_nom, m.unite
       FROM matiere_mouvements mv JOIN matiere_pieces p ON p.id = mv.piece_id JOIN matieres m ON m.id = p.matiere_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY mv.id DESC LIMIT ${limit}`, params);
  res.json(rows);
}));

// ── Demandes (matière ou commande) ───────────────────────
const DEMANDE_SQL = `
  SELECT d.*, d.quantite::float8 AS qte, m.nom AS matiere_nom, f.nom AS fournisseur
    FROM matiere_demandes d LEFT JOIN matieres m ON m.id = d.matiere_id LEFT JOIN fournisseurs f ON f.id = d.fournisseur_id`;
const OUVERTES = ['demandee', 'validee', 'commandee'];

router.get('/demandes', user, wrap(async (req, res) => {
  const params = [];
  const where = [];
  if (!isBuyer(req.user)) { params.push(req.user.id); where.push(`d.demandeur_id = $${params.length}`); }
  if (req.query.ouvertes === '1') where.push(`d.statut IN ('demandee','validee','commandee')`);
  else if (req.query.statut) { params.push(String(req.query.statut)); where.push(`d.statut = $${params.length}`); }
  const { rows } = await pool.query(`${DEMANDE_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (d.statut IN ('demandee','validee','commandee')) DESC, d.urgence = 'urgente' DESC, d.created_at DESC LIMIT 500`, params);
  res.json(rows);
}));

router.post('/demandes', user, wrap(async (req, res) => {
  const b = req.body || {};
  let matiere = null;
  if (b.matiere_id) {
    const { rows } = await pool.query('SELECT id, nom, unite FROM matieres WHERE id = $1', [Number(b.matiere_id)]);
    if (!rows[0]) throw new HttpError(400, 'Matière inconnue.');
    matiere = rows[0];
  }
  const libelle = clean(b.libelle) || matiere?.nom;
  if (!libelle) throw new HttpError(400, 'Dites quelle matière vous voulez (liste ou description).');
  const quantite = toQuantity(b.quantite);
  const urgence = b.urgence === 'urgente' ? 'urgente' : 'normale';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO matiere_demandes (code, matiere_id, libelle, quantite, unite, affaire, urgence, commentaire, demandeur_id, demandeur_nom)
       VALUES ('D' || lpad(nextval('seq_matiere_demande')::text, 5, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [matiere?.id ?? null, libelle, quantite, clean(b.unite) || matiere?.unite || null, clean(b.affaire), urgence, clean(b.commentaire), req.user.id, req.user.nom]);
    await logHistory(client, { entite: 'demande', id: rows[0].id, action: 'creation', changes: { demande: { de: null, vers: `${libelle} · ${quantite}` } }, user: req.user });
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

async function lockedDemande(client, id) {
  const { rows } = await client.query('SELECT * FROM matiere_demandes WHERE id = $1 FOR UPDATE', [Number(id)]);
  if (!rows[0]) throw new HttpError(404, 'Demande introuvable');
  return rows[0];
}

async function setStatut(client, d, statut, user, extra = {}) {
  await client.query(
    `UPDATE matiere_demandes SET statut = $1, fournisseur_id = COALESCE($2, fournisseur_id), reponse = COALESCE($3, reponse), traite_par_nom = $4,
            date_attendue = COALESCE($8::date, date_attendue), reference = COALESCE($9, reference),
            version = version + 1, updated_at = now(), updated_by_id = $5, updated_by_nom = $6 WHERE id = $7`,
    [statut, extra.fournisseur_id ?? null, extra.reponse ?? null, user.nom, user.id, user.nom, d.id, extra.date_attendue ?? null, extra.reference ?? null]);
  await logHistory(client, { entite: 'demande', id: d.id, action: 'modification', changes: { statut: { de: d.statut, vers: statut }, ...(extra.reponse ? { reponse: { de: null, vers: extra.reponse } } : {}), ...(extra.date_attendue ? { date_attendue: { de: d.date_attendue, vers: extra.date_attendue } } : {}), ...(extra.reference ? { reference: { de: d.reference, vers: extra.reference } } : {}) }, user });
}

const FLOW = {
  valider: { de: ['demandee'], vers: 'validee' },
  commander: { de: ['demandee', 'validee'], vers: 'commandee' },
  refuser: { de: ['demandee', 'validee', 'commandee'], vers: 'refusee' },
};

router.post('/demandes/:id(\\d+)/traiter', buyer, wrap(async (req, res) => {
  const b = req.body || {};
  const step = FLOW[b.action];
  if (!step) throw new HttpError(400, 'Action inconnue (valider, commander, refuser).');
  const reponse = clean(b.reponse);
  const dateAttendue = clean(b.date_attendue);
  if (dateAttendue && !/^\d{4}-\d{2}-\d{2}$/.test(dateAttendue)) throw new HttpError(400, 'Délai de livraison : date invalide.');
  if (b.action === 'refuser' && !reponse) throw new HttpError(400, 'Indiquez la raison du refus : le demandeur la verra.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const d = await lockedDemande(client, req.params.id);
    if (b.version != null && b.version !== '' && Number(b.version) !== d.version) throw new HttpError(409, `Cette demande vient d’être modifiée par ${d.updated_by_nom || 'quelqu’un d’autre'}. Rechargez la liste.`);
    if (!step.de.includes(d.statut)) throw new HttpError(409, `Cette demande est déjà « ${d.statut} » : action impossible.`);
    await setStatut(client, d, step.vers, req.user, { fournisseur_id: b.fournisseur_id ? Number(b.fournisseur_id) : null, reponse, date_attendue: b.action === 'refuser' ? null : dateAttendue, reference: b.action === 'refuser' ? null : clean(b.reference) });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23503') throw new HttpError(400, 'Fournisseur inconnu.');
    throw err;
  } finally {
    client.release();
  }
  res.json((await pool.query(`${DEMANDE_SQL} WHERE d.id = $1`, [Number(req.params.id)])).rows[0]);
}));

router.post('/demandes/:id(\\d+)/annuler', user, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const d = await lockedDemande(client, req.params.id);
    if (!isBuyer(req.user) && d.demandeur_id !== req.user.id) throw new HttpError(403, `Cette demande est au nom de ${d.demandeur_nom} : seul lui (ou le service Achat) peut l’annuler.`);
    if (!OUVERTES.includes(d.statut)) throw new HttpError(409, `Cette demande est déjà « ${d.statut} ».`);
    if (!isBuyer(req.user) && d.statut === 'commandee') throw new HttpError(409, 'La commande est déjà passée : demandez au service Achat de l’annuler.');
    await setStatut(client, d, 'annulee', req.user, {});
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json((await pool.query(`${DEMANDE_SQL} WHERE d.id = $1`, [Number(req.params.id)])).rows[0]);
}));

// La matière est arrivée : on crée les morceaux (avec emplacement, n° de coulée…) et la demande est soldée.
router.post('/demandes/:id(\\d+)/recevoir', buyer, wrap(async (req, res) => {
  const b = req.body || {};
  const lots = Array.isArray(b.pieces) ? b.pieces : [];
  if (!lots.length) throw new HttpError(400, 'Indiquez ce qui est arrivé (au moins un morceau).');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const d = await lockedDemande(client, req.params.id);
    if (!OUVERTES.includes(d.statut)) throw new HttpError(409, `Cette demande est déjà « ${d.statut} ».`);
    const matiereId = b.matiere_id ? Number(b.matiere_id) : d.matiere_id;
    if (!matiereId) throw new HttpError(400, 'Rattachez cette demande à une matière de la liste (créez-la d’abord si elle n’existe pas).');
    const made = [];
    for (const lot of lots) made.push(...(await createPieces(client, { ...lot, matiere_id: matiereId, demande_id: d.id, fournisseur_id: lot.fournisseur_id || b.fournisseur_id || d.fournisseur_id }, req.user)));
    if (!d.matiere_id) await client.query('UPDATE matiere_demandes SET matiere_id = $1 WHERE id = $2', [matiereId, d.id]);
    await setStatut(client, d, 'recue', req.user, { reponse: clean(b.reponse) });
    await client.query('COMMIT');
    res.json({ ok: true, pieces: made.map((p) => p.code) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ── Résumé (bandeau de la page) ──────────────────────────
router.get('/resume', user, wrap(async (req, res) => {
  const mgr = isBuyer(req.user);
  const [{ rows: a }, { rows: d }, { rows: m }] = await Promise.all([
    pool.query(`SELECT count(*)::int AS n FROM matieres m LEFT JOIN (SELECT matiere_id, sum(quantite_restante) AS total FROM matiere_pieces WHERE statut <> 'epuise' GROUP BY matiere_id) t ON t.matiere_id = m.id
                 WHERE m.actif AND m.stock_mini > 0 AND COALESCE(t.total, 0) <= m.stock_mini`),
    pool.query(`SELECT count(*) FILTER (WHERE statut = 'demandee')::int AS a_traiter, count(*) FILTER (WHERE statut IN ('validee','commandee'))::int AS en_cours FROM matiere_demandes ${mgr ? '' : 'WHERE demandeur_id = $1'}`, mgr ? [] : [req.user.id]),
    pool.query(`SELECT count(*)::int AS n FROM matiere_pieces WHERE statut <> 'epuise'`),
  ]);
  res.json({ a_commander: a[0].n, demandes_a_traiter: d[0].a_traiter, demandes_en_cours: d[0].en_cours, morceaux: m[0].n });
}));

router.get('/historique/:entite/:id(\\d+)', user, wrap(async (req, res) => {
  if (!['matiere', 'piece', 'demande'].includes(req.params.entite)) throw new HttpError(404, 'Inconnu');
  res.json(await historyOf(req.params.entite, req.params.id));
}));

// ── Export Excel (gestionnaire) : ce qu'il y a en stock, les demandes, qui a pris quoi ──
router.get('/export.xlsx', manager, wrap(async (_req, res) => {
  const wb = new ExcelJS.Workbook();
  const head = (ws) => { ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
  const s1 = wb.addWorksheet('Stock');
  s1.columns = [
    { header: 'Code', key: 'code', width: 10 }, { header: 'Matière', key: 'matiere', width: 34 }, { header: 'Reste', key: 'reste', width: 12 },
    { header: 'Unité', key: 'unite', width: 8 }, { header: 'Initial', key: 'initial', width: 12 }, { header: 'État', key: 'etat', width: 10 },
    { header: 'Emplacement', key: 'emp', width: 26 }, { header: 'N° de coulée', key: 'coulee', width: 16 }, { header: 'Certificat', key: 'cert', width: 16 },
    { header: 'Fournisseur', key: 'four', width: 22 }, { header: 'Entré le', key: 'date', width: 16 },
  ];
  for (const p of (await pool.query(`${PIECE_SQL} WHERE p.statut <> 'epuise' ORDER BY lower(m.nom), p.quantite_restante DESC, p.id`)).rows) {
    s1.addRow({ code: p.code, matiere: p.matiere_nom, reste: p.restante, unite: p.unite, initial: p.initiale, etat: p.statut === 'chute' ? 'chute' : 'stock', emp: p.emplacement, coulee: p.n_coulee, cert: p.certificat, four: p.fournisseur, date: new Date(p.created_at) });
  }
  s1.getColumn('date').numFmt = 'dd/mm/yyyy'; head(s1);
  const s2 = wb.addWorksheet('Matières');
  s2.columns = [
    { header: 'Matière', key: 'nom', width: 34 }, { header: 'Nuance', key: 'nuance', width: 14 }, { header: 'Forme', key: 'forme', width: 16 }, { header: 'Dimensions', key: 'dim', width: 16 },
    { header: 'Total en stock', key: 'total', width: 14 }, { header: 'Unité', key: 'unite', width: 8 }, { header: 'Morceaux', key: 'nb', width: 10 }, { header: 'Dont chutes', key: 'chutes', width: 11 },
    { header: 'Seuil d’alerte', key: 'mini', width: 13 }, { header: 'À commander', key: 'cmd', width: 12 }, { header: 'Fournisseurs', key: 'four', width: 40 },
  ];
  for (const m of (await pool.query(`${MATIERE_SQL} WHERE m.actif ORDER BY lower(m.nom)`)).rows) {
    s2.addRow({ nom: m.nom, nuance: m.nuance, forme: m.forme, dim: m.dimensions, total: m.total, unite: m.unite, nb: m.nb_pieces, chutes: m.nb_chutes, mini: Number(m.stock_mini), cmd: m.a_commander ? 'oui' : '', four: m.fournisseurs.map((f) => f.nom).join(', ') });
  }
  head(s2);
  const s3 = wb.addWorksheet('Demandes');
  s3.columns = [
    { header: 'Code', key: 'code', width: 10 }, { header: 'Date', key: 'date', width: 16 }, { header: 'Demandeur', key: 'qui', width: 22 }, { header: 'Matière', key: 'lib', width: 34 },
    { header: 'Quantité', key: 'q', width: 10 }, { header: 'Unité', key: 'u', width: 8 }, { header: 'Affaire', key: 'aff', width: 16 }, { header: 'Urgence', key: 'urg', width: 10 },
    { header: 'Statut', key: 'st', width: 12 }, { header: 'Fournisseur', key: 'four', width: 22 }, { header: 'Traité par', key: 'par', width: 20 }, { header: 'Réponse', key: 'rep', width: 30 },
  ];
  for (const d of (await pool.query(`${DEMANDE_SQL} ORDER BY d.created_at DESC LIMIT 20000`)).rows) {
    s3.addRow({ code: d.code, date: new Date(d.created_at), qui: d.demandeur_nom, lib: d.libelle, q: d.qte, u: d.unite, aff: d.affaire, urg: d.urgence, st: d.statut, four: d.fournisseur, par: d.traite_par_nom, rep: d.reponse });
  }
  s3.getColumn('date').numFmt = 'dd/mm/yyyy hh:mm'; head(s3);
  const s4 = wb.addWorksheet('Retraits');
  s4.columns = [
    { header: 'Date', key: 'date', width: 18 }, { header: 'Qui', key: 'qui', width: 22 }, { header: 'Matière', key: 'mat', width: 34 }, { header: 'Morceau', key: 'code', width: 10 },
    { header: 'Type', key: 'type', width: 12 }, { header: 'Quantité', key: 'delta', width: 12 }, { header: 'Reste après', key: 'reste', width: 12 }, { header: 'Unité', key: 'u', width: 8 },
    { header: 'Affaire', key: 'aff', width: 16 }, { header: 'Commentaire', key: 'com', width: 34 },
  ];
  const mv = await pool.query(
    `SELECT mv.*, mv.delta::float8 AS d, mv.restant_apres::float8 AS r, p.code, m.nom AS matiere_nom, m.unite
       FROM matiere_mouvements mv JOIN matiere_pieces p ON p.id = mv.piece_id JOIN matieres m ON m.id = p.matiere_id ORDER BY mv.id DESC LIMIT 50000`);
  for (const x of mv.rows) s4.addRow({ date: new Date(x.created_at), qui: x.user_nom, mat: x.matiere_nom, code: x.code, type: x.type, delta: x.d, reste: x.r, u: x.unite, aff: x.affaire, com: x.commentaire });
  s4.getColumn('date').numFmt = 'dd/mm/yyyy hh:mm'; head(s4);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', 'attachment; filename="stock-matiere.xlsx"');
  await wb.xlsx.write(res);
  res.end();
}));

export default router;
