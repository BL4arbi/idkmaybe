// The stock = a journal of movements. Nothing ever edits a quantity directly:
// every entry/exit/transfer/inventory/correction is a row of `mouvements`, and
// `stock_actuel` is updated in the SAME transaction. Everything about one
// article is serialised by an advisory lock, so 15 people taking the same
// article at the same moment cannot overwrite each other.

import { pool } from '../db/pool.js';
import { HttpError, toQuantity } from '../utils.js';

const TYPES = ['entree', 'sortie', 'transfert', 'inventaire', 'correction'];
const SOURCES = ['telephone', 'hub', 'import'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function chemin(client, id) {
  const { rows } = await client.query('SELECT chemin FROM emplacements_chemin WHERE id = $1', [id]);
  return rows[0]?.chemin || `#${id}`;
}

async function getEmplacement(client, id, label) {
  if (id === undefined || id === null || id === '') throw new HttpError(400, `${label} manquant`);
  const { rows } = await client.query('SELECT id, actif FROM emplacements WHERE id = $1', [Number(id)]);
  if (!rows[0]) throw new HttpError(400, `${label} inconnu`);
  if (!rows[0].actif) throw new HttpError(400, `${label} désactivé`);
  return rows[0].id;
}

async function quantityAt(client, articleId, empId) {
  const { rows } = await client.query(
    'SELECT quantite FROM stock_actuel WHERE article_id = $1 AND emplacement_id = $2',
    [articleId, empId]
  );
  return rows[0]?.quantite ?? 0;
}

// delta > 0: add. delta < 0: take, refused if it would go below zero.
async function adjust(client, article, empId, delta) {
  if (delta >= 0) {
    await client.query(
      `INSERT INTO stock_actuel (article_id, emplacement_id, quantite) VALUES ($1, $2, $3)
       ON CONFLICT (article_id, emplacement_id) DO UPDATE SET quantite = stock_actuel.quantite + EXCLUDED.quantite`,
      [article.id, empId, delta]
    );
    return;
  }
  const { rowCount } = await client.query(
    `UPDATE stock_actuel SET quantite = quantite + $3
      WHERE article_id = $1 AND emplacement_id = $2 AND quantite + $3 >= 0`,
    [article.id, empId, delta]
  );
  if (!rowCount) {
    const left = await quantityAt(client, article.id, empId);
    const where = await chemin(client, empId);
    throw new HttpError(409, `Stock insuffisant : il en reste ${left} ${article.unite} ici (${where}).`);
  }
}

export async function stockState(db, articleId) {
  const { rows } = await db.query(
    `SELECT s.emplacement_id, ec.chemin, s.quantite
       FROM stock_actuel s JOIN emplacements_chemin ec ON ec.id = s.emplacement_id
      WHERE s.article_id = $1 AND s.quantite > 0 ORDER BY ec.chemin`,
    [articleId]
  );
  const total = rows.reduce((t, r) => t + r.quantite, 0);
  return { par_emplacement: rows, total: Math.round(total * 1000) / 1000 };
}

// Counts a received quantity on an order line (delta < 0 undoes it) and recomputes the order status.
// Runs inside the movement's transaction; the order row is locked so two people receiving at once stay exact.
async function applyReception(client, ligneId, articleId, delta, { strict }) {
  const { rows } = await client.query(
    `SELECT l.id, l.article_id, l.quantite_recue, c.id AS commande_id, c.code, c.statut
       FROM commande_lignes l JOIN commandes c ON c.id = l.commande_id WHERE l.id = $1 FOR UPDATE OF c, l`, [Number(ligneId)]);
  const l = rows[0];
  if (!l) throw new HttpError(404, 'Ligne de commande introuvable');
  if (l.article_id !== articleId) throw new HttpError(400, 'Cette ligne de commande concerne un autre article.');
  if (strict && !['envoyee', 'partielle'].includes(l.statut)) {
    throw new HttpError(409, `La commande ${l.code} n’est pas en attente de réception (${l.statut}).`);
  }
  await client.query('UPDATE commande_lignes SET quantite_recue = GREATEST(0, quantite_recue + $1) WHERE id = $2', [delta, l.id]);
  if (l.statut === 'annulee' || l.statut === 'brouillon') return;
  const { rows: sum } = await client.query(
    `SELECT bool_and(quantite_recue >= quantite_commandee) AS tout, bool_or(quantite_recue > 0) AS un
       FROM commande_lignes WHERE commande_id = $1`, [l.commande_id]);
  const statut = sum[0].tout ? 'recue' : sum[0].un ? 'partielle' : 'envoyee';
  await client.query(
    `UPDATE commandes SET statut = $1, date_cloture = CASE WHEN $1 = 'recue' THEN COALESCE(date_cloture, now()) ELSE NULL END,
            version = version + 1 WHERE id = $2`, [statut, l.commande_id]);
}

// input: { article (code), type, quantite, origine, dest, commentaire, source, client_id, corrige_id }
// user: { id, nom, role }
export async function recordMovement(input, user) {
  const type = input.type;
  if (!TYPES.includes(type)) throw new HttpError(400, 'Type de mouvement invalide');
  if ((type === 'inventaire' || type === 'correction') && user.role !== 'gestionnaire') {
    throw new HttpError(403, 'Inventaire et correction : réservés au gestionnaire.');
  }
  const source = SOURCES.includes(input.source) ? input.source : 'hub';
  const commentaire = input.commentaire ? String(input.commentaire).trim().slice(0, 500) || null : null;
  const clientId = input.client_id ? String(input.client_id) : null;
  if (clientId && !UUID.test(clientId)) throw new HttpError(400, 'client_id invalide');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Which article? (a correction names a movement, the others an article code)
    let target = null;
    let articleId;
    if (type === 'correction') {
      const { rows } = await client.query('SELECT * FROM mouvements WHERE id = $1', [Number(input.corrige_id)]);
      target = rows[0];
      if (!target) throw new HttpError(404, 'Mouvement à corriger introuvable');
      articleId = target.article_id;
    } else {
      const { rows } = await client.query('SELECT id FROM articles WHERE code = $1', [String(input.article || '').toUpperCase()]);
      if (!rows[0]) throw new HttpError(404, 'Article introuvable');
      articleId = rows[0].id;
    }

    await client.query('SELECT pg_advisory_xact_lock(1, $1)', [articleId]);

    // Same request sent twice (double tap, Wi-Fi hiccup): one movement only.
    if (clientId) {
      const { rows } = await client.query('SELECT * FROM mouvements WHERE client_id = $1', [clientId]);
      if (rows[0]) {
        await client.query('ROLLBACK');
        // Same connection: asking the pool for a second one while holding this one can exhaust it.
        return { mouvement: rows[0], deja_enregistre: true, ...(await stockState(client, articleId)) };
      }
    }

    const { rows: arts } = await client.query('SELECT * FROM articles WHERE id = $1', [articleId]);
    const article = arts[0];
    if (!article.actif && type !== 'correction' && type !== 'inventaire') {
      throw new HttpError(400, 'Cet article est désactivé.');
    }

    let row; // columns of the journal row
    if (type === 'entree') {
      const quantite = toQuantity(input.quantite);
      const dest = await getEmplacement(client, input.dest ?? article.emplacement_defaut_id, 'Emplacement');
      await adjust(client, article, dest, quantite);
      if (input.commande_ligne_id) await applyReception(client, input.commande_ligne_id, articleId, quantite, { strict: true });
      row = { quantite, origine: null, dest, ecart: null };
    } else if (type === 'sortie') {
      const quantite = toQuantity(input.quantite);
      let origine = input.origine;
      if (origine === undefined || origine === null || origine === '') {
        // Not given: the only place that holds some, else the default place.
        const { rows } = await client.query(
          'SELECT emplacement_id FROM stock_actuel WHERE article_id = $1 AND quantite > 0', [articleId]);
        origine = rows.length === 1 ? rows[0].emplacement_id : article.emplacement_defaut_id;
        if (origine === null || origine === undefined) throw new HttpError(400, 'Précisez l’emplacement de prélèvement.');
      }
      origine = await getEmplacement(client, origine, 'Emplacement');
      await adjust(client, article, origine, -quantite);
      row = { quantite, origine, dest: null, ecart: null };
    } else if (type === 'transfert') {
      const quantite = toQuantity(input.quantite);
      const origine = await getEmplacement(client, input.origine, 'Emplacement d’origine');
      const dest = await getEmplacement(client, input.dest, 'Emplacement de destination');
      if (origine === dest) throw new HttpError(400, 'Origine et destination identiques.');
      await adjust(client, article, origine, -quantite);
      await adjust(client, article, dest, quantite);
      row = { quantite, origine, dest, ecart: null };
    } else if (type === 'inventaire') {
      const quantite = toQuantity(input.quantite, { allowZero: true });
      const dest = await getEmplacement(client, input.dest ?? input.origine ?? article.emplacement_defaut_id, 'Emplacement');
      const attendu = await quantityAt(client, articleId, dest);
      const ecart = Math.round((quantite - attendu) * 1000) / 1000;
      await client.query(
        `INSERT INTO stock_actuel (article_id, emplacement_id, quantite) VALUES ($1, $2, $3)
         ON CONFLICT (article_id, emplacement_id) DO UPDATE SET quantite = EXCLUDED.quantite`,
        [articleId, dest, quantite]
      );
      row = { quantite, origine: null, dest, ecart };
    } else {
      // correction: the inverse of the targeted movement
      if (target.type === 'correction') throw new HttpError(400, 'Une correction ne se corrige pas : saisissez un nouveau mouvement.');
      const { rows } = await client.query('SELECT 1 FROM mouvements WHERE corrige_id = $1', [target.id]);
      if (rows.length) throw new HttpError(409, 'Ce mouvement a déjà été corrigé.');
      const q = target.quantite;
      if (target.type === 'entree') {
        await adjust(client, article, target.emplacement_dest_id, -q);
        if (target.commande_ligne_id) await applyReception(client, target.commande_ligne_id, articleId, -q, { strict: false });
        row = { quantite: q, origine: target.emplacement_dest_id, dest: null, ecart: null };
      } else if (target.type === 'sortie') {
        await adjust(client, article, target.emplacement_origine_id, q);
        row = { quantite: q, origine: null, dest: target.emplacement_origine_id, ecart: null };
      } else if (target.type === 'transfert') {
        await adjust(client, article, target.emplacement_dest_id, -q);
        await adjust(client, article, target.emplacement_origine_id, q);
        row = { quantite: q, origine: target.emplacement_dest_id, dest: target.emplacement_origine_id, ecart: null };
      } else {
        const undo = -target.ecart;
        await adjust(client, article, target.emplacement_dest_id, undo);
        row = { quantite: Math.abs(undo), origine: null, dest: target.emplacement_dest_id, ecart: undo };
      }
    }

    const { rows: inserted } = await client.query(
      `INSERT INTO mouvements (article_id, type, quantite, emplacement_origine_id, emplacement_dest_id, ecart,
                               commentaire, source, corrige_id, client_id, created_by_id, created_by_nom, commande_ligne_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [articleId, type, row.quantite, row.origine, row.dest, row.ecart, commentaire, source,
        target ? target.id : null, clientId, user.id, user.nom,
        type === 'entree' && input.commande_ligne_id ? Number(input.commande_ligne_id) : null]
    );
    await client.query('COMMIT');
    return { mouvement: inserted[0], deja_enregistre: false, ...(await stockState(client, articleId)) };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505' && String(err.constraint).includes('client_id')) {
      // Lost the race with an identical request: it is recorded, report it.
      const { rows } = await client.query('SELECT * FROM mouvements WHERE client_id = $1', [input.client_id]);
      if (rows[0]) return { mouvement: rows[0], deja_enregistre: true, ...(await stockState(client, rows[0].article_id)) };
    }
    throw err;
  } finally {
    client.release();
  }
}

// Quantities as the journal says they should be, compared with stock_actuel.
// Returns the list of differences (empty = consistent).
export async function checkConsistency(db = pool) {
  const { rows } = await db.query(`
    WITH deltas AS (
      SELECT article_id, emplacement_origine_id AS emp, -quantite AS d FROM mouvements
       WHERE emplacement_origine_id IS NOT NULL AND type IN ('sortie', 'transfert', 'correction')
      UNION ALL
      SELECT article_id, emplacement_dest_id, quantite FROM mouvements
       WHERE emplacement_dest_id IS NOT NULL
         AND (type IN ('entree', 'transfert') OR (type = 'correction' AND ecart IS NULL))
      UNION ALL
      SELECT article_id, emplacement_dest_id, ecart FROM mouvements WHERE ecart IS NOT NULL
    ), journal AS (
      SELECT article_id, emp, SUM(d) AS quantite FROM deltas GROUP BY article_id, emp
    )
    SELECT COALESCE(j.article_id, s.article_id) AS article_id,
           COALESCE(j.emp, s.emplacement_id) AS emplacement_id,
           COALESCE(j.quantite, 0) AS journal, COALESCE(s.quantite, 0) AS stock_actuel
      FROM journal j FULL JOIN stock_actuel s ON s.article_id = j.article_id AND s.emplacement_id = j.emp
     WHERE COALESCE(j.quantite, 0) <> COALESCE(s.quantite, 0)
     ORDER BY 1, 2`);
  return rows;
}
