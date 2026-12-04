// « Mes habilitations » : la personne connectée retrouve ses justificatifs et ses formations, déposés dans QHSE.
// Lecture seule de la base QHSE (tables personnel, personnel_document, formation). La fiche est retrouvée par nom et prénom ;
// sans correspondance unique, rien n'est montré (jamais les documents d'une autre personne).
import { qhseDb } from './personnel.js';
import { HttpError } from '../utils.js';

const jetons = (s) => new Set(String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\(.*?\)/g, ' ').replace(/\s-.*$/, '').split(/[^A-Z]+/).filter((x) => x.length > 1));
const memes = (a, b) => a.size > 0 && a.size === b.size && [...a].every((x) => b.has(x));

let injectee = null;   // base factice pour les tests
export const utiliserBase = (db) => { injectee = db; };

function base() {
  const db = injectee || qhseDb();
  if (!db) throw new HttpError(503, 'La base QHSE n’est pas configurée sur ce serveur.');
  return db;
}

export async function personneDe(nomHub) {
  const moi = jetons(nomHub);
  const [rows] = await base().query('SELECT id, nom, prenom, poste, localisation FROM personnel WHERE archived_at IS NULL');
  const ok = rows.filter((r) => memes(moi, jetons(`${r.prenom} ${r.nom}`)));
  return ok.length === 1 ? ok[0] : null;
}

// ── Planning : formations à jour de chaque personne (filtre « formation » du planning) ──
// À jour = formation terminée dont la validité n'est pas dépassée (une formation terminée sans date de validité n'expire pas).
// Rapprochement planning -> fiche QHSE strictement par nom et prénom ; sans correspondance unique, aucune formation n'est inventée.
export const estAJour = (f, auj) => f.statut === 'termine' && (!f.validite || String(f.validite).slice(0, 10) >= auj);

let cacheF = { until: 0, data: null };
export async function formationsAJour(auj = new Date().toISOString().slice(0, 10)) {
  if (cacheF.data && cacheF.until > Date.now() && cacheF.auj === auj) return cacheF.data;
  const db = base();
  const [pers] = await db.query('SELECT id, nom, prenom FROM personnel WHERE archived_at IS NULL');
  const [partis] = await db.query('SELECT nom, prenom FROM personnel WHERE archived_at IS NOT NULL');
  const [liens] = await db.query(
    `SELECT fp.personnel_id, f.nom, f.statut, f.validite FROM formation f JOIN formation_personnel fp ON fp.formation_id = f.id WHERE f.statut <> 'annule'`);
  const parId = new Map(pers.map((p) => [p.id, { jetons: jetons(`${p.prenom} ${p.nom}`), formations: new Map() }]));
  for (const l of liens) {
    const p = parId.get(l.personnel_id);
    if (!p || !estAJour(l, auj)) continue;
    const v = String(l.validite || '').slice(0, 10);
    const prec = p.formations.get(l.nom);
    if (prec === undefined || (prec !== '' && (v === '' || v > prec))) p.formations.set(l.nom, v);   // on garde l'échéance la plus lointaine
  }
  cacheF = { until: Date.now() + 5 * 60_000, auj, data: { actifs: [...parId.values()], archives: partis.map((p) => jetons(`${p.prenom} ${p.nom}`)) } };
  return cacheF.data;
}

// Formations à jour d'une ligne du planning, ou null si la personne n'est pas retrouvée de façon certaine dans QHSE.
export function formationsDeLigne(data, nomPlanning) {
  const moi = jetons(nomPlanning);
  const ok = data.actifs.filter((p) => memes(moi, p.jetons));
  return ok.length === 1 ? [...ok[0].formations.keys()].sort((a, b) => a.localeCompare(b, 'fr')) : null;
}

// Personne partie : sa fiche QHSE est archivée et aucune fiche active ne porte son nom. Le fichier du planning peut garder sa ligne
// (cases « BUREAU » reportées) : elle ne doit plus apparaître.
export function estPartie(data, nomPlanning) {
  const moi = jetons(nomPlanning);
  return !data.actifs.some((p) => memes(moi, p.jetons)) && data.archives.some((a) => memes(moi, a));
}

// Tant que QHSE n'a pas créé la table (ou la colonne formation_id), on répond sans document plutôt que d'échouer.
async function documentsDe(db, personnelId) {
  for (const cols of ['id, formation_id, titre, nom_fichier, type_mime, taille, created_at', 'id, titre, nom_fichier, type_mime, taille, created_at']) {
    try {
      const [docs] = await db.query(`SELECT ${cols} FROM personnel_document WHERE personnel_id = ? ORDER BY created_at DESC`, [personnelId]);
      return docs.map((d) => ({ formation_id: null, ...d }));
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') return [];
      if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
    }
  }
  return [];
}

export async function mesHabilitations(nomHub) {
  const p = await personneDe(nomHub);
  if (!p) return { person: null, docs: [], formations: [] };
  const db = base();
  const docs = await documentsDe(db, p.id);
  const [formations] = await db.query(
    `SELECT f.id, f.nom, f.sous_type, f.statut, f.date, f.date_fin, f.validite FROM formation f
       JOIN formation_personnel fp ON fp.formation_id = f.id
      WHERE fp.personnel_id = ? AND f.statut <> 'annule' ORDER BY (f.validite = ''), f.validite`, [p.id]);
  return { person: { nom: `${p.prenom} ${p.nom}`.trim(), poste: p.poste, lieu: p.localisation }, docs, formations };
}

// Un document, seulement s'il appartient à la personne connectée.
export async function monDocument(nomHub, id) {
  const p = await personneDe(nomHub);
  if (!p) throw new HttpError(404, 'Document introuvable.');
  const [rows] = await base().query('SELECT titre, nom_fichier, type_mime, contenu FROM personnel_document WHERE id = ? AND personnel_id = ?', [String(id), p.id]);
  if (!rows[0]) throw new HttpError(404, 'Document introuvable.');
  return rows[0];
}
