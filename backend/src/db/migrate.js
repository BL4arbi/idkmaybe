import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { pool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Built-in admin account, created only when the Hub has no admin at all. Its first password comes from
// ADMIN_INITIAL_PASSWORD (.env); without it, a random one is generated and printed ONCE in the logs.
// Either way the account must change it at its first login.
const ADMIN_USERNAME = 'admin';
// Ancien mot de passe par défaut (publié dans l'historique Git) : tout compte « admin » qui l'a encore doit le changer.
const ANCIEN_DEFAUT = ['admin', '123'].join('');
const randomPassword = () => {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(16), (b) => chars[b % chars.length]).join('');
};

// First start on a server: the Hub's own database doesn't exist yet. Create
// it (and only it) through the server's default "postgres" database.
async function ensureDatabase() {
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    if (err.code !== '3D000') throw err; // 3D000 = database does not exist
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

async function migrate() {
  await ensureDatabase();
  const sql = readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
  console.log('Schema applied.');

  const { rows } = await pool.query('SELECT 1 FROM users WHERE is_admin LIMIT 1');
  if (!rows.length) {
    const fromEnv = String(process.env.ADMIN_INITIAL_PASSWORD || '').trim();
    const initial = fromEnv || randomPassword();
    const password_hash = await hashPassword(initial);
    const { rows: created } = await pool.query(
      `INSERT INTO users (full_name, username, password_hash, is_admin, must_change_password)
       VALUES ('Administrateur', $1, $2, TRUE, TRUE)
       ON CONFLICT (username) DO UPDATE SET is_admin = TRUE, active = TRUE
       RETURNING id`,
      [ADMIN_USERNAME, password_hash]
    );
    if (!fromEnv) {
      console.log('==================================================================');
      console.log(` Compte « ${ADMIN_USERNAME} » créé. Mot de passe temporaire (affiché UNE SEULE FOIS) :`);
      console.log(`   ${initial}`);
      console.log(' Connectez-vous avec : il vous sera demandé de le changer.');
      console.log('==================================================================');
    } else {
      console.log(`Compte « ${ADMIN_USERNAME} » créé avec ADMIN_INITIAL_PASSWORD (à changer à la première connexion).`);
    }
    // The admin gets every app, with the highest role in each.
    await pool.query(
      `INSERT INTO user_app_access (user_id, app_key, role)
       SELECT $1, key, roles[array_length(roles, 1)] FROM apps
       ON CONFLICT (user_id, app_key) DO NOTHING`,
      [created[0].id]
    );
  }

  // Rattrapage des installations existantes : si « admin » a encore l'ancien mot de passe par défaut (public dans Git),
  // il devra le changer à sa prochaine connexion, et ses sessions en cours sont coupées.
  const { rows: adm } = await pool.query('SELECT id, password_hash, must_change_password FROM users WHERE username = $1', [ADMIN_USERNAME]);
  if (adm[0] && !adm[0].must_change_password && await verifyPassword(ANCIEN_DEFAUT, adm[0].password_hash)) {
    await pool.query('UPDATE users SET must_change_password = TRUE, token_version = token_version + 1 WHERE id = $1', [adm[0].id]);
    console.log('ATTENTION : le compte « admin » avait encore l’ancien mot de passe par défaut. Changement obligatoire à la prochaine connexion.');
  }
  await pool.end();
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
