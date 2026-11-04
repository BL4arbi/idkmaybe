// Edits of records (articles, suppliers, places) with two guarantees:
//  - nobody silently overwrites someone else: the client sends the `version` it read;
//    if the record changed since, the edit is refused (409) and says who changed it;
//  - every change is kept in `historique` (who, when, which field, before -> after).
import { pool } from '../db/pool.js';
import { HttpError } from '../utils.js';

const TABLES = { article: 'articles', fournisseur: 'fournisseurs', emplacement: 'emplacements', commande: 'commandes', vehicule: 'vehicules', matiere: 'matieres', piece: 'matiere_pieces', demande: 'matiere_demandes' };
const norm = (v) => (v === undefined || v === null || v === '' ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));

// Readable value for the history (ids become names).
async function shown(client, field, value) {
  if (value === null || value === undefined || value === '') return null;
  if (field === 'fournisseur_id') {
    const { rows } = await client.query('SELECT nom FROM fournisseurs WHERE id = $1', [value]);
    return rows[0]?.nom ?? `#${value}`;
  }
  if (field === 'emplacement_defaut_id' || field === 'parent_id' || field === 'emplacement_id') {
    const { rows } = await client.query('SELECT chemin FROM emplacements_chemin WHERE id = $1', [value]);
    return rows[0]?.chemin ?? `#${value}`;
  }
  return String(value);
}

export async function logHistory(client, { entite, id, action, changes, user }) {
  await client.query(
    `INSERT INTO historique (entite, entite_id, action, changements, user_id, user_nom)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [entite, id, action, JSON.stringify(changes || {}), user.id, user.nom]
  );
}

// changes: { champ: nouvelleValeur }. version: the one the client read (optional).
// Returns the updated row (same row, unchanged, when nothing actually differs).
export async function updateRecord(entite, id, changes, user, { version } = {}) {
  const table = TABLES[entite];
  if (!table) throw new Error(`entité inconnue : ${entite}`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [Number(id)]);
    const before = rows[0];
    if (!before) throw new HttpError(404, 'Introuvable');
    if (version !== undefined && version !== null && version !== '' && Number(version) !== before.version) {
      const quand = before.updated_at ? new Date(before.updated_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) : '';
      throw new HttpError(409, `Cette fiche a été modifiée par ${before.updated_by_nom || 'quelqu’un d’autre'}${quand ? ` le ${quand}` : ''} pendant que vous la modifiiez. Fermez-la et rouvrez-la pour voir la dernière version, puis refaites votre changement.`);
    }
    const diff = {};
    for (const [field, value] of Object.entries(changes)) {
      if (norm(before[field]) !== norm(value)) {
        diff[field] = { de: await shown(client, field, before[field]), vers: await shown(client, field, value) };
      }
    }
    if (!Object.keys(diff).length) { await client.query('ROLLBACK'); return before; }

    const cols = Object.keys(diff);
    const sets = cols.map((c, i) => `${c} = $${i + 1}`);
    const params = cols.map((c) => changes[c]);
    params.push(user.id, user.nom, before.id);
    const { rows: after } = await client.query(
      `UPDATE ${table} SET ${sets.join(', ')}, version = version + 1, updated_at = now(),
              updated_by_id = $${cols.length + 1}, updated_by_nom = $${cols.length + 2}
        WHERE id = $${cols.length + 3} RETURNING *`,
      params
    );
    await logHistory(client, { entite, id: before.id, action: 'modification', changes: diff, user });
    await client.query('COMMIT');
    return after[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23503') throw new HttpError(400, 'Fournisseur ou emplacement inconnu.');
    throw err;
  } finally {
    client.release();
  }
}

export async function historyOf(entite, id, limit = 50) {
  const { rows } = await pool.query(
    `SELECT id, action, changements, user_nom, created_at FROM historique
      WHERE entite = $1 AND entite_id = $2 ORDER BY created_at DESC, id DESC LIMIT ${Number(limit)}`,
    [entite, Number(id)]
  );
  return rows;
}
