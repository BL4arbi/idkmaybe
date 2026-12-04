// Stock EPI (équipements de protection individuelle) : les données restent dans QHSE (table `epi`,
// base MariaDB de QHSE). Cette route donne au téléphone ce que QHSE fait au bureau : voir le stock,
// entrée, sortie, comptage d'inventaire. Réservé aux gestionnaires QHSE (rôle « admin » de QHSE dans le Hub).
// Chaque mouvement est tracé dans la table `historique` de QHSE, au même format que QHSE : il apparaît
// dans l'historique de l'EPI côté bureau.
import { Router } from 'express';
import { requireApp } from '../auth.js';
import { qhseDb } from '../services/personnel.js';
import { HttpError, wrap } from '../utils.js';

const router = Router();
router.use(requireApp('qhse', 'admin'));

const genId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);   // même format que QHSE (UTC)

function db() {
  const p = qhseDb();
  if (!p) throw new HttpError(503, 'La base QHSE n’est pas configurée sur le serveur (QHSE_DB_*).');
  return p;
}

const COLS = 'id, nom, ref, categorie, taille, observation, quantite, unite, localisation, seuil, notes, updated_at';
const shape = (r) => ({ ...r, quantite: Number(r.quantite), seuil: Number(r.seuil) });

router.get('/articles', wrap(async (_req, res) => {
  const [rows] = await db().query(`SELECT ${COLS} FROM epi ORDER BY categorie, nom, taille`);
  res.json(rows.map(shape));
}));

router.get('/articles/:id', wrap(async (req, res) => {
  const [rows] = await db().query(`SELECT ${COLS} FROM epi WHERE id = ?`, [req.params.id]);
  if (!rows[0]) throw new HttpError(404, 'EPI introuvable.');
  const [hist] = await db().query(
    `SELECT action, avant, apres, date FROM historique WHERE table_nom = 'epi' AND record_id = ? ORDER BY date DESC, id DESC LIMIT 15`, [req.params.id]);
  const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
  res.json({ article: shape(rows[0]), historique: hist.map((h) => ({ action: h.action, date: h.date, avant: parse(h.avant), apres: parse(h.apres) })) });
}));

export function parseMouvement(b = {}) {
  const type = String(b.type || '');
  if (!['entree', 'sortie', 'inventaire'].includes(type)) throw new HttpError(400, 'Mouvement inconnu.');
  const raw = String(b.quantite ?? '').trim().replace(',', '.');
  const quantite = Number(raw);
  const min = type === 'inventaire' ? 0 : 1;
  if (!raw || !Number.isInteger(quantite) || quantite < min || quantite > 100000) {
    throw new HttpError(400, type === 'inventaire' ? 'Entrez la quantité comptée (nombre entier, 0 ou plus).' : 'Entrez une quantité entière (1 ou plus).');
  }
  return { type, quantite, note: String(b.note || '').trim().slice(0, 200) };
}

router.post('/articles/:id/mouvement', wrap(async (req, res) => {
  const m = parseMouvement(req.body);
  const conn = await db().getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT id, nom, quantite, unite FROM epi WHERE id = ? FOR UPDATE', [req.params.id]);
    const row = rows[0];
    if (!row) throw new HttpError(404, 'EPI introuvable.');
    const avantQ = Number(row.quantite);
    let apresQ;
    if (m.type === 'entree') apresQ = avantQ + m.quantite;
    else if (m.type === 'sortie') {
      if (m.quantite > avantQ) throw new HttpError(409, `Il n’y en a que ${avantQ} en stock : impossible d’en sortir ${m.quantite}.`);
      apresQ = avantQ - m.quantite;
    } else apresQ = m.quantite;
    await conn.query('UPDATE epi SET quantite = ?, updated_at = ? WHERE id = ?', [apresQ, now(), row.id]);
    const avant = { quantite: avantQ, unite: row.unite };
    const apres = { quantite: apresQ, unite: row.unite, quantite_mouvement: apresQ - avantQ, par: req.user.nom, source: 'téléphone', ...(m.note ? { note: m.note } : {}) };
    await conn.query(
      `INSERT INTO historique (id, table_nom, record_id, record_nom, action, avant, apres, date) VALUES (?, 'epi', ?, ?, ?, ?, ?, ?)`,
      [genId(), row.id, row.nom, m.type === 'inventaire' ? 'INVENTAIRE' : 'MODIFICATION', JSON.stringify(avant), JSON.stringify(apres), now()]);
    await conn.commit();
    res.json({ id: row.id, nom: row.nom, quantite: apresQ, avant: avantQ, unite: row.unite });
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}));

export default router;
