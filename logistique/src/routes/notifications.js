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

  const aTraiter = items.filter((i) => i.niveau === 'action').reduce((s, i) => s + i.nombre, 0);
  const apps = ['vehicules', 'stock', 'matiere'].filter((k) => roles[k]).concat(roles.qhse === 'admin' ? ['qhse'] : []);
  res.json({ a_traiter: aTraiter, total: items.length, nom: me.nom, apps, items });
}));

// La croix : la personne ferme une réponse. Ne touche à rien d'autre que sa propre liste.
router.post('/vu', wrap(async (req, res) => {
  const me = await identify(tokenFrom(req));
  if (!me) throw new HttpError(401, 'Connexion requise.');
  const cle = String((req.body || {}).cle || '');
  if (!/^(resa|demande):\d+:[a-z_]+$/.test(cle)) throw new HttpError(400, 'Notification inconnue.');
  await pool.query('INSERT INTO notif_vues (user_id, cle) VALUES ($1, $2) ON CONFLICT DO NOTHING', [me.id, cle]);
  res.json({ ok: true });
}));

export default router;
