// Staff list for "booked for" pickers. The company already keeps its personnel in QHSE (MariaDB,
// table `personnel`): we only READ it (SELECT, archived people left out), nothing is copied or
// recreated here. Connection comes from QHSE_DB_* (optional). Without it, or if QHSE does not
// answer, we fall back to the Hub accounts (names only), so the picker is never empty.
import mysql from 'mysql2/promise';
import { hubUrl, tokenFrom } from '../auth.js';

const TTL = process.env.PERSONNEL_CACHE_MS !== undefined ? Number(process.env.PERSONNEL_CACHE_MS) : 5 * 60_000;
let cache = { until: 0, rows: null, source: null };
let qhsePool = null;

export const normNom = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[\s,-]+/).filter(Boolean).sort().join(' ');

export function qhseDb() {
  if (!process.env.QHSE_DB_HOST) return null;
  qhsePool ||= mysql.createPool({
    host: process.env.QHSE_DB_HOST,
    port: Number(process.env.QHSE_DB_PORT || 3306),
    user: process.env.QHSE_DB_USER,
    password: process.env.QHSE_DB_PASSWORD,
    database: process.env.QHSE_DB_NAME || 'qhse',
    connectionLimit: 2,
    connectTimeout: 5000,
  });
  return qhsePool;
}

async function fromQhse() {
  const p = qhseDb();
  if (!p) return null;
  const [rows] = await p.query('SELECT id, nom, prenom FROM personnel WHERE archived_at IS NULL ORDER BY nom, prenom');
  return rows.map((r) => ({ ref: `qhse:${r.id}`, nom: `${String(r.prenom || '').trim()} ${String(r.nom || '').trim()}`.trim() })).filter((r) => r.nom);
}

async function fromHub(req) {
  const r = await fetch(`${hubUrl()}/api/auth/annuaire`, { headers: { Authorization: `Bearer ${tokenFrom(req)}` }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()).map((u) => ({ ref: `hub:${u.id}`, nom: u.full_name }));
}

// -> { rows: [{ref, nom}], source: 'qhse' | 'hub' } or null when nothing answered.
export async function personnel(req) {
  if (cache.until > Date.now() && cache.rows) return cache;
  for (const [source, load] of [['qhse', fromQhse], ['hub', () => fromHub(req)]]) {
    try {
      const rows = await load();
      if (rows && rows.length) { cache = { until: Date.now() + TTL, rows, source }; return cache; }
    } catch (err) {
      console.warn(`Liste du personnel (${source}) indisponible : ${err.message}`);
    }
  }
  return null;
}
