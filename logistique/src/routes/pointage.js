// Pointage hebdomadaire : chacun saisit sa semaine, la signe, la gestion la marque « saisi ».
// Rôles de l'app « pointage » du Hub : user (sa propre feuille) et gestionnaire (voit tout le monde, saisit).
// Véhicule, équipe et affaire se préremplissent depuis les réservations de véhicules (suggestions, jamais imposées).
import { Router } from 'express';
import { pool } from '../db/pool.js';
import { requireApp } from '../auth.js';
import { HttpError, wrap } from '../utils.js';
import { checkSemaine, joursDe, lignesValides, totauxSemaine, fraisValides, montantsFrais, POSTES, PAYS, HOTELS, FORFAITS } from '../services/pointage.js';
import { exportPointage, exportAnnee, nomFichier } from '../services/pointage-export.js';
import { formationsAJour, formationsDeLigne, estPartie } from '../services/habilitations.js';
import { planningAnnee, lignesDe, isoDe, prefillSemaine, sansVehicule } from '../services/planning.js';
import { ABSENCES, HEURES_HEBDO_DEFAUT, absencesValides, modeleValide, heuresSemaine, calculCompteurs, resumeCorrection } from '../services/pointage-soldes.js';

const router = Router();
const user = requireApp('pointage', 'user');
const manager = requireApp('pointage', 'gestionnaire');
const TZ = 'Europe/Paris';
const parisDay = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });
const addDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const norm = (s) => String(s || '').trim().toLowerCase();

const shapeLigne = (l) => ({ ...l, debut: l.debut ? String(l.debut).slice(0, 5) : null, fin: l.fin ? String(l.fin).slice(0, 5) : null });

async function hydrate(db, p) {
  if (!p) return null;
  const { rows } = await db.query('SELECT * FROM pointage_lignes WHERE pointage_id = $1 ORDER BY jour, plage', [p.id]);
  const { rows: frais } = await db.query('SELECT * FROM pointage_frais WHERE pointage_id = $1 ORDER BY jour', [p.id]);
  const { rows: absences } = await db.query('SELECT * FROM pointage_absences WHERE pointage_id = $1 ORDER BY jour', [p.id]);
  const { rows: notes } = await db.query('SELECT id, auteur_id, auteur_nom, type, texte, created_at, lu_at FROM pointage_notes WHERE pointage_id = $1 ORDER BY id', [p.id]);
  return { ...p, lignes: rows.map(shapeLigne), frais, absences: absences.map((a) => ({ ...a, duree: Number(a.duree) })), notes };
}
async function charger(db, userId, annee, semaine) {
  const { rows: [p] } = await db.query('SELECT * FROM pointages WHERE user_id = $1 AND annee = $2 AND semaine = $3', [userId, annee, semaine]);
  return hydrate(db, p);
}

// Pour chaque jour de la semaine : véhicule(s), affaire(s) et équipe déduits des réservations de la personne.
// L'équipe = les autres personnes réservées sur la même affaire le même jour.
export async function suggestions(userId, annee, semaine) {
  const jours = joursDe(annee, semaine);
  const du = `${jours[0].jour}T00:00:00`;
  const au = `${addDay(jours[6].jour, 1)}T00:00:00`;
  const { rows } = await pool.query(
    `SELECT r.user_id, r.user_nom, r.debut, r.fin, r.affaire, v.plaque
       FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id
      WHERE r.statut IN ('active', 'en_attente')
        AND r.fin > ($1::timestamp AT TIME ZONE '${TZ}') AND r.debut < ($2::timestamp AT TIME ZONE '${TZ}')`, [du, au]);
  const joursDeResa = (r) => {
    const a = parisDay(r.debut);
    const fin = new Date(new Date(r.fin).getTime() - 1);   // une fin à minuit pile n'occupe pas le jour suivant
    const b = parisDay(fin);
    return jours.map((j) => j.jour).filter((j) => j >= a && j <= b);
  };
  const out = {};
  for (const j of jours) {
    const miennes = rows.filter((r) => r.user_id === userId && joursDeResa(r).includes(j.jour));
    if (!miennes.length) continue;
    const affaires = [...new Set(miennes.map((r) => r.affaire).filter(Boolean))];
    const equipe = [...new Set(rows
      .filter((r) => r.user_id !== userId && r.affaire && affaires.some((a) => norm(a) === norm(r.affaire)) && joursDeResa(r).includes(j.jour))
      .map((r) => r.user_nom))];
    out[j.jour] = {
      vehicule: [...new Set(miennes.map((r) => r.plaque))].join(', '),
      affaire: affaires.join(' / '),
      equipe: equipe.join(', '),
    };
  }
  return out;
}

const reponse = (p, annee, semaine) => {
  const lignes = p ? p.lignes : [];
  return {
    annee, semaine,
    jours: joursDe(annee, semaine),
    statut: p ? p.statut : 'brouillon',
    version: p ? p.version : 0,
    signe_at: p?.signe_at || null,
    saisi_par_nom: p?.saisi_par_nom || null,
    lignes,
    frais: p?.frais || [],
    absences: p?.absences || [],
    notes: p?.notes || [],
    frais_total: Math.round((p?.frais || []).reduce((t, x) => t + montantsFrais(x).total, 0) * 100) / 100,
    totaux: totauxSemaine(lignes.map((l) => ({ ...l, jour: l.jour })), annee, semaine),
  };
};

// Section de la personne dans le planning (colonne A, héritée) : décide si véhicule / équipe sont proposés.
const groupeDe = async (nom) => {
  try {
    // Ne bloque jamais l'ouverture du pointage : au-delà de 3 s (planning pas encore lu ou injoignable), on répond sans groupe.
    const p = await Promise.race([planningAnnee(isoDe(parisDay(new Date())).annee), new Promise((_r, rej) => setTimeout(() => rej(new Error('lent')), 3000))]);
    return lignesDe(p.lignes, nom)[0]?.groupe || '';
  } catch { return ''; }
};

router.get('/me', user, wrap(async (req, res) => {
  const groupe = await groupeDe(req.user.nom);
  res.json({ user: req.user, groupe, vehicule_equipe: !sansVehicule(groupe), postes: POSTES, pays: PAYS, hotels: HOTELS, forfaits: FORFAITS, absences: ABSENCES });
}));

// Planning de l'entreprise (fichier Excel SharePoint, lecture seule). Chacun voit sa ligne ; la gestion voit tout le monde.
router.get('/planning', user, wrap(async (req, res) => {
  const auj = isoDe(parisDay(new Date()));
  const { annee, semaine } = checkSemaine(req.query.annee || auj.annee, req.query.semaine || auj.semaine);
  const n = Math.min(Math.max(parseInt(req.query.semaines, 10) || 1, 1), 12);
  const lundi = joursDe(annee, semaine)[0].jour;
  const semaines = [];
  for (let k = 0; k < n; k++) { const w = isoDe(addDay(lundi, 7 * k)); semaines.push({ ...w, jours: joursDe(w.annee, w.semaine) }); }
  const dates = new Set(semaines.flatMap((w) => w.jours.map((j) => j.jour)));
  const gestion = req.user.role === 'gestionnaire';
  const tous = gestion || req.user.role === 'planning';   // « planning » voit tout le planning sans gérer les pointages
  const parNom = new Map();
  let maj = null; let erreur = null; const manquants = [];
  for (const a of [...new Set(semaines.map((w) => w.annee))]) {
    let p;
    try { p = await planningAnnee(a); } catch (e) { if (e.status === 404) { manquants.push(a); continue; } throw e; }
    maj = p.maj; erreur = p.erreur;
    const miennes = new Set(lignesDe(p.lignes, req.user.nom));
    for (const l of p.lignes) {
      const moi = miennes.has(l);
      if (!tous && !moi) continue;
      const cle = l.nom.toLowerCase();
      const cible = parNom.get(cle) || { nom: l.nom, groupe: l.groupe, moi, jours: {} };
      for (const [jour, v] of Object.entries(l.jours)) if (dates.has(jour)) cible.jours[jour] = v;
      parNom.set(cle, cible);
    }
  }
  let lignes = [...parNom.values()];
  // Filtre « formation » (gestion et rôle planning) : formations à jour de chaque personne, lues dans QHSE. Jamais bloquant.
  let formations = false;
  if (tous) {
    try {
      const data = await Promise.race([formationsAJour(), new Promise((_r, rej) => setTimeout(() => rej(new Error('QHSE trop lent')), 3000))]);
      lignes = lignes.filter((l) => l.moi || !estPartie(data, l.nom));   // personnes parties (fiche QHSE archivée) : masquées
      for (const l of lignes) l.formations = formationsDeLigne(data, l.nom);   // null = personne non retrouvée dans QHSE
      formations = true;
    } catch (e) { console.warn(`Formations du planning indisponibles : ${e.message}`); }
  }
  res.json({ annee, semaine, semaines, gestion, tous, lignes, formations, maj, erreur, manquants,
    message: !tous && !parNom.size && !manquants.length ? 'Votre nom n’apparaît pas dans le planning. Demandez à la gestion de vérifier son écriture dans le fichier.' : null });
}));

// Propose n° d'affaire / code et absences d'une semaine à partir de la ligne de la personne dans le planning (aucune heure).
router.get('/planning/prefill', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.query.annee, req.query.semaine);
  const p = await planningAnnee(annee);
  const ligne = lignesDe(p.lignes, req.user.nom)[0];
  const { rows: codes } = await pool.query('SELECT code FROM pointage_codes');
  const jours = prefillSemaine(ligne, joursDe(annee, semaine).map((j) => j.jour), codes.map((c) => c.code));
  res.json({ annee, semaine, trouve: Boolean(ligne), jours, maj: p.maj });
}));

router.get('/codes', user, wrap(async (_req, res) => {
  const { rows } = await pool.query('SELECT code, libelle FROM pointage_codes WHERE actif ORDER BY code');
  res.json(rows);
}));

// ── Gestion : toutes les feuilles d'une semaine ─────────────────────────
router.get('/gestion', manager, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.query.annee, req.query.semaine);
  const { rows } = await pool.query('SELECT * FROM pointages WHERE annee = $1 AND semaine = $2 ORDER BY lower(user_nom)', [annee, semaine]);
  const { rows: lignes } = await pool.query(
    'SELECT l.* FROM pointage_lignes l JOIN pointages p ON p.id = l.pointage_id WHERE p.annee = $1 AND p.semaine = $2 ORDER BY l.jour, l.plage', [annee, semaine]);
  res.json({
    annee, semaine, jours: joursDe(annee, semaine),
    feuilles: rows.map((p) => ({
      id: p.id, user_id: p.user_id, user_nom: p.user_nom, statut: p.statut, signe_at: p.signe_at, saisi_par_nom: p.saisi_par_nom,
      totaux: totauxSemaine(lignes.filter((l) => l.pointage_id === p.id).map(shapeLigne), annee, semaine).semaine,
    })),
  });
}));

router.post('/gestion/:id/saisir', manager, wrap(async (req, res) => {
  const { rowCount } = await pool.query(
    `UPDATE pointages SET statut = 'saisi', saisi_par_nom = $2, saisi_at = now(), version = version + 1, updated_at = now()
      WHERE id = $1 AND statut = 'signe'`, [Number(req.params.id), req.user.nom]);
  if (!rowCount) throw new HttpError(409, 'Cette feuille n’est pas signée par le salarié (ou déjà saisie).');
  res.json({ ok: true });
}));

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const envoyer = async (res, p) => {
  const f = { nom: p.user_nom, annee: p.annee, semaine: p.semaine, statut: p.statut, signe_at: p.signe_at, saisi_par_nom: p.saisi_par_nom, lignes: p.lignes, frais: p.frais, absences: p.absences || [] };
  res.type(XLSX).set('Content-Disposition', `attachment; filename="${nomFichier(f)}"`).send(await exportPointage(f));
};

// Export Excel d'une feuille (gestionnaire : celle de n'importe qui).
router.get('/gestion/:id/export.xlsx', manager, wrap(async (req, res) => {
  const { rows: [p] } = await pool.query('SELECT * FROM pointages WHERE id = $1', [Number(req.params.id)]);
  if (!p) throw new HttpError(404, 'Feuille introuvable.');
  await envoyer(res, await hydrate(pool, p));
}));

// Remplace le contenu d'une feuille (heures, frais, absences ; `undefined` = on ne touche pas). Dans une transaction.
async function ecrireContenu(conn, id, { lignes, frais, absences }) {
  await conn.query('DELETE FROM pointage_lignes WHERE pointage_id = $1', [id]);
  for (const l of lignes) {
    await conn.query(
      `INSERT INTO pointage_lignes (pointage_id, jour, plage, debut, fin, h_voyage, poste, vehicule, equipe, affaire)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, l.jour, l.plage, l.debut, l.fin, l.h_voyage, l.poste, l.vehicule, l.equipe, l.affaire]);
  }
  if (frais !== undefined) {
    await conn.query('DELETE FROM pointage_frais WHERE pointage_id = $1', [id]);
    for (const x of frais) {
      await conn.query(
        `INSERT INTO pointage_frais (pointage_id, jour, pays, pays_autre, repas, hotel, divers_libelle, divers_montant)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, x.jour, x.pays, x.pays_autre, x.repas, x.hotel, x.divers_libelle, x.divers_montant]);
    }
  }
  if (absences !== undefined) {
    await conn.query('DELETE FROM pointage_absences WHERE pointage_id = $1', [id]);
    for (const a of absences) {
      await conn.query('INSERT INTO pointage_absences (pointage_id, jour, type, duree) VALUES ($1, $2, $3, $4)', [id, a.jour, a.type, a.duree]);
    }
  }
}

// ── Codes d'activité (liste proposée dans « N° affaire ») : la gestion ajoute et retire ──
router.post('/codes', manager, wrap(async (req, res) => {
  const code = String(req.body?.code ?? '').trim().slice(0, 30);
  const libelle = String(req.body?.libelle ?? '').trim().slice(0, 80) || code;
  if (!code) throw new HttpError(400, 'Donnez un code (ex. Bureau).');
  const { rows: [row] } = await pool.query(
    'INSERT INTO pointage_codes (code, libelle, actif) VALUES ($1, $2, TRUE) ON CONFLICT (code) DO UPDATE SET libelle = EXCLUDED.libelle, actif = TRUE RETURNING code, libelle',
    [code, libelle]);
  res.status(201).json(row);
}));
router.delete('/codes/:code', manager, wrap(async (req, res) => {
  const { rowCount } = await pool.query('UPDATE pointage_codes SET actif = FALSE WHERE code = $1', [String(req.params.code)]);
  if (!rowCount) throw new HttpError(404, 'Code introuvable.');
  res.json({ ok: true });
}));

// ── Gestion : corriger la feuille de quelqu'un, lui laisser un commentaire ──
async function feuilleParId(db, id) {
  const { rows: [p] } = await db.query('SELECT * FROM pointages WHERE id = $1', [id]);
  return hydrate(db, p);
}
router.get('/gestion/feuille/:id', manager, wrap(async (req, res) => {
  const p = await feuilleParId(pool, Number(req.params.id));
  if (!p) throw new HttpError(404, 'Feuille introuvable.');
  res.json({ ...reponse(p, p.annee, p.semaine), id: p.id, user_id: p.user_id, nom: p.user_nom, suggestions: {} });
}));

// La gestion corrige heures, absences et frais, même sur une feuille signée ou saisie. Le statut ne change pas.
// La personne reçoit une note « correction » (ce qui a changé + le commentaire éventuel).
router.put('/gestion/feuille/:id', manager, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const conn = await pool.connect();

  try {
    await conn.query('BEGIN');
    const { rows: [p] } = await conn.query('SELECT * FROM pointages WHERE id = $1 FOR UPDATE', [id]);
    if (!p) throw new HttpError(404, 'Feuille introuvable.');
    if (Number(req.body?.version) !== p.version) throw new HttpError(409, 'Cette feuille a été modifiée entre-temps : rechargez-la.');
    const lignes = lignesValides(req.body?.lignes, p.annee, p.semaine);
    totauxSemaine(lignes, p.annee, p.semaine);
    const frais = fraisValides(req.body?.frais, p.annee, p.semaine);
    const absences = absencesValides(req.body?.absences, p.annee, p.semaine, lignes);
    const avant = await hydrate(conn, p);
    await ecrireContenu(conn, p.id, { lignes, frais, absences });
    await conn.query('UPDATE pointages SET version = version + 1, updated_at = now() WHERE id = $1', [p.id]);
    const apres = await hydrate(conn, (await conn.query('SELECT * FROM pointages WHERE id = $1', [p.id])).rows[0]);
    const resume = resumeCorrection(avant, apres, p.annee, p.semaine);
    const commentaire = String(req.body?.commentaire ?? '').trim().slice(0, 1000);
    await conn.query(
      "INSERT INTO pointage_notes (pointage_id, auteur_id, auteur_nom, type, texte) VALUES ($1, $2, $3, 'correction', $4)",
      [p.id, req.user.id, req.user.nom, `Feuille corrigée : ${resume}.${commentaire ? ' ' + commentaire : ''}`]);
    await conn.query('COMMIT');
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  const p = await feuilleParId(pool, id);
  res.json({ ...reponse(p, p.annee, p.semaine), id: p.id, user_id: p.user_id, nom: p.user_nom, suggestions: {} });
}));

router.post('/gestion/:id/commentaire', manager, wrap(async (req, res) => {
  const texte = String(req.body?.texte ?? '').trim().slice(0, 1000);
  if (!texte) throw new HttpError(400, 'Écrivez votre commentaire.');
  const { rows: [p] } = await pool.query('SELECT id FROM pointages WHERE id = $1', [Number(req.params.id)]);
  if (!p) throw new HttpError(404, 'Feuille introuvable.');
  await pool.query("INSERT INTO pointage_notes (pointage_id, auteur_id, auteur_nom, type, texte) VALUES ($1, $2, $3, 'commentaire', $4)", [p.id, req.user.id, req.user.nom, texte]);
  res.status(201).json({ ok: true });
}));

// La personne a lu les messages de sa feuille.
router.post('/:annee/:semaine/notes/lu', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.params.annee, req.params.semaine);
  await pool.query(
    `UPDATE pointage_notes SET lu_at = now() WHERE lu_at IS NULL AND pointage_id IN
       (SELECT id FROM pointages WHERE user_id = $1 AND annee = $2 AND semaine = $3)`, [req.user.id, annee, semaine]);
  res.json({ ok: true });
}));

// ── Compteurs : congés payés et heures supplémentaires à récupérer ──────
// Charge, pour des personnes, leurs feuilles signées ou saisies (toutes années), contrat et droits saisis.
async function chargerCompteurs(db, userIds, annee) {
  const out = new Map(userIds.map((id) => [id, { heuresHebdo: HEURES_HEBDO_DEFAUT, contratSaisi: false, feuilles: [], soldes: {} }]));
  if (!userIds.length) return out;
  const { rows: contrats } = await db.query('SELECT user_id, heures_hebdo FROM pointage_contrats WHERE user_id = ANY($1::int[])', [userIds]);
  for (const c of contrats) Object.assign(out.get(c.user_id), { heuresHebdo: Number(c.heures_hebdo), contratSaisi: true });
  const { rows: soldes } = await db.query('SELECT user_id, annee, cp_acquis, recup_initial FROM pointage_soldes WHERE user_id = ANY($1::int[])', [userIds]);
  for (const s of soldes) out.get(s.user_id).soldes[s.annee] = { cp_acquis: Number(s.cp_acquis), recup_initial: s.recup_initial === null ? null : Number(s.recup_initial) };
  const { rows: feuilles } = await db.query(
    `SELECT id, user_id, annee, semaine FROM pointages WHERE user_id = ANY($1::int[]) AND statut IN ('signe', 'saisi') AND annee <= $2`, [userIds, annee]);
  if (feuilles.length) {
    const ids = feuilles.map((f) => f.id);
    const { rows: lignes } = await db.query('SELECT * FROM pointage_lignes WHERE pointage_id = ANY($1::int[])', [ids]);
    const { rows: abs } = await db.query('SELECT pointage_id, type, duree FROM pointage_absences WHERE pointage_id = ANY($1::int[])', [ids]);
    for (const f of feuilles) {
      let total = 0;
      try { total = totauxSemaine(lignes.filter((l) => l.pointage_id === f.id).map(shapeLigne), f.annee, f.semaine).semaine.total; } catch { /* feuille incohérente : 0 h */ }
      out.get(f.user_id).feuilles.push({ annee: f.annee, semaine: f.semaine, total, absences: abs.filter((a) => a.pointage_id === f.id).map((a) => ({ type: a.type, duree: Number(a.duree) })) });
    }
  }
  return out;
}
const compteursDe = (c, annee) => ({ ...calculCompteurs({ heuresHebdo: c.heuresHebdo, feuilles: c.feuilles, soldes: c.soldes, annee }), contrat_saisi: c.contratSaisi });
const anneeDe = (v) => {
  const a = v === undefined ? new Date().getFullYear() : Number(v);
  if (!Number.isInteger(a) || a < 2000 || a > 2100) throw new HttpError(400, 'Année invalide.');
  return a;
};

router.get('/soldes', user, wrap(async (req, res) => {
  const annee = anneeDe(req.query.annee);
  const c = (await chargerCompteurs(pool, [req.user.id], annee)).get(req.user.id);
  res.json(compteursDe(c, annee));
}));

// Gestion : contrats et droits de chacun (les personnes qui ont déjà une feuille ou un contrat).
router.get('/gestion/soldes', manager, wrap(async (req, res) => {
  const annee = anneeDe(req.query.annee);
  const { rows: gens } = await pool.query(
    `SELECT user_id, max(user_nom) AS user_nom FROM (SELECT user_id, user_nom FROM pointages UNION ALL SELECT user_id, user_nom FROM pointage_contrats) t
      GROUP BY user_id ORDER BY lower(max(user_nom))`);
  const map = await chargerCompteurs(pool, gens.map((g) => g.user_id), annee);
  res.json({ annee, personnes: gens.map((g) => ({ user_id: g.user_id, user_nom: g.user_nom, ...compteursDe(map.get(g.user_id), annee) })) });
}));

const nombre = (v, min, max, nom) => {
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${nom} : un nombre entre ${min} et ${max}.`);
  return Math.round(n * 100) / 100;
};
router.put('/gestion/soldes/:userId', manager, wrap(async (req, res) => {
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId)) throw new HttpError(400, 'Personne inconnue.');
  const annee = anneeDe(req.body?.annee);
  const nom = String(req.body?.user_nom || '').trim().slice(0, 120);
  if (!nom) throw new HttpError(400, 'Nom de la personne manquant.');
  const heures = nombre(req.body?.heures_hebdo, 1, 60, 'Heures par semaine du contrat');
  const cp = nombre(req.body?.cp_acquis, 0, 99, 'Congés payés acquis');
  const rec = req.body?.recup_initial === '' || req.body?.recup_initial === null || req.body?.recup_initial === undefined
    ? null : nombre(req.body.recup_initial, -500, 500, 'Report de récupération');
  await pool.query(
    `INSERT INTO pointage_contrats (user_id, user_nom, heures_hebdo, updated_par) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET heures_hebdo = EXCLUDED.heures_hebdo, user_nom = EXCLUDED.user_nom, updated_par = EXCLUDED.updated_par, updated_at = now()`,
    [userId, nom, heures, req.user.nom]);
  await pool.query(
    `INSERT INTO pointage_soldes (user_id, annee, cp_acquis, recup_initial, updated_par) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, annee) DO UPDATE SET cp_acquis = EXCLUDED.cp_acquis, recup_initial = EXCLUDED.recup_initial, updated_par = EXCLUDED.updated_par, updated_at = now()`,
    [userId, annee, cp, rec, req.user.nom]);
  const c = (await chargerCompteurs(pool, [userId], annee)).get(userId);
  res.json({ user_id: userId, user_nom: nom, ...compteursDe(c, annee) });
}));

// ── Semaines types (par personne) ────────────────────────────────────────
router.get('/modeles', user, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT id, nom, lignes, defaut FROM pointage_modeles WHERE user_id = $1 ORDER BY defaut DESC, lower(nom)', [req.user.id]);
  res.json(rows);
}));
router.post('/modeles', user, wrap(async (req, res) => {
  const m = modeleValide(req.body?.nom, req.body?.lignes);
  const defaut = !!req.body?.defaut;
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    if (defaut) await conn.query('UPDATE pointage_modeles SET defaut = FALSE WHERE user_id = $1', [req.user.id]);
    const { rows: [row] } = await conn.query(
      `INSERT INTO pointage_modeles (user_id, nom, lignes, defaut) VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (user_id, nom) DO UPDATE SET lignes = EXCLUDED.lignes, defaut = EXCLUDED.defaut OR pointage_modeles.defaut, updated_at = now()
       RETURNING id, nom, lignes, defaut`,
      [req.user.id, m.nom, JSON.stringify(m.lignes), defaut]);
    await conn.query('COMMIT');
    res.status(201).json(row);
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}));
router.delete('/modeles/:id', user, wrap(async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM pointage_modeles WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  if (!rowCount) throw new HttpError(404, 'Semaine type introuvable.');
  res.json({ ok: true });
}));

// ── Historique : mes feuilles d'une année (aucune n'est jamais supprimée) ──
async function feuillesDeLAnnee(userId, annee) {
  const { rows: ps } = await pool.query('SELECT * FROM pointages WHERE user_id = $1 AND annee = $2 ORDER BY semaine', [userId, annee]);
  if (!ps.length) return [];
  const ids = ps.map((p) => p.id);
  const { rows: lignes } = await pool.query('SELECT * FROM pointage_lignes WHERE pointage_id = ANY($1::int[]) ORDER BY jour, plage', [ids]);
  const { rows: abs } = await pool.query('SELECT pointage_id, jour, type, duree FROM pointage_absences WHERE pointage_id = ANY($1::int[]) ORDER BY jour', [ids]);
  const { rows: frais } = await pool.query('SELECT * FROM pointage_frais WHERE pointage_id = ANY($1::int[])', [ids]);
  const { rows: [c] } = await pool.query('SELECT heures_hebdo FROM pointage_contrats WHERE user_id = $1', [userId]);
  const contrat = c ? Number(c.heures_hebdo) : HEURES_HEBDO_DEFAUT;
  return ps.map((p) => {
    const ls = lignes.filter((l) => l.pointage_id === p.id).map(shapeLigne);
    const as = abs.filter((a) => a.pointage_id === p.id).map((a) => ({ ...a, duree: Number(a.duree) }));
    let t = { voyage: 0, jour: 0, nuit: 0, total: 0 };
    try { t = totauxSemaine(ls, p.annee, p.semaine).semaine; } catch { /* feuille incohérente : 0 h */ }
    const jours = joursDe(p.annee, p.semaine);
    return {
      id: p.id, annee: p.annee, semaine: p.semaine, du: jours[0].jour, au: jours[6].jour, statut: p.statut, signe_at: p.signe_at,
      totaux: t, absences: as, frais_total: Math.round(frais.filter((x) => x.pointage_id === p.id).reduce((s, x) => s + montantsFrais(x).total, 0) * 100) / 100,
      heures_sup: p.statut === 'brouillon' ? null : heuresSemaine(t.total, as, contrat).hs,
    };
  });
}
router.get('/historique', user, wrap(async (req, res) => {
  const { rows: ys } = await pool.query('SELECT DISTINCT annee FROM pointages WHERE user_id = $1 ORDER BY annee DESC', [req.user.id]);
  const annees = ys.map((y) => y.annee);
  const annee = req.query.annee === undefined ? (annees[0] ?? new Date().getFullYear()) : anneeDe(req.query.annee);
  res.json({ annee, annees, feuilles: await feuillesDeLAnnee(req.user.id, annee) });
}));
router.get('/historique/:annee/export.xlsx', user, wrap(async (req, res) => {
  const annee = anneeDe(req.params.annee);
  const feuilles = await feuillesDeLAnnee(req.user.id, annee);
  if (!feuilles.length) throw new HttpError(404, 'Aucune feuille cette année-là.');
  const c = (await chargerCompteurs(pool, [req.user.id], annee)).get(req.user.id);
  const buf = await exportAnnee({ nom: req.user.nom, annee, feuilles, compteurs: compteursDe(c, annee) });
  res.type(XLSX).set('Content-Disposition', `attachment; filename="${nomFichier({ annee: String(annee), semaine: 0, nom: req.user.nom }).replace('-S00-', '-recapitulatif-')}"`).send(buf);
}));

// ── Ma feuille ───────────────────────────────────────────────────────────
router.get('/:annee/:semaine/export.xlsx', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.params.annee, req.params.semaine);
  const p = await charger(pool, req.user.id, annee, semaine);
  if (!p) throw new HttpError(404, 'Rien à exporter : cette semaine n’est pas encore enregistrée.');
  await envoyer(res, p);
}));

router.get('/:annee/:semaine', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.params.annee, req.params.semaine);
  const p = await charger(pool, req.user.id, annee, semaine);
  res.json({ ...reponse(p, annee, semaine), suggestions: await suggestions(req.user.id, annee, semaine) });
}));

router.put('/:annee/:semaine', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.params.annee, req.params.semaine);
  const lignes = lignesValides(req.body?.lignes, annee, semaine);
  totauxSemaine(lignes, annee, semaine);   // refuse ce qui est incohérent (voyage > heures du jour)
  const frais = fraisValides(req.body?.frais, annee, semaine);   // undefined = on ne touche pas aux frais
  const absences = absencesValides(req.body?.absences, annee, semaine, lignes);   // idem pour les absences
  const version = Number(req.body?.version) || 0;
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    const created = (await conn.query(
      'INSERT INTO pointages (user_id, user_nom, annee, semaine) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, annee, semaine) DO NOTHING RETURNING id',
      [req.user.id, req.user.nom, annee, semaine])).rowCount === 1;
    const { rows: [p] } = await conn.query('SELECT * FROM pointages WHERE user_id = $1 AND annee = $2 AND semaine = $3 FOR UPDATE', [req.user.id, annee, semaine]);
    if (p.statut !== 'brouillon') throw new HttpError(409, 'Cette semaine est signée : rouvrez-la pour la modifier.');
    // Feuille jamais enregistrée : l'écran envoie la version 0. Sinon la version doit être celle qu'il a chargée.
    if (created ? version !== 0 : version !== p.version) throw new HttpError(409, 'Cette feuille a été modifiée ailleurs : rechargez-la.');
    await ecrireContenu(conn, p.id, { lignes, frais, absences });
    await conn.query('UPDATE pointages SET version = version + 1, user_nom = $2, updated_at = now() WHERE id = $1', [p.id, req.user.nom]);
    await conn.query('COMMIT');
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
  res.json(reponse(await charger(pool, req.user.id, annee, semaine), annee, semaine));
}));

router.post('/:annee/:semaine/signer', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.params.annee, req.params.semaine);
  const p = await charger(pool, req.user.id, annee, semaine);
  if (!p || (!p.lignes.length && !p.absences.length)) throw new HttpError(400, 'Rien à signer : la feuille est vide.');
  const { rowCount } = await pool.query(
    `UPDATE pointages SET statut = 'signe', signe_at = now(), version = version + 1, updated_at = now() WHERE id = $1 AND statut = 'brouillon'`, [p.id]);
  if (!rowCount) throw new HttpError(409, 'Cette feuille est déjà signée.');
  res.json(reponse(await charger(pool, req.user.id, annee, semaine), annee, semaine));
}));

// Rouvrir : le salarié tant que la gestion n'a pas saisi ; un gestionnaire à tout moment.
router.post('/:annee/:semaine/rouvrir', user, wrap(async (req, res) => {
  const { annee, semaine } = checkSemaine(req.params.annee, req.params.semaine);
  const p = await charger(pool, req.user.id, annee, semaine);
  if (!p) throw new HttpError(404, 'Pas de feuille pour cette semaine.');
  if (p.statut === 'saisi' && req.user.role !== 'gestionnaire') throw new HttpError(403, 'La gestion a déjà saisi cette semaine : demandez-lui de la rouvrir.');
  await pool.query(
    `UPDATE pointages SET statut = 'brouillon', signe_at = NULL, saisi_par_nom = NULL, saisi_at = NULL, version = version + 1, updated_at = now() WHERE id = $1`, [p.id]);
  res.json(reponse(await charger(pool, req.user.id, annee, semaine), annee, semaine));
}));

export default router;
