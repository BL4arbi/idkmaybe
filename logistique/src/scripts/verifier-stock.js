// Recompute every quantity from the journal and compare with stock_actuel.
//   docker exec tacquet-logistique npm run verifier-stock
import { pool } from '../db/pool.js';
import { checkConsistency } from '../services/stock.js';

const diffs = await checkConsistency();
if (!diffs.length) {
  console.log('OK : le stock correspond exactement au journal des mouvements.');
} else {
  console.error(`${diffs.length} écart(s) entre le journal et le stock :`);
  console.table(diffs);
  process.exitCode = 1;
}
await pool.end();
