// Commandes fournisseurs : brouillon -> envoyée -> reçue (partiellement) ; annulée.
// Rien ne part chez le fournisseur tout seul : le gestionnaire valide, imprime le bon (PDF)
// et le transmet lui-même. La réception passe par des mouvements d'entrée (journal du stock).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { HttpError, wrap, toQuantity, listOf } from '../utils.js';
import { recordMovement } from '../services/stock.js';
import { logHistory, historyOf, updateRecord } from '../services/modifs.js';

const router = Router();
const user = requireApp('stock', 'user');
const manager = requireApp('stock', 'achat');   // Achat (et gestionnaire) passe et suit les commandes fournisseurs
const MM = 72 / 25.4;
const LOGO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'logo.png');
const clean = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const STATUTS = ['brouillon', 'envoyee', 'partielle', 'recue', 'annulee'];

const LIST_SQL = `
  SELECT c.*, f.nom AS fournisseur_nom,
         (SELECT count(*)::int FROM commande_lignes l WHERE l.commande_id = c.id) AS nb_lignes,
         (SELECT COALESCE(sum(l.quantite_commandee), 0) FROM commande_lignes l WHERE l.commande_id = c.id) AS total_commande,
         (SELECT COALESCE(sum(LEAST(l.quantite_recue, l.quantite_commandee)), 0) FROM commande_lignes l WHERE l.commande_id = c.id) AS total_recu
    FROM commandes c JOIN fournisseurs f ON f.id = c.fournisseur_id`;

async function detail(code) {
  const { rows } = await pool.query(`${LIST_SQL} WHERE c.code = $1`, [String(code).toUpperCase()]);
  const commande = rows[0];
  if (!commande) throw new HttpError(404, 'Commande introuvable');
  const four = await pool.query('SELECT nom, contact, email, tel, lien FROM fournisseurs WHERE id = $1', [commande.fournisseur_id]);
  const lignes = await pool.query(
    `SELECT l.id, l.quantite_commandee, l.quantite_recue, a.id AS article_id, a.code, a.nom, a.unite, a.ref_fournisseur,
            a.emplacement_defaut_id, ec.chemin AS emplacement_defaut_chemin
       FROM commande_lignes l JOIN articles a ON a.id = l.article_id
       LEFT JOIN emplacements_chemin ec ON ec.id = a.emplacement_defaut_id
      WHERE l.commande_id = $1 ORDER BY lower(a.nom)`, [commande.id]);
  const receptions = await pool.query(
    `SELECT m.id, m.created_at, m.quantite, m.created_by_nom, m.commentaire, a.code, a.nom, a.unite, ed.chemin AS dest_chemin
       FROM mouvements m JOIN commande_lignes l ON l.id = m.commande_ligne_id JOIN articles a ON a.id = m.article_id
       LEFT JOIN emplacements_chemin ed ON ed.id = m.emplacement_dest_id
      WHERE l.commande_id = $1 AND m.type = 'entree' ORDER BY m.created_at DESC`, [commande.id]);
  return { commande, fournisseur: four.rows[0], lignes: lignes.rows, receptions: receptions.rows };
}

// Locks the order, checks status and version, runs the change, bumps version, logs it.
async function change(actor, id, { statuts, version, action, log }, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM commandes WHERE id = $1 FOR UPDATE', [Number(id)]);
    const c = rows[0];
    if (!c) throw new HttpError(404, 'Commande introuvable');
    if (statuts && !statuts.includes(c.statut)) throw new HttpError(409, `Action impossible : la commande ${c.code} est « ${c.statut} ».`);
    if (version !== undefined && version !== null && version !== '' && Number(version) !== c.version) {
      throw new HttpError(409, `Cette commande a été modifiée par ${c.updated_by_nom || c.created_by_nom || 'quelqu’un d’autre'} pendant que vous la regardiez. Rouvrez-la pour voir la dernière version.`);
    }
    const result = await fn(client, c);
    await client.query(
      'UPDATE commandes SET version = version + 1, updated_at = now(), updated_by_id = $1, updated_by_nom = $2 WHERE id = $3',
      [actor.id, actor.nom, c.id]);
    await logHistory(client, { entite: 'commande', id: c.id, action, changes: log ? log(result, c) : {}, user: actor });
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
// The acting user travels with each call (never in shared state: requests run concurrently).
const act = (req, id, opts, fn) => change(req.user, id, opts, fn);

async function newCommande(client, { fournisseurId, commentaire, dateAttendue }, u) {
  const { rows } = await client.query(
    `INSERT INTO commandes (code, fournisseur_id, commentaire, date_attendue, created_by_id, created_by_nom)
     VALUES ('BC' || lpad(nextval('seq_commande')::text, 5, '0'), $1, $2, $3, $4, $5) RETURNING *`,
    [fournisseurId, commentaire, dateAttendue, u.id, u.nom]);
  await logHistory(client, { entite: 'commande', id: rows[0].id, action: 'creation', changes: {}, user: u });
  return rows[0];
}

const qty = (v) => toQuantity(v);

// ── Export Excel : les commandes et leurs lignes (qui a commandé, quand, ce qui est reçu) ──
router.get('/export.xlsx', manager, wrap(async (_req, res) => {
  const wb = new ExcelJS.Workbook();
  const SL = { brouillon: 'Brouillon', envoyee: 'Envoyée', partielle: 'Reçue en partie', recue: 'Reçue', annulee: 'Annulée' };
  const { rows } = await pool.query(`${LIST_SQL} ORDER BY c.created_at DESC, c.id DESC LIMIT 20000`);
  const s1 = wb.addWorksheet('Commandes');
  s1.columns = [
    { header: 'Commande', key: 'code', width: 11 }, { header: 'Fournisseur', key: 'f', width: 26 }, { header: 'État', key: 'st', width: 16 },
    { header: 'Réf. fournisseur', key: 'ref', width: 18 }, { header: 'Créée le', key: 'cr', width: 17 }, { header: 'Créée par', key: 'crp', width: 24 },
    { header: 'Envoyée le', key: 'en', width: 17 }, { header: 'Envoyée par', key: 'enp', width: 24 }, { header: 'Livraison attendue', key: 'att', width: 17 },
    { header: 'Articles', key: 'n', width: 9 }, { header: 'Qté commandée', key: 'qc', width: 14 }, { header: 'Qté reçue', key: 'qr', width: 11 },
    { header: 'Clôturée le', key: 'cl', width: 17 }, { header: 'Remarque', key: 'com', width: 30 },
  ];
  for (const c of rows) {
    s1.addRow({ code: c.code, f: c.fournisseur_nom, st: SL[c.statut], ref: c.reference, cr: new Date(c.created_at), crp: c.created_by_nom,
      en: c.date_envoi ? new Date(c.date_envoi) : null, enp: c.envoyee_par_nom, att: c.date_attendue ? new Date(`${c.date_attendue}T12:00:00`) : null,
      n: c.nb_lignes, qc: c.total_commande, qr: c.total_recu, cl: c.date_cloture ? new Date(c.date_cloture) : null, com: c.commentaire });
  }
  for (const k of ['cr', 'en', 'cl']) s1.getColumn(k).numFmt = 'dd/mm/yyyy hh:mm';
  s1.getColumn('att').numFmt = 'dd/mm/yyyy';
  s1.getRow(1).font = { bold: true };
  s1.views = [{ state: 'frozen', ySplit: 1 }];
  const s2 = wb.addWorksheet('Lignes');
  s2.columns = [
    { header: 'Commande', key: 'code', width: 11 }, { header: 'Fournisseur', key: 'f', width: 26 }, { header: 'État', key: 'st', width: 16 },
    { header: 'Code article', key: 'a', width: 11 }, { header: 'Article', key: 'nom', width: 36 }, { header: 'Réf. fournisseur', key: 'ref', width: 18 },
    { header: 'Commandé', key: 'qc', width: 11 }, { header: 'Reçu', key: 'qr', width: 9 }, { header: 'Reste', key: 'reste', width: 9 }, { header: 'Unité', key: 'u', width: 9 },
  ];
  const ls = await pool.query(
    `SELECT c.code, c.statut, f.nom AS fournisseur, a.code AS acode, a.nom, a.ref_fournisseur, a.unite, l.quantite_commandee, l.quantite_recue
       FROM commande_lignes l JOIN commandes c ON c.id = l.commande_id JOIN fournisseurs f ON f.id = c.fournisseur_id JOIN articles a ON a.id = l.article_id
      ORDER BY c.created_at DESC, c.id DESC, lower(a.nom) LIMIT 100000`);
  for (const l of ls.rows) {
    s2.addRow({ code: l.code, f: l.fournisseur, st: SL[l.statut], a: l.acode, nom: l.nom, ref: l.ref_fournisseur, qc: l.quantite_commandee, qr: l.quantite_recue,
      reste: ['envoyee', 'partielle'].includes(l.statut) ? Math.max(0, l.quantite_commandee - l.quantite_recue) : 0, u: l.unite });
  }
  s2.getRow(1).font = { bold: true };
  s2.views = [{ state: 'frozen', ySplit: 1 }];
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', 'attachment; filename="commandes.xlsx"');
  await wb.xlsx.write(res);
  res.end();
}));

// ── Lecture ──────────────────────────────────────────────
router.get('/', user, wrap(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.statut === 'ouvertes') where.push("c.statut IN ('brouillon', 'envoyee', 'partielle')");
  else if (STATUTS.includes(req.query.statut)) { params.push(req.query.statut); where.push(`c.statut = $${params.length}`); }
  if (req.query.fournisseur) { params.push(Number(req.query.fournisseur)); where.push(`c.fournisseur_id = $${params.length}`); }
  const { rows } = await pool.query(
    `${LIST_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.created_at DESC, c.id DESC LIMIT 300`, params);
  res.json(rows);
}));

// Orders still waiting for goods that contain this article (phone: "N attendus").
router.get('/en-attente/:codeArticle', user, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.code, c.statut, c.date_attendue, f.nom AS fournisseur_nom, l.id AS ligne_id,
            l.quantite_commandee, l.quantite_recue
       FROM commande_lignes l JOIN commandes c ON c.id = l.commande_id JOIN fournisseurs f ON f.id = c.fournisseur_id
       JOIN articles a ON a.id = l.article_id
      WHERE a.code = $1 AND c.statut IN ('envoyee', 'partielle') AND l.quantite_recue < l.quantite_commandee
      ORDER BY c.date_envoi`, [String(req.params.codeArticle).toUpperCase()]);
  res.json(rows);
}));

router.get('/:code', user, wrap(async (req, res) => {
  res.json(await detail(req.params.code));
}));

router.get('/:code/historique', user, wrap(async (req, res) => {
  const { commande } = await detail(req.params.code);
  res.json(await historyOf('commande', commande.id));
}));

// ── Création ─────────────────────────────────────────────
router.post('/', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const fournisseurId = Number(b.fournisseur_id);
  if (!fournisseurId) throw new HttpError(400, 'Choisissez le fournisseur.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const f = await client.query('SELECT id, actif FROM fournisseurs WHERE id = $1', [fournisseurId]);
    if (!f.rows[0]) throw new HttpError(400, 'Fournisseur inconnu.');
    const c = await newCommande(client, { fournisseurId, commentaire: clean(b.commentaire), dateAttendue: clean(b.date_attendue) }, req.user);
    for (const l of listOf(b.lignes)) {
      await client.query(
        'INSERT INTO commande_lignes (commande_id, article_id, quantite_commandee) VALUES ($1, $2, $3) ON CONFLICT (commande_id, article_id) DO NOTHING',
        [c.id, Number(l.article_id), qty(l.quantite)]);
    }
    await client.query('COMMIT');
    res.status(201).json(await detail(c.code));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23503') throw new HttpError(400, 'Article inconnu.');
    throw err;
  } finally {
    client.release();
  }
}));

// One draft per supplier from the "à commander" list. Articles already in a draft are not added twice.
router.post('/generer', manager, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(3, 0)'); // two people clicking together: no duplicate drafts
    const { rows } = await client.query(
      `SELECT a.id, a.code, a.nom, a.fournisseur_id, a.quantite_commande, a.seuil_alerte, COALESCE(t.total, 0) AS total
         FROM articles a
         LEFT JOIN (SELECT article_id, SUM(quantite) AS total FROM stock_actuel GROUP BY article_id) t ON t.article_id = a.id
         LEFT JOIN (SELECT l.article_id, SUM(GREATEST(l.quantite_commandee - l.quantite_recue, 0)) AS attendu
                      FROM commande_lignes l JOIN commandes c ON c.id = l.commande_id
                     WHERE c.statut IN ('envoyee', 'partielle') GROUP BY l.article_id) cm ON cm.article_id = a.id
        WHERE a.actif AND a.seuil_alerte IS NOT NULL AND COALESCE(t.total, 0) + COALESCE(cm.attendu, 0) <= a.seuil_alerte
          AND NOT EXISTS (SELECT 1 FROM commande_lignes l JOIN commandes c ON c.id = l.commande_id
                           WHERE l.article_id = a.id AND c.statut = 'brouillon')
        ORDER BY a.id`);
    const sans = rows.filter((a) => !a.fournisseur_id).map((a) => ({ code: a.code, nom: a.nom }));
    const byF = new Map();
    for (const a of rows.filter((x) => x.fournisseur_id)) {
      if (!byF.has(a.fournisseur_id)) byF.set(a.fournisseur_id, []);
      byF.get(a.fournisseur_id).push(a);
    }
    const touches = [];
    let ajoutes = 0;
    for (const [fid, arts] of byF) {
      const d = await client.query("SELECT * FROM commandes WHERE fournisseur_id = $1 AND statut = 'brouillon' ORDER BY id DESC LIMIT 1 FOR UPDATE", [fid]);
      const c = d.rows[0] || await newCommande(client, { fournisseurId: fid, commentaire: null, dateAttendue: null }, req.user);
      for (const a of arts) {
        const q = a.quantite_commande ?? Math.max(a.seuil_alerte - a.total, 1);
        await client.query('INSERT INTO commande_lignes (commande_id, article_id, quantite_commandee) VALUES ($1, $2, $3)', [c.id, a.id, q]);
        ajoutes++;
      }
      await client.query('UPDATE commandes SET version = version + 1, updated_at = now(), updated_by_id = $1, updated_by_nom = $2 WHERE id = $3',
        [req.user.id, req.user.nom, c.id]);
      await logHistory(client, { entite: 'commande', id: c.id, action: 'modification', changes: { lignes: { de: null, vers: `${arts.length} article(s) ajouté(s) depuis « À commander »` } }, user: req.user });
      touches.push(c.code);
    }
    await client.query('COMMIT');
    res.json({ commandes: touches, ajoutes, sans_fournisseur: sans });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ── Modification (en-tête, lignes tant que brouillon) ────
router.patch('/:id', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const changes = {};
  if ('reference' in b) changes.reference = clean(b.reference);
  if ('commentaire' in b) changes.commentaire = clean(b.commentaire);
  if ('date_attendue' in b) changes.date_attendue = clean(b.date_attendue);
  if (!Object.keys(changes).length) throw new HttpError(400, 'Rien à modifier.');
  const { rows } = await pool.query('SELECT statut FROM commandes WHERE id = $1', [Number(req.params.id)]);
  if (!rows[0]) throw new HttpError(404, 'Commande introuvable');
  if (['recue', 'annulee'].includes(rows[0].statut)) throw new HttpError(409, 'Commande terminée : plus modifiable.');
  await updateRecord('commande', req.params.id, changes, req.user, { version: b.version });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.json(await detail(c.rows[0].code));
}));

router.post('/:id/lignes', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const q = qty(b.quantite);
  await act(req, req.params.id, { statuts: ['brouillon'], version: b.version, action: 'modification',
    log: (r) => ({ lignes: { de: null, vers: `+ ${r.nom} × ${q}` } }) }, async (client, c) => {
    const a = await client.query('SELECT id, nom, actif FROM articles WHERE id = $1', [Number(b.article_id)]);
    if (!a.rows[0] || !a.rows[0].actif) throw new HttpError(400, 'Article inconnu ou désactivé.');
    const ex = await client.query('SELECT 1 FROM commande_lignes WHERE commande_id = $1 AND article_id = $2', [c.id, a.rows[0].id]);
    if (ex.rows.length) throw new HttpError(409, 'Cet article est déjà dans la commande : modifiez sa quantité.');
    await client.query('INSERT INTO commande_lignes (commande_id, article_id, quantite_commandee) VALUES ($1, $2, $3)', [c.id, a.rows[0].id, q]);
    return a.rows[0];
  });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.status(201).json(await detail(c.rows[0].code));
}));

router.patch('/:id/lignes/:ligne', manager, wrap(async (req, res) => {
  const b = req.body || {};
  const q = qty(b.quantite);
  await act(req, req.params.id, { statuts: ['brouillon'], version: b.version, action: 'modification',
    log: (r) => ({ lignes: { de: `${r.nom} × ${r.avant}`, vers: `${r.nom} × ${q}` } }) }, async (client, c) => {
    const l = await client.query(
      `SELECT l.id, l.quantite_commandee, a.nom FROM commande_lignes l JOIN articles a ON a.id = l.article_id
        WHERE l.id = $1 AND l.commande_id = $2`, [Number(req.params.ligne), c.id]);
    if (!l.rows[0]) throw new HttpError(404, 'Ligne introuvable');
    await client.query('UPDATE commande_lignes SET quantite_commandee = $1 WHERE id = $2', [q, l.rows[0].id]);
    return { nom: l.rows[0].nom, avant: l.rows[0].quantite_commandee };
  });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.json(await detail(c.rows[0].code));
}));

router.delete('/:id/lignes/:ligne', manager, wrap(async (req, res) => {
  await act(req, req.params.id, { statuts: ['brouillon'], version: req.query.version, action: 'modification',
    log: (r) => ({ lignes: { de: `${r.nom} × ${r.quantite_commandee}`, vers: null } }) }, async (client, c) => {
    const l = await client.query(
      `DELETE FROM commande_lignes l USING articles a WHERE l.id = $1 AND l.commande_id = $2 AND a.id = l.article_id
       RETURNING a.nom, l.quantite_commandee`, [Number(req.params.ligne), c.id]);
    if (!l.rows[0]) throw new HttpError(404, 'Ligne introuvable');
    return l.rows[0];
  });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.json(await detail(c.rows[0].code));
}));

// ── Statuts ──────────────────────────────────────────────
router.post('/:id/envoyer', manager, wrap(async (req, res) => {
  await act(req, req.params.id, { statuts: ['brouillon'], version: req.body?.version, action: 'envoi',
    log: () => ({ statut: { de: 'brouillon', vers: 'envoyée' } }) }, async (client, c) => {
    const n = await client.query('SELECT count(*)::int AS n FROM commande_lignes WHERE commande_id = $1', [c.id]);
    if (!n.rows[0].n) throw new HttpError(400, 'La commande est vide : ajoutez au moins un article.');
    await client.query("UPDATE commandes SET statut = 'envoyee', date_envoi = now(), envoyee_par_nom = $1 WHERE id = $2", [req.user.nom, c.id]);
  });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.json(await detail(c.rows[0].code));
}));

router.post('/:id/annuler', manager, wrap(async (req, res) => {
  await act(req, req.params.id, { statuts: ['brouillon', 'envoyee', 'partielle'], version: req.body?.version, action: 'annulation',
    log: (r) => ({ statut: { de: r.avant, vers: 'annulée' }, motif: { de: null, vers: clean(req.body?.motif) } }) }, async (client, c) => {
    const rec = await client.query('SELECT COALESCE(sum(quantite_recue), 0) AS q FROM commande_lignes WHERE commande_id = $1', [c.id]);
    if (Number(rec.rows[0].q) > 0) throw new HttpError(409, 'Une partie est déjà reçue : utilisez « Clore » pour solder le reste.');
    await client.query("UPDATE commandes SET statut = 'annulee', date_cloture = now() WHERE id = $1", [c.id]);
    return { avant: c.statut };
  });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.json(await detail(c.rows[0].code));
}));

// Partially received and the rest will never come: close it.
router.post('/:id/clore', manager, wrap(async (req, res) => {
  await act(req, req.params.id, { statuts: ['partielle'], version: req.body?.version, action: 'cloture',
    log: () => ({ statut: { de: 'partielle', vers: 'reçue (solde annulé)' }, motif: { de: null, vers: clean(req.body?.motif) } }) }, async (client, c) => {
    await client.query("UPDATE commandes SET statut = 'recue', date_cloture = now() WHERE id = $1", [c.id]);
  });
  const c = await pool.query('SELECT code FROM commandes WHERE id = $1', [Number(req.params.id)]);
  res.json(await detail(c.rows[0].code));
}));

// ── Réception : une entrée de stock par ligne, rattachée à la commande ──
// lignes: [{ ligne_id, quantite, dest, client_id }]. Chaque ligne est atomique ; un
// renvoi avec le même client_id ne compte pas deux fois.
router.post('/:id/reception', user, wrap(async (req, res) => {
  const c = await pool.query('SELECT id, code, statut FROM commandes WHERE id = $1', [Number(req.params.id)]);
  if (!c.rows[0]) throw new HttpError(404, 'Commande introuvable');
  const recus = [];
  const erreurs = [];
  for (const l of listOf(req.body?.lignes)) {
    if (!(Number(l.quantite) > 0)) continue; // ligne laissée à 0 : non reçue
    try {
      const r = await pool.query(
        `SELECT a.code FROM commande_lignes l JOIN articles a ON a.id = l.article_id WHERE l.id = $1 AND l.commande_id = $2`,
        [Number(l.ligne_id), c.rows[0].id]);
      if (!r.rows[0]) throw new HttpError(404, 'Ligne introuvable dans cette commande');
      await recordMovement({
        article: r.rows[0].code, type: 'entree', quantite: l.quantite, dest: l.dest, commande_ligne_id: l.ligne_id,
        commentaire: `Réception ${c.rows[0].code}${req.body?.commentaire ? ' : ' + req.body.commentaire : ''}`,
        source: req.body?.source === 'telephone' ? 'telephone' : 'hub', client_id: l.client_id,
      }, req.user);
      recus.push(l.ligne_id);
    } catch (err) {
      if (!err.status) throw err;
      erreurs.push({ ligne_id: l.ligne_id, message: err.message });
    }
  }
  res.json({ recus, erreurs, ...(await detail(c.rows[0].code)) });
}));

// ── Bon de commande (PDF) ────────────────────────────────
router.get('/:code/bon.pdf', manager, wrap(async (req, res) => {
  const { commande: c, fournisseur: f, lignes } = await detail(req.params.code);
  const doc = new PDFDocument({ size: 'A4', margin: 18 * MM, info: { Title: `Bon de commande ${c.code}` } });
  doc.on('error', (err) => { console.error('PDF bon de commande :', err.message); res.destroy(); });
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${c.code}.pdf"`);
  doc.pipe(res);
  if (fs.existsSync(LOGO)) doc.image(LOGO, 18 * MM, 15 * MM, { fit: [40 * MM, 12 * MM] });
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#000').text('BON DE COMMANDE', 18 * MM, 32 * MM);
  doc.font('Helvetica').fontSize(10).fillColor('#444')
    .text(`${c.code}${c.reference ? ' · votre réf. ' + c.reference : ''}`, 18 * MM, 41 * MM)
    .text(`Émis le ${new Date().toLocaleDateString('fr-FR')} par ${req.user.nom}`)
    .text(c.date_attendue ? `Livraison souhaitée avant le ${new Date(c.date_attendue).toLocaleDateString('fr-FR')}` : '');
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#000').text('Fournisseur', 120 * MM, 15 * MM)
    .font('Helvetica').fontSize(10).text(f.nom)
    .text([f.contact, f.tel, f.email].filter(Boolean).join(' · '), { width: 72 * MM });
  let y = 62 * MM;
  const col = { des: 18 * MM, ref: 105 * MM, qte: 150 * MM, uni: 170 * MM };
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#000');
  doc.text('Désignation', col.des, y).text('Référence', col.ref, y).text('Quantité', col.qte, y, { width: 18 * MM, align: 'right' }).text('Unité', col.uni, y);
  y += 5 * MM;
  doc.moveTo(18 * MM, y).lineTo(192 * MM, y).lineWidth(0.6).strokeColor('#000').stroke();
  y += 2 * MM;
  doc.font('Helvetica').fontSize(10);
  for (const l of lignes) {
    if (y > 265 * MM) { doc.addPage(); y = 20 * MM; }
    doc.text(l.nom, col.des, y, { width: 84 * MM, height: 10 * MM, ellipsis: true })
      .text(l.ref_fournisseur || '', col.ref, y, { width: 42 * MM, lineBreak: false })
      .font('Helvetica-Bold').text(String(l.quantite_commandee).replace('.', ','), col.qte, y, { width: 18 * MM, align: 'right' })
      .font('Helvetica').text(l.unite, col.uni, y, { width: 20 * MM, lineBreak: false });
    y += 8 * MM;
  }
  if (c.commentaire) { y += 4 * MM; doc.font('Helvetica-Oblique').fontSize(10).text(`Remarque : ${c.commentaire}`, 18 * MM, y, { width: 174 * MM }); }
  doc.end();
}));

export default router;
