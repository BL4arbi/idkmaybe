// Briques communes aux machines et aux chantiers : dates, chevauchement, occupation d'une machine.
import { HttpError } from '../utils.js';

// 'AAAA-MM-JJ' (ou date ISO) -> 'AAAA-MM-JJ' ; null si vide ; 400 si invalide.
export function toDate(v, label = 'Date') {
  const s = v === undefined || v === null ? '' : String(v).trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) throw new HttpError(400, `${label} : date invalide (attendu AAAA-MM-JJ).`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1) throw new HttpError(400, `${label} : date inexistante.`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// Deux périodes (jours inclus) se chevauchent-elles ?
export const chevauche = (a1, a2, b1, b2) => a1 <= b2 && b1 <= a2;

// Ce qui occupe une machine sur [du, au] : indisponibilités déclarées et affectations à des chantiers
// (hors chantiers annulés, et hors `sauf` = le chantier qu'on est en train de modifier).
// -> [{ source: 'indispo' | 'chantier', detail, debut, fin }]
export async function occupations(db, machineId, du, au, sauf = null) {
  const { rows } = await db.query(
    `SELECT 'indispo' AS source, coalesce(motif, 'Indisponible') AS detail, debut, fin
       FROM machine_indispos WHERE machine_id = $1 AND debut <= $3::date AND fin >= $2::date
     UNION ALL
     SELECT 'chantier', c.nom || coalesce(' (' || c.affaire || ')', ''), cm.debut, cm.fin
       FROM chantier_machines cm JOIN chantiers c ON c.id = cm.chantier_id
      WHERE cm.machine_id = $1 AND c.statut <> 'annule' AND cm.debut <= $3::date AND cm.fin >= $2::date
        AND ($4::int IS NULL OR cm.chantier_id <> $4::int)
     ORDER BY 3`, [machineId, du, au, sauf]);
  return rows;
}

// Poids des machines d'un chantier contre la charge utile cumulée des véhicules réservés sur la même affaire.
// machines : [{ designation, poids_kg }] ; vehicules : [{ plaque, charge_utile_kg }].
// Le total est une indication : il ne dit pas comment répartir les machines entre les véhicules.
export function bilanTransport(machines, vehicules) {
  const poids = machines.reduce((s, m) => s + (m.poids_kg == null ? 0 : Number(m.poids_kg)), 0);
  const sansPoids = machines.filter((m) => m.poids_kg == null).map((m) => m.designation);
  const capacite = vehicules.reduce((s, v) => s + (v.charge_utile_kg == null ? 0 : Number(v.charge_utile_kg)), 0);
  const sansCharge = vehicules.filter((v) => v.charge_utile_kg == null).map((v) => v.plaque);
  let statut;
  if (!machines.length) statut = 'aucune_machine';
  else if (!vehicules.length) statut = 'sans_vehicule';
  else if (poids > capacite) statut = 'depasse';
  else statut = 'ok';
  return {
    statut, poids_machines_kg: Math.round(poids * 10) / 10, capacite_kg: capacite, marge_kg: Math.round((capacite - poids) * 10) / 10,
    machines_sans_poids: sansPoids, vehicules_sans_charge: sansCharge, incomplet: sansPoids.length > 0 || sansCharge.length > 0,
  };
}
