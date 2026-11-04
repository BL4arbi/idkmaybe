// First start only: if the vehicles table is empty and a listing is provided (seed/vehicules.xlsx,
// placed there by the install package), load it. Nothing to do by hand; a later restart never
// reloads it (the table is no longer empty), and it never overwrites anything.
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../db/pool.js';
import { importVehicules } from '../routes/vehicules.js';

export async function seedVehicules(dir = process.env.SEED_DIR || path.resolve('seed')) {
  const file = path.join(dir, 'vehicules.xlsx');
  if (!fs.existsSync(file)) return null;
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM vehicules');
  if (rows[0].n > 0) return null;
  const report = await importVehicules(fs.readFileSync(file), { id: null, nom: 'Import initial' });
  console.log(`Véhicules : ${report.crees} chargés depuis seed/vehicules.xlsx${report.erreurs.length ? `, ${report.erreurs.length} erreur(s)` : ''}`);
  for (const e of report.erreurs) console.warn(`  ligne ${e.ligne} (${e.plaque}) : ${e.message}`);
  return report;
}
