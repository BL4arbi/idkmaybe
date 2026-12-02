// Ce qui attend la personne connectée, pour la page d'accueil du Hub (bandeau + pastilles du menu) :
//  - gestionnaire Véhicules : les réservations à confirmer ;
//  - Achat / gestionnaire (Stock matière) : les demandes de matière à traiter ;
//  - Achat / gestionnaire (Stock) : les commandes dont la livraison est en retard ;
//  - tout le monde : la réponse à SES demandes (confirmée, refusée, commandée avec un délai…).
// Aucune écriture : c'est une simple lecture, appelée toutes les quelques minutes par le Hub.
import { Router } from 'express';
import { pool } from '../db/pool.js';
import { identify, tokenFrom } from '../auth.js';
import { HttpError, wrap } from '../utils.js';
import { normNom } from '../services/personnel.js';
import { isoWeekOf, joursDe } from '../services/pointage.js';

const router = Router();
const TZ = 'Europe/Paris';
const RECENT = "interval '3 days'";
const fmt = (d) => new Date(d).toLocaleString('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const day = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit' });
const buyer = (role) => role === 'achat' || role === 'gestionnaire';

router.get('/', wrap(async (req, res) => {
  const me = await identify(tokenFrom(req));
  if (!me) throw new HttpError(401, 'Connexion requise.');
  const roles = me.roles;
  const items = [];
  const vues = new Set((await pool.query('SELECT cle FROM notif_vues WHERE user_id = $1', [me.id])).rows.map((r) => r.cle));
  // Une réponse (confirmée, refusée, commandée…) se ferme avec la croix : `vu` = sa clé ; elle disparaît de toute façon après 3 jours.
  const add = (it) => { if (!it.vu || !vues.has(it.vu)) items.push({ lignes: [], ...it }); };

  // ── Véhicules ──
  if (roles.vehicules === 'gestionnaire') {
    const { rows } = await pool.query(
      `SELECT r.user_nom, r.debut, r.fin, r.affaire, v.plaque FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id
        WHERE r.statut = 'en_attente' AND r.fin > now() ORDER BY r.created_at LIMIT 200`);
    if (rows.length) {
      add({ app: 'vehicules', niveau: 'action', cle: 'resa_a_confirmer', nombre: rows.length,
        titre: `${rows.length} réservation${rows.length > 1 ? 's' : ''} de véhicule à confirmer`,
        lignes: rows.slice(0, 4).map((r) => `${r.user_nom} · ${r.plaque} · ${fmt(r.debut)} → ${fmt(r.fin)}`) });
    }
  }
  if (roles.vehicules) {
    const { rows } = await pool.query(
      `SELECT r.id, r.statut, r.debut, r.fin, r.motif_refus, r.decide_par_nom, v.plaque
         FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id
        WHERE (r.user_id = $1 OR r.created_by_id = $1)
          AND ((r.statut = 'en_attente' AND r.fin > now())
            OR (r.statut IN ('active', 'refusee') AND r.decide_at > now() - ${RECENT} AND r.decide_par_nom IS DISTINCT FROM r.created_by_nom AND r.fin > now()))
        ORDER BY r.debut LIMIT 20`, [me.id]);
    for (const r of rows) {
      const slot = `${r.plaque} · ${fmt(r.debut)} → ${fmt(r.fin)}`;
      if (r.statut === 'en_attente') add({ app: 'vehicules', niveau: 'info', cle: 'ma_resa_attente', nombre: 1, titre: 'Votre demande de véhicule attend confirmation', lignes: [slot] });
      else if (r.statut === 'active') add({ app: 'vehicules', niveau: 'ok', cle: 'ma_resa_confirmee', vu: `resa:${r.id}:active`, nombre: 1, titre: 'Réservation confirmée', lignes: [slot + (r.decide_par_nom ? ` (par ${r.decide_par_nom})` : '')] });
      else add({ app: 'vehicules', niveau: 'refus', cle: 'ma_resa_refusee', vu: `resa:${r.id}:refusee`, nombre: 1, titre: 'Demande de véhicule refusée', lignes: [slot, `Raison : ${r.motif_refus || 'non précisée'}`] });
    }
  }

  // ── Véhicules : rappel dès J-2 d'une réservation confirmée, jusqu'à la prise du véhicule ──
  // Pour la personne : « vous avez réservé ce véhicule » (la croix = compris, pour elle seule).
  // Pour les gestionnaires : « tel véhicule est réservé par … » (la croix = véhicule remis, pour tous). Disparaît aussi tout seul
  // dès que le véhicule est pris (prise enregistrée par la personne) ou quand la réservation se termine.
  if (roles.vehicules) try {
    const { rows } = await pool.query(
      `SELECT r.id, r.user_id, r.created_by_id, r.user_nom, r.debut, r.fin, r.affaire, v.plaque, v.modele
         FROM vehicule_reservations r JOIN vehicules v ON v.id = r.vehicule_id
        WHERE r.statut = 'active' AND r.remis_at IS NULL AND r.fin > now() AND r.debut <= now() + interval '2 days'
          AND NOT EXISTS (SELECT 1 FROM vehicule_usages u WHERE u.vehicule_id = r.vehicule_id AND u.debut >= r.debut - interval '2 days'
                            AND (r.user_id IS NULL OR u.user_id = r.user_id))
        ORDER BY r.debut LIMIT 60`);
    const jour = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });
    const today = jour(new Date());
    const quand = (d) => { const n = Math.round((new Date(`${jour(d)}T12:00:00Z`) - new Date(`${today}T12:00:00Z`)) / 86400000);
      return n < 0 ? `devait être pris le ${fmt(d)}` : n === 0 ? `aujourd’hui à ${fmt(d).slice(-5)}` : n === 1 ? `demain à ${fmt(d).slice(-5)}` : `dans ${n} jours (${fmt(d)})`; };
    for (const r of rows) {
      const engin = `${r.plaque}${r.modele ? ` · ${r.modele}` : ''}`;
      const periode = `${fmt(r.debut)} → ${fmt(r.fin)}${r.affaire ? ` · ${r.affaire}` : ''}`;
      const mien = r.user_id === me.id || r.created_by_id === me.id;
      if (mien) add({ app: 'vehicules', niveau: 'action', cle: 'rappel_ma_resa', vu: `resa:${r.id}:rappel`, vu_label: 'Compris', nombre: 1,
        titre: `Rappel : vous avez réservé ${engin}`, lignes: [`Début ${quand(r.debut)}`, periode] });
      else if (roles.vehicules === 'gestionnaire') add({ app: 'vehicules', niveau: 'action', cle: 'rappel_resa_gestion', vu: `resa:${r.id}:remis`, vu_label: 'Véhicule remis', nombre: 1,
        titre: `${engin} réservé par ${r.user_nom}`, lignes: [`Début ${quand(r.debut)}`, periode] });
    }
  } catch (err) { console.warn('Rappels de réservation indisponibles :', err.message); }

  // ── Stock matière ──
  if (buyer(roles.matiere)) {
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE statut = 'demandee')::int AS nouvelles,
              count(*) FILTER (WHERE statut = 'demandee' AND urgence = 'urgente')::int AS urgentes,
              count(*) FILTER (WHERE statut = 'validee')::int AS validees
         FROM matiere_demandes`);
    const a = rows[0];
    const n = a.nouvelles + a.validees;
    if (n) {
      add({ app: 'matiere', niveau: 'action', cle: 'demandes_a_traiter', nombre: n,
        titre: `${n} demande${n > 1 ? 's' : ''} de matière à traiter`,
        lignes: [a.nouvelles ? `${a.nouvelles} nouvelle${a.nouvelles > 1 ? 's' : ''}${a.urgentes ? ` dont ${a.urgentes} urgente${a.urgentes > 1 ? 's' : ''}` : ''}` : null, a.validees ? `${a.validees} validée${a.validees > 1 ? 's' : ''} à commander` : null].filter(Boolean) });
    }
  }
  if (roles.matiere) {
    const { rows } = await pool.query(
      `SELECT id, code, libelle, statut, reponse, date_attendue, traite_par_nom FROM matiere_demandes
        WHERE demandeur_id = $1 AND ((statut IN ('validee', 'commandee', 'refusee', 'recue') AND updated_at > now() - ${RECENT}) OR statut = 'demandee')
        ORDER BY updated_at DESC NULLS LAST, created_at DESC LIMIT 20`, [me.id]);
    for (const d of rows) {
      const nom = `${d.code} · ${d.libelle}`;
      if (d.statut === 'demandee') add({ app: 'matiere', niveau: 'info', cle: 'ma_demande_attente', nombre: 1, titre: 'Votre demande de matière est en attente', lignes: [nom] });
      else if (d.statut === 'refusee') add({ app: 'matiere', niveau: 'refus', cle: 'ma_demande_refusee', vu: `demande:${d.id}:refusee`, nombre: 1, titre: 'Demande de matière refusée', lignes: [nom, `Raison : ${d.reponse || 'non précisée'}`] });
      else if (d.statut === 'recue') add({ app: 'matiere', niveau: 'ok', cle: 'ma_demande_recue', vu: `demande:${d.id}:recue`, nombre: 1, titre: 'Votre matière est arrivée', lignes: [nom] });
      else add({ app: 'matiere', niveau: 'ok', cle: 'ma_demande_commandee', vu: `demande:${d.id}:${d.statut}`, nombre: 1, titre: d.statut === 'commandee' ? 'Votre matière est commandée' : 'Votre demande de matière est validée',
        lignes: [nom, d.date_attendue ? `Livraison prévue le ${day(d.date_attendue)}` : null, d.reponse].filter(Boolean) });
    }
  }

  // ── Stock : commandes fournisseurs en retard ──
  if (buyer(roles.stock)) {
    const { rows } = await pool.query(
      `SELECT c.code, c.date_attendue, f.nom FROM commandes c JOIN fournisseurs f ON f.id = c.fournisseur_id
        WHERE c.statut IN ('envoyee', 'partielle') AND c.date_attendue < (now() AT TIME ZONE '${TZ}')::date ORDER BY c.date_attendue LIMIT 50`);
    if (rows.length) {
      add({ app: 'stock', niveau: 'action', cle: 'commandes_en_retard', nombre: rows.length,
        titre: `${rows.length} commande${rows.length > 1 ? 's' : ''} fournisseur en retard de livraison`,
        lignes: rows.slice(0, 4).map((r) => `${r.code} · ${r.nom} · attendue le ${day(r.date_attendue)}`) });
    }
  }

  // ── Suivi de chantier : ce qui m'est confié, et ce que l'équipe signale ──
  if (roles.chantiers) try {
    const moi = normNom(me.nom);
    const { rows: pts } = await pool.query(
      `SELECT p.texte, p.responsable_nom, p.echeance, c.nom AS chantier FROM chantier_points p JOIN chantiers c ON c.id = p.chantier_id
        WHERE p.statut = 'ouvert' AND c.statut NOT IN ('termine', 'annule') AND p.responsable_nom IS NOT NULL ORDER BY p.echeance NULLS LAST LIMIT 500`);
    const miens = pts.filter((p) => normNom(p.responsable_nom) === moi);
    if (miens.length) {
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
      const retard = miens.filter((p) => p.echeance && p.echeance < today).length;
      add({ app: 'chantiers', niveau: 'action', cle: 'chantier_points', nombre: miens.length,
        titre: `${miens.length} point${miens.length > 1 ? 's' : ''} de chantier à traiter${retard ? ` (dont ${retard} en retard)` : ''}`,
        lignes: miens.slice(0, 4).map((p) => `${p.chantier} · ${p.texte}${p.echeance ? ` · avant le ${day(p.echeance)}` : ''}`) });
    }
    const { rows: evs } = await pool.query(
      `SELECT e.id, e.texte, e.user_id, e.user_nom, e.created_at, c.nom AS chantier,
              (SELECT array_agg(m.nom) FROM chantier_membres m WHERE m.chantier_id = e.chantier_id) AS membres
         FROM chantier_evenements e JOIN chantiers c ON c.id = e.chantier_id
        WHERE e.type = 'probleme' AND e.created_at > now() - ${RECENT} AND c.statut NOT IN ('termine', 'annule') ORDER BY e.id DESC LIMIT 30`);
    for (const e of evs) {
      if (e.user_id === me.id || !(e.membres || []).some((n) => normNom(n) === moi)) continue;
      add({ app: 'chantiers', niveau: 'info', cle: 'chantier_probleme', vu: `evt:${e.id}:probleme`, nombre: 1,
        titre: `Problème signalé sur ${e.chantier}`, lignes: [`${e.user_nom} · ${fmt(e.created_at)}`, e.texte.slice(0, 140)] });
    }
  } catch (err) { console.warn('Notifications chantiers indisponibles :', err.message); }

  // ── Pointage : la semaine passée à signer ; pour la gestion, les feuilles signées à saisir ──
  if (roles.pointage) try {
    const lundi = new Date(`${new Date().toLocaleDateString('sv-SE', { timeZone: TZ })}T12:00:00Z`);
    const prec = isoWeekOf(new Date(lundi.getTime() - 7 * 86400000));
    const { rows } = await pool.query('SELECT statut FROM pointages WHERE user_id = $1 AND annee = $2 AND semaine = $3', [me.id, prec.annee, prec.semaine]);
    if (!rows[0] || rows[0].statut === 'brouillon') {
      const j = joursDe(prec.annee, prec.semaine);
      add({ app: 'pointage', niveau: 'action', cle: 'pointage_a_signer', nombre: 1, titre: `Pointage de la semaine ${prec.semaine} à signer`,
        lignes: [`Du ${day(j[0].jour)} au ${day(j[6].jour)}${rows[0] ? ' : brouillon enregistré, pas encore signé' : ' : pas encore commencé'}`] });
    }
    const { rows: msg } = await pool.query(
      `SELECT p.annee, p.semaine, count(*)::int AS n FROM pointage_notes n JOIN pointages p ON p.id = n.pointage_id
        WHERE p.user_id = $1 AND n.lu_at IS NULL AND n.auteur_id <> $1 GROUP BY p.annee, p.semaine ORDER BY p.annee DESC, p.semaine DESC LIMIT 5`, [me.id]);
    if (msg.length) {
      const total = msg.reduce((s, x) => s + x.n, 0);
      add({ app: 'pointage', niveau: 'action', cle: 'pointage_messages', nombre: total, titre: `${total} message${total > 1 ? 's' : ''} de la gestion sur votre pointage`,
        lignes: msg.map((x) => `Semaine ${x.semaine} (${x.annee})`) });
    }
    if (roles.pointage === 'gestionnaire') {
      const { rows: n } = await pool.query("SELECT count(*)::int AS n FROM pointages WHERE statut = 'signe'");
      if (n[0].n) add({ app: 'pointage', niveau: 'action', cle: 'pointages_a_saisir', nombre: n[0].n, titre: `${n[0].n} feuille${n[0].n > 1 ? 's' : ''} de pointage signée${n[0].n > 1 ? 's' : ''} à saisir`, lignes: [] });
    }
  } catch (err) { console.warn('Notifications pointage indisponibles :', err.message); }

  const aTraiter = items.filter((i) => i.niveau === 'action').reduce((s, i) => s + i.nombre, 0);
  const apps = ['vehicules', 'stock', 'matiere', 'machines', 'chantiers', 'pointage'].filter((k) => roles[k]).concat(roles.qhse === 'admin' ? ['qhse'] : []);
  res.json({ a_traiter: aTraiter, total: items.length, nom: me.nom, apps, items });
}));

// La croix : la personne ferme une réponse. Ne touche à rien d'autre que sa propre liste.
router.post('/vu', wrap(async (req, res) => {
  const me = await identify(tokenFrom(req));
  if (!me) throw new HttpError(401, 'Connexion requise.');
  const cle = String((req.body || {}).cle || '');
  if (!/^(resa|demande|evt):\d+:[a-z_]+$/.test(cle)) throw new HttpError(400, 'Notification inconnue.');
  // « Véhicule remis » : seule la gestion peut le dire, et ça retire l'alerte pour tous les gestionnaires.
  const remis = /^resa:(\d+):remis$/.exec(cle);
  if (remis) {
    if (me.roles.vehicules !== 'gestionnaire') throw new HttpError(403, 'Réservé aux gestionnaires du parc de véhicules.');
    await pool.query('UPDATE vehicule_reservations SET remis_at = now(), remis_par_nom = $2 WHERE id = $1 AND remis_at IS NULL', [Number(remis[1]), me.nom]);
  }
  await pool.query('INSERT INTO notif_vues (user_id, cle) VALUES ($1, $2) ON CONFLICT DO NOTHING', [me.id, cle]);
  res.json({ ok: true });
}));

export default router;
