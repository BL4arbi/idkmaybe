import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { HttpError, wrap, toQuantity } from '../utils.js';
import { recordMovement, stockState } from '../services/stock.js';
import { ARTICLE_SELECT, createArticle, ensureEmplacementPath, ensureFournisseur, ensureUnite } from '../services/articles.js';
import { labelsPdf, qrPng, FORMATS, formatKey, perPage } from '../services/labels.js';
import { updateRecord, historyOf, logHistory } from '../services/modifs.js';

const router = Router();
const uploadDir = () => path.resolve(process.env.UPLOAD_DIR || './uploads');
const clean = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
// Supplier link: http(s) only ("exemple.fr" becomes "https://exemple.fr").
function normLien(v) {
  const s = clean(v);
  if (!s) return null;
  const full = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  let u;
  try { u = new URL(full); } catch { throw new HttpError(400, 'Lien invalide.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'Le lien doit commencer par http:// ou https://.');
  return u.toString();
}
const user = requireApp('stock', 'user');
const manager = requireApp('stock', 'gestionnaire');
// Shared with the raw-material app: places, suppliers, units, labels.
const userAny = requireApp(['stock', 'matiere'], 'user');
const managerAny = requireApp(['stock', 'matiere'], 'gestionnaire');
const buyerAny = requireApp(['stock', 'matiere'], 'achat');   // Achat gère aussi les fournisseurs
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

router.get('/me', user, (req, res) => res.json({ user: req.user }));

// ── Articles ─────────────────────────────────────────────
router.get('/articles', user, wrap(async (req, res) => {
  const where = [];
  const params = [];
  let cte = '';
  if (req.query.inactifs !== '1') where.push('a.actif');
  if (req.query.q) {
    params.push(`%${String(req.query.q).trim()}%`);
    where.push(`(a.nom ILIKE $${params.length} OR a.code ILIKE $${params.length} OR a.ref_fournisseur ILIKE $${params.length})`);
  }
  if (req.query.emplacement) {
    params.push(Number(req.query.emplacement));
    cte = `WITH RECURSIVE sub AS (SELECT id FROM emplacements WHERE id = $${params.length}
             UNION ALL SELECT e.id FROM emplacements e JOIN sub ON e.parent_id = sub.id)`;
    where.push('EXISTS (SELECT 1 FROM stock_actuel s WHERE s.article_id = a.id AND s.quantite > 0 AND s.emplacement_id IN (SELECT id FROM sub))');
  }
  if (req.query.a_commander === '1') where.push('(a.seuil_alerte IS NOT NULL AND COALESCE(t.total, 0) + COALESCE(cm.attendu, 0) <= a.seuil_alerte)');
  const { rows } = await pool.query(
    `${cte} ${ARTICLE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY lower(a.nom) LIMIT 2000`,
    params
  );
  res.json(rows);
}));

// The articles this person moved most recently (phone: "derniers articles").
router.get('/mes-articles', user, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `${ARTICLE_SELECT}
      JOIN (SELECT article_id, max(created_at) AS dernier FROM mouvements WHERE created_by_id = $1 GROUP BY article_id) m
        ON m.article_id = a.id
      WHERE a.actif ORDER BY m.dernier DESC LIMIT 12`,
    [req.user.id]
  );
  res.json(rows);
}));

async function movementRows(where, params, limit) {
  const { rows } = await pool.query(
    `SELECT m.*, a.code AS article_code, a.nom AS article_nom, a.unite,
            eo.chemin AS origine_chemin, ed.chemin AS dest_chemin, c.id AS corrige_par_id
       FROM mouvements m
       JOIN articles a ON a.id = m.article_id
       LEFT JOIN emplacements_chemin eo ON eo.id = m.emplacement_origine_id
       LEFT JOIN emplacements_chemin ed ON ed.id = m.emplacement_dest_id
       LEFT JOIN mouvements c ON c.corrige_id = m.id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ${limit}`,
    params
  );
  return rows;
}

router.get('/articles/:code', user, wrap(async (req, res) => {
  const { rows } = await pool.query(`${ARTICLE_SELECT} WHERE a.code = $1`, [req.params.code.toUpperCase()]);
  const article = rows[0];
  if (!article) throw new HttpError(404, 'Article introuvable');
  const stock = await stockState(pool, article.id);
  const mouvements = await movementRows(['m.article_id = $1'], [article.id], 50);
  // Place this person used last for this article: proposed first on the phone.
  const last = mouvements.find((m) => m.created_by_id === req.user.id && (m.emplacement_origine_id || m.emplacement_dest_id));
  const dernier = last ? (last.type === 'sortie' ? last.emplacement_origine_id : last.emplacement_dest_id || last.emplacement_origine_id) : null;
  res.json({ article, ...stock, mouvements, dernier_emplacement_id: dernier });
}));

router.post('/articles', manager, wrap(async (req, res) => {
  const { code } = await createArticle(req.body || {}, req.user);
  const { rows } = await pool.query(`${ARTICLE_SELECT} WHERE a.code = $1`, [code]);
  res.status(201).json(rows[0]);
}));

const PATCHABLE = {
  nom: (v) => clean(v) || (() => { throw new HttpError(400, 'Le nom est obligatoire.'); })(),
  description: clean,
  unite: (v) => clean(v) || 'pièce',
  ref_fournisseur: clean,
  fournisseur_id: (v) => (v ? Number(v) : null),
  seuil_alerte: (v) => (v === null || v === '' ? null : toQuantity(v, { allowZero: true })),
  quantite_commande: (v) => (v === null || v === '' ? null : toQuantity(v, { allowZero: true })),
  emplacement_defaut_id: (v) => (v ? Number(v) : null),
  actif: (v) => !!v,
};

// Quantities are not editable here (only through movements).
router.patch('/articles/:id', manager, wrap(async (req, res) => {
  const changes = {};
  for (const [field, fn] of Object.entries(PATCHABLE)) {
    if (field in (req.body || {})) changes[field] = fn(req.body[field]);
  }
  if (!Object.keys(changes).length) throw new HttpError(400, 'Rien à modifier.');
  if ('unite' in changes) changes.unite = await ensureUnite(changes.unite, req.user);
  await updateRecord('article', req.params.id, changes, req.user, { version: req.body.version })
    .catch((err) => { throw err.status === 404 ? new HttpError(404, 'Article introuvable') : err; });
  const { rows } = await pool.query(`${ARTICLE_SELECT} WHERE a.id = $1`, [Number(req.params.id)]);
  res.json(rows[0]);
}));

// Who changed what on a record, newest first.
router.get('/historique/:entite/:id', user, wrap(async (req, res) => {
  if (!['article', 'fournisseur', 'emplacement'].includes(req.params.entite)) throw new HttpError(404, 'Inconnu');
  res.json(await historyOf(req.params.entite, req.params.id));
}));

router.post('/articles/:id/photo', manager,
  express.raw({ type: Object.keys(PHOTO_TYPES), limit: '12mb' }),
  wrap(async (req, res) => {
    const ext = PHOTO_TYPES[String(req.headers['content-type'] || '').split(';')[0]];
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Envoyez une image JPEG, PNG ou WebP.');
    const { rows } = await pool.query('SELECT code, photo FROM articles WHERE id = $1', [Number(req.params.id)]);
    if (!rows[0]) throw new HttpError(404, 'Article introuvable');
    fs.mkdirSync(path.join(uploadDir(), 'photos'), { recursive: true });
    const file = `${rows[0].code}-${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(uploadDir(), 'photos', file), req.body);
    await updateRecord('article', req.params.id, { photo: file }, req.user);
    if (rows[0].photo) fs.rmSync(path.join(uploadDir(), 'photos', path.basename(rows[0].photo)), { force: true });
    res.json({ photo: file });
  }));

router.get('/articles/:code/photo', user, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT photo FROM articles WHERE code = $1', [req.params.code.toUpperCase()]);
  if (!rows[0]?.photo) return res.status(404).end();
  const file = path.join(uploadDir(), 'photos', path.basename(rows[0].photo));
  if (!fs.existsSync(file)) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=3600').sendFile(file);
}));

// ── Emplacements, fournisseurs ───────────────────────────
router.get('/emplacements', userAny, wrap(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT e.id, e.code, e.nom, e.parent_id, e.actif, ec.chemin
       FROM emplacements e JOIN emplacements_chemin ec ON ec.id = e.id ORDER BY ec.chemin`);
  res.json(rows);
}));

router.get('/emplacements/:code', user, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT e.id, e.code, e.nom, e.parent_id, e.actif, ec.chemin
       FROM emplacements e JOIN emplacements_chemin ec ON ec.id = e.id WHERE e.code = $1`, [req.params.code.toUpperCase()]);
  if (!rows[0]) throw new HttpError(404, 'Emplacement introuvable');
  const contenu = await pool.query(
    `SELECT a.id, a.code, a.nom, a.unite, s.quantite, a.seuil_alerte
       FROM stock_actuel s JOIN articles a ON a.id = s.article_id
      WHERE s.emplacement_id = $1 AND s.quantite > 0 AND a.actif ORDER BY lower(a.nom)`, [rows[0].id]);
  res.json({ emplacement: rows[0], contenu: contenu.rows });
}));

router.post('/emplacements', managerAny, wrap(async (req, res) => {
  const nom = clean(req.body?.nom);
  if (!nom) throw new HttpError(400, 'Le nom est obligatoire.');
  const { rows } = await pool.query(
    `INSERT INTO emplacements (code, nom, parent_id, created_by_id, created_by_nom)
     VALUES ('E' || lpad(nextval('seq_emplacement')::text, 5, '0'), $1, $2, $3, $4) RETURNING *`,
    [nom, req.body.parent_id ? Number(req.body.parent_id) : null, req.user.id, req.user.nom]
  ).catch((err) => {
    if (err.code === '23503') throw new HttpError(400, 'Emplacement parent inconnu.');
    throw err;
  });
  await logHistory(pool, { entite: 'emplacement', id: rows[0].id, action: 'creation', changes: { nom: { de: null, vers: nom } }, user: req.user });
  res.status(201).json(rows[0]);
}));

router.patch('/emplacements/:id', managerAny, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const changes = {};
  if ('nom' in req.body) {
    const nom = clean(req.body.nom);
    if (!nom) throw new HttpError(400, 'Le nom est obligatoire.');
    changes.nom = nom;
  }
  if ('actif' in req.body) changes.actif = !!req.body.actif;
  if ('parent_id' in req.body) {
    const parent = req.body.parent_id ? Number(req.body.parent_id) : null;
    if (parent) {
      // No loops: the new parent cannot be the place itself or one of its children.
      const { rows } = await pool.query(
        `WITH RECURSIVE sub AS (SELECT id FROM emplacements WHERE id = $1
           UNION ALL SELECT e.id FROM emplacements e JOIN sub ON e.parent_id = sub.id)
         SELECT 1 FROM sub WHERE id = $2`, [id, parent]);
      if (rows.length) throw new HttpError(400, 'Un emplacement ne peut pas être placé dans lui-même.');
    }
    changes.parent_id = parent;
  }
  if (!Object.keys(changes).length) throw new HttpError(400, 'Rien à modifier.');
  const row = await updateRecord('emplacement', id, changes, req.user, { version: req.body.version })
    .catch((err) => { throw err.status === 404 ? new HttpError(404, 'Emplacement introuvable') : err; });
  res.json(row);
}));

router.get('/unites', userAny, wrap(async (_req, res) => {
  const { rows } = await pool.query('SELECT id, nom FROM unites ORDER BY lower(nom)');
  res.json(rows);
}));

router.post('/unites', managerAny, wrap(async (req, res) => {
  const nom = clean(req.body?.nom);
  if (!nom) throw new HttpError(400, 'Le nom de l’unité est obligatoire.');
  const stored = await ensureUnite(nom, req.user);
  const { rows } = await pool.query('SELECT id, nom FROM unites WHERE nom = $1', [stored]);
  res.status(201).json(rows[0]);
}));

router.get('/fournisseurs', userAny, wrap(async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM fournisseurs ORDER BY lower(nom)');
  res.json(rows);
}));

router.post('/fournisseurs', buyerAny, wrap(async (req, res) => {
  const b = req.body || {};
  const nom = clean(b.nom);
  if (!nom) throw new HttpError(400, 'Le nom est obligatoire.');
  const { rows } = await pool.query(
    `INSERT INTO fournisseurs (nom, contact, email, tel, notes, lien, created_by_id, created_by_nom)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [nom, clean(b.contact), clean(b.email), clean(b.tel), clean(b.notes), normLien(b.lien), req.user.id, req.user.nom]
  );
  await logHistory(pool, { entite: 'fournisseur', id: rows[0].id, action: 'creation', changes: { nom: { de: null, vers: nom } }, user: req.user });
  res.status(201).json(rows[0]);
}));

router.patch('/fournisseurs/:id', buyerAny, wrap(async (req, res) => {
  const changes = {};
  for (const f of ['nom', 'contact', 'email', 'tel', 'notes', 'lien']) {
    if (f in req.body) {
      const v = f === 'lien' ? normLien(req.body[f]) : clean(req.body[f]);
      if (f === 'nom' && !v) throw new HttpError(400, 'Le nom est obligatoire.');
      changes[f] = v;
    }
  }
  if ('actif' in req.body) changes.actif = !!req.body.actif;
  if (!Object.keys(changes).length) throw new HttpError(400, 'Rien à modifier.');
  const row = await updateRecord('fournisseur', req.params.id, changes, req.user, { version: req.body.version })
    .catch((err) => { throw err.status === 404 ? new HttpError(404, 'Fournisseur introuvable') : err; });
  res.json(row);
}));

// ── Mouvements ───────────────────────────────────────────
router.post('/mouvements', user, wrap(async (req, res) => {
  const out = await recordMovement(req.body || {}, req.user);
  res.status(out.deja_enregistre ? 200 : 201).json(out);
}));

router.get('/mouvements', user, wrap(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.article) { params.push(String(req.query.article).toUpperCase()); where.push(`a.code = $${params.length}`); }
  if (req.query.depuis) {
    const d = new Date(String(req.query.depuis));
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Date invalide');
    params.push(d.toISOString()); where.push(`m.created_at >= $${params.length}`);
  }
  if (req.query.utilisateur) {
    params.push(`%${String(req.query.utilisateur)}%`);
    where.push(`m.created_by_nom ILIKE $${params.length}`);
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  res.json(await movementRows(where, params, limit));
}));

// ── À commander ──────────────────────────────────────────
router.get('/a-commander', user, wrap(async (_req, res) => {
  const { rows } = await pool.query(
    `${ARTICLE_SELECT} WHERE a.actif AND a.seuil_alerte IS NOT NULL AND COALESCE(t.total, 0) <= a.seuil_alerte
      ORDER BY lower(COALESCE(f.nom, '~')), lower(a.nom)`);
  // Stock bas mais une commande est en route : pas à recommander, à surveiller.
  const attente = rows.filter((a) => !a.a_commander).map((a) => ({ code: a.code, nom: a.nom, unite: a.unite, total: a.total, en_commande: a.en_commande, fournisseur: a.fournisseur_nom }));
  rows.splice(0, rows.length, ...rows.filter((a) => a.a_commander));
  const groups = new Map();
  for (const a of rows) {
    const key = a.fournisseur_id || 0;
    if (!groups.has(key)) groups.set(key, { fournisseur_id: a.fournisseur_id, fournisseur: a.fournisseur_nom || 'Sans fournisseur', articles: [] });
    groups.get(key).articles.push({
      code: a.code, nom: a.nom, unite: a.unite, total: a.total, seuil_alerte: a.seuil_alerte,
      quantite_commande: a.quantite_commande, ref_fournisseur: a.ref_fournisseur,
    });
  }
  res.json({ total: rows.length, groupes: [...groups.values()], deja_commandes: attente });
}));

// ── Étiquettes et QR ─────────────────────────────────────
const CODE_RE = /^[CEVB]\d{5,}$/;

router.get('/etiquettes/formats', userAny, (_req, res) =>
  res.json(Object.entries(FORMATS).map(([key, f]) => ({ key, nom: f.nom, par_page: f.cols * f.rows }))));

router.get('/etiquettes.pdf', managerAny, wrap(async (req, res) => {
  const codes = String(req.query.codes || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!codes.length || codes.some((c) => !CODE_RE.test(c))) throw new HttpError(400, 'Codes invalides (ex. C00042,E00007).');
  const copies = req.query.copies === undefined ? 1 : Number(req.query.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 50) throw new HttpError(400, 'Nombre d’exemplaires : de 1 à 50.');
  if (codes.length * copies > 500) throw new HttpError(400, '500 étiquettes au maximum à la fois.');
  const fmt = formatKey(req.query.format || 'a4_8');
  if (!fmt) throw new HttpError(400, 'Format d’étiquette inconnu.');
  const depart = req.query.depart === undefined ? 1 : Number(req.query.depart);
  if (!Number.isInteger(depart) || depart < 1 || depart > perPage(fmt)) throw new HttpError(400, `Case de départ : de 1 à ${perPage(fmt)}.`);
  const { rows } = await pool.query(
    `SELECT code, nom, unite FROM articles WHERE code = ANY($1)
     UNION ALL SELECT code, nom, NULL FROM emplacements WHERE code = ANY($1)
     UNION ALL SELECT code, plaque || COALESCE(' · ' || modele, ''), NULL FROM vehicules WHERE code = ANY($1)
     UNION ALL SELECT p.code, m.nom || ' · ' || p.quantite_restante::float8::text || ' ' || m.unite, NULL FROM matiere_pieces p JOIN matieres m ON m.id = p.matiere_id WHERE p.code = ANY($1)`, [codes]);
  const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
  const items = codes.map((c) => byCode[c]).filter(Boolean);
  if (!items.length) throw new HttpError(404, 'Aucun code trouvé.');
  res.type('application/pdf').set('Content-Disposition', 'inline; filename="etiquettes.pdf"');
  const pdf = labelsPdf(items, { format: fmt, copies, depart, traits: req.query.traits === '1' });
  // A drawing error must never take the server down: cut this download only.
  pdf.on('error', (err) => { console.error('PDF étiquettes :', err.message); res.destroy(); });
  pdf.pipe(res);
}));

router.get('/qr/:code.png', userAny, wrap(async (req, res) => {
  const code = req.params.code.toUpperCase();
  if (!CODE_RE.test(code)) throw new HttpError(400, 'Code invalide');
  res.type('png').set('Cache-Control', 'private, max-age=3600').send(await qrPng(code, 400));
}));

// ── Excel ────────────────────────────────────────────────
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const COLUMNS = {
  nom: ['nom', 'designation', 'article', 'produit'],
  unite: ['unite', 'unit'],
  ref_fournisseur: ['ref', 'reference', 'ref fournisseur', 'reference fournisseur'],
  fournisseur: ['fournisseur'],
  seuil_alerte: ['seuil', 'seuil alerte', 'seuil d alerte'],
  quantite_commande: ['quantite commande', 'quantite a commander', 'commande'],
  emplacement: ['emplacement', 'rangement', 'lieu'],
  quantite: ['quantite', 'stock', 'qte'],
  description: ['description', 'commentaire'],
};

router.post('/import', manager,
  express.raw({ type: () => true, limit: '10mb' }),
  wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Envoyez le fichier Excel (.xlsx).');
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(req.body);
    } catch {
      throw new HttpError(400, 'Fichier illisible : utilisez un classeur Excel .xlsx.');
    }
    const ws = wb.worksheets[0];
    if (!ws) throw new HttpError(400, 'Le classeur est vide.');
    const header = {};
    ws.getRow(1).eachCell((cell, col) => {
      const h = norm(cell.text);
      for (const [field, names] of Object.entries(COLUMNS)) if (!(field in header) && names.includes(h)) header[field] = col;
    });
    if (!('nom' in header)) throw new HttpError(400, 'Colonne « nom » (ou « désignation ») introuvable en première ligne.');

    const report = { crees: 0, ignores: 0, erreurs: [] };
    for (let r = 2; r <= ws.rowCount; r++) {
      const cell = (f) => (f in header ? ws.getRow(r).getCell(header[f]).text.trim() : '');
      const nom = cell('nom');
      if (!nom) continue;
      try {
        const { rows } = await pool.query('SELECT 1 FROM articles WHERE lower(nom) = lower($1) AND actif', [nom]);
        if (rows.length) { report.ignores++; continue; }
        const emplacement = cell('emplacement') ? await ensureEmplacementPath(cell('emplacement'), req.user) : null;
        await createArticle({
          nom, unite: cell('unite'), description: cell('description'), ref_fournisseur: cell('ref_fournisseur'),
          fournisseur_id: await ensureFournisseur(cell('fournisseur'), req.user),
          seuil_alerte: cell('seuil_alerte'), quantite_commande: cell('quantite_commande'),
          emplacement_defaut_id: emplacement, quantite_initiale: cell('quantite'),
        }, req.user, 'import');
        report.crees++;
      } catch (err) {
        report.erreurs.push({ ligne: r, message: err.status ? err.message : 'Erreur interne' });
      }
    }
    res.json(report);
  }));

router.get('/export.xlsx', user, wrap(async (_req, res) => {
  const wb = new ExcelJS.Workbook();
  const { rows: arts } = await pool.query(`${ARTICLE_SELECT} ORDER BY lower(a.nom)`);
  const s1 = wb.addWorksheet('Articles');
  s1.columns = [
    { header: 'Code', key: 'code', width: 10 }, { header: 'Nom', key: 'nom', width: 36 },
    { header: 'Unité', key: 'unite', width: 10 }, { header: 'Stock total', key: 'total', width: 12 },
    { header: 'Seuil d’alerte', key: 'seuil_alerte', width: 14 }, { header: 'À commander', key: 'a_commander', width: 13 },
    { header: 'Fournisseur', key: 'fournisseur_nom', width: 22 }, { header: 'Réf. fournisseur', key: 'ref_fournisseur', width: 18 },
    { header: 'Actif', key: 'actif', width: 8 },
  ];
  s1.addRows(arts.map((a) => ({ ...a, a_commander: a.a_commander ? 'oui' : '', actif: a.actif ? 'oui' : 'non' })));
  const { rows: lignes } = await pool.query(
    `SELECT a.code, a.nom, a.unite, ec.chemin, s.quantite FROM stock_actuel s
       JOIN articles a ON a.id = s.article_id JOIN emplacements_chemin ec ON ec.id = s.emplacement_id
      WHERE s.quantite > 0 ORDER BY lower(a.nom), ec.chemin`);
  const s2 = wb.addWorksheet('Par emplacement');
  s2.columns = [{ header: 'Code', key: 'code', width: 10 }, { header: 'Nom', key: 'nom', width: 36 },
    { header: 'Emplacement', key: 'chemin', width: 44 }, { header: 'Quantité', key: 'quantite', width: 12 }, { header: 'Unité', key: 'unite', width: 10 }];
  s2.addRows(lignes);
  const mv = await movementRows([], [], 20000);
  const s3 = wb.addWorksheet('Mouvements');
  s3.columns = [{ header: 'Date', key: 'date', width: 18 }, { header: 'Type', key: 'type', width: 12 }, { header: 'Code', key: 'article_code', width: 10 },
    { header: 'Article', key: 'article_nom', width: 30 }, { header: 'Quantité', key: 'quantite', width: 10 }, { header: 'Écart', key: 'ecart', width: 8 },
    { header: 'De', key: 'origine_chemin', width: 32 }, { header: 'Vers', key: 'dest_chemin', width: 32 },
    { header: 'Par', key: 'created_by_nom', width: 20 }, { header: 'Source', key: 'source', width: 11 }, { header: 'Commentaire', key: 'commentaire', width: 40 }];
  s3.addRows(mv.map((m) => ({ ...m, date: m.created_at })));
  s3.getColumn('date').numFmt = 'dd/mm/yyyy hh:mm';
  for (const ws of wb.worksheets) ws.getRow(1).font = { bold: true };
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', 'attachment; filename="stock.xlsx"');
  await wb.xlsx.write(res);
  res.end();
}));

export default router;
