import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import { pool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// First start on a server: our own database doesn't exist yet. Create it
// (and only it) through the server's default "postgres" database.
async function ensureDatabase() {
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    if (err.code !== '3D000') throw err;
    const url = new URL(process.env.DATABASE_URL);
    const name = url.pathname.slice(1);
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Invalid database name: ${name}`);
    url.pathname = '/postgres';
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    console.log(`Database ${name} created.`);
  }
}

export async function migrate() {
  await ensureDatabase();
  await pool.query(readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  console.log('Schema applied.');
  // Modules récents : une erreur ici ne doit pas empêcher le Stock / les Véhicules de démarrer.
  try {
    await pool.query(readFileSync(path.join(__dirname, 'schema-modules.sql'), 'utf8'));
    console.log('Modules schema applied.');
  } catch (err) {
    console.error('ATTENTION : le schéma des nouveaux modules (pointage, machines, chantiers) a échoué :', err.message);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  migrate().then(() => pool.end()).catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
