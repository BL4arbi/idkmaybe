import pg from 'pg';
import 'dotenv/config';

// Quantities are NUMERIC (litres, metres): return them as numbers, not strings.
pg.types.setTypeParser(1082, (v) => v); // DATE stays 'AAAA-MM-JJ' (no time-zone shift)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 20 });
