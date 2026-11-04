import { pool } from '../db/pool.js';
import { HttpError, toQuantity } from '../utils.js';
import { recordMovement } from './stock.js';
import { logHistory } from './modifs.js';

const clean = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const optNumber = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(typeof v === 'string' ? v.replace(',', '.') : v);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${label} invalide`);
  return n;
};

export const ARTICLE_SELECT = `
  SELECT a.*, f.nom AS fournisseur_nom, ec.chemin AS emplacement_defaut_chemin,
         COALESCE(t.total, 0) AS total,
         COALESCE(cm.attendu, 0) AS en_commande,
         (a.seuil_alerte IS NOT NULL AND COALESCE(t.total, 0) <= a.seuil_alerte) AS stock_bas,
         (a.seuil_alerte IS NOT NULL AND COALESCE(t.total, 0) + COALESCE(cm.attendu, 0) <= a.seuil_alerte) AS a_commander
    FROM articles a
    LEFT JOIN fournisseurs f ON f.id = a.fournisseur_id
    LEFT JOIN emplacements_chemin ec ON ec.id = a.emplacement_defaut_id
    LEFT JOIN (SELECT article_id, SUM(quantite) AS total FROM stock_actuel GROUP BY article_id) t ON t.article_id = a.id
    LEFT JOIN (SELECT l.article_id, SUM(GREATEST(l.quantite_commandee - l.quantite_recue, 0)) AS attendu
                 FROM commande_lignes l JOIN commandes c ON c.id = l.commande_id
                WHERE c.statut IN ('envoyee', 'partielle') GROUP BY l.article_id) cm ON cm.article_id = a.id`;

// Finds the unit (any case) or adds it to the shared list; returns the name as stored.
export async function ensureUnite(nom, user) {
  const name = clean(nom) || 'pièce';
  if (name.length > 30) throw new HttpError(400, 'Unité trop longue (30 caractères maximum).');
  const found = await pool.query('SELECT nom FROM unites WHERE lower(nom) = lower($1)', [name]);
  if (found.rows[0]) return found.rows[0].nom;
  const { rows } = await pool.query(
    `INSERT INTO unites (nom, created_by_nom) VALUES ($1, $2)
     ON CONFLICT (lower(nom)) DO UPDATE SET nom = unites.nom RETURNING nom`, [name, user?.nom || null]);
  return rows[0].nom;
}

export async function createArticle(data, user, source = 'hub') {
  const nom = clean(data.nom);
  if (!nom) throw new HttpError(400, 'Le nom est obligatoire.');
  const initial = data.quantite_initiale === undefined || data.quantite_initiale === '' || data.quantite_initiale === null
    ? 0 : toQuantity(data.quantite_initiale, { allowZero: true });
  const unite = await ensureUnite(data.unite, user);
  const emplacement = data.emplacement_defaut_id ? Number(data.emplacement_defaut_id) : null;
  if (initial > 0 && !emplacement) throw new HttpError(400, 'Choisissez l’emplacement pour le stock de départ.');

  const { rows } = await pool.query(
    `INSERT INTO articles (code, type, nom, description, unite, ref_fournisseur, fournisseur_id, seuil_alerte,
                           quantite_commande, emplacement_defaut_id, created_by_id, created_by_nom)
     VALUES ('C' || lpad(nextval('seq_article')::text, 5, '0'), 'consommable', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, code`,
    [nom, clean(data.description), unite, clean(data.ref_fournisseur),
      data.fournisseur_id ? Number(data.fournisseur_id) : null,
      optNumber(data.seuil_alerte, 'Seuil d’alerte'), optNumber(data.quantite_commande, 'Quantité à commander'),
      emplacement, user.id, user.nom]
  ).catch((err) => {
    if (err.code === '23503') throw new HttpError(400, 'Fournisseur ou emplacement inconnu.');
    throw err;
  });

  await logHistory(pool, { entite: 'article', id: rows[0].id, action: 'creation', changes: { nom: { de: null, vers: nom } }, user });
  if (initial > 0) {
    await recordMovement(
      { article: rows[0].code, type: 'entree', quantite: initial, dest: emplacement, commentaire: 'Stock initial', source },
      user
    );
  }
  return rows[0];
}

// "Atelier > Armoire bleue R&D > Étagère 2": finds each level, creates what is missing.
export async function ensureEmplacementPath(path, user) {
  const parts = String(path).split('>').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  let parent = null;
  for (const nom of parts) {
    const { rows } = await pool.query(
      `SELECT id FROM emplacements WHERE lower(nom) = lower($1) AND parent_id IS NOT DISTINCT FROM $2 AND actif LIMIT 1`,
      [nom, parent]
    );
    if (rows[0]) parent = rows[0].id;
    else {
      const created = await pool.query(
        `INSERT INTO emplacements (code, nom, parent_id, created_by_id, created_by_nom)
         VALUES ('E' || lpad(nextval('seq_emplacement')::text, 5, '0'), $1, $2, $3, $4) RETURNING id`,
        [nom, parent, user.id, user.nom]
      );
      parent = created.rows[0].id;
    }
  }
  return parent;
}

export async function ensureFournisseur(nom, user) {
  const name = clean(nom);
  if (!name) return null;
  const { rows } = await pool.query('SELECT id FROM fournisseurs WHERE lower(nom) = lower($1) AND actif LIMIT 1', [name]);
  if (rows[0]) return rows[0].id;
  const created = await pool.query(
    'INSERT INTO fournisseurs (nom, created_by_id, created_by_nom) VALUES ($1, $2, $3) RETURNING id',
    [name, user.id, user.nom]
  );
  return created.rows[0].id;
}
