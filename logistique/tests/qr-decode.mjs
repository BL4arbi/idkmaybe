// Decodes the QR image served by the server and checks the address it holds.
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { api, adminToken, makeUser, makeArticle, makeEmplacement, db } from './helpers.js';

const admin = await adminToken();
const mgr = await makeUser(admin, 'gestionnaire');
const art = await makeArticle(mgr.token);
const emp = await makeEmplacement(mgr.token);
for (const code of [art.code, emp.code]) {
  const png = PNG.sync.read((await api('GET', `/qr/${code}.png`, { token: mgr.token })).data);
  const res = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  assert.ok(res, `QR illisible pour ${code}`);
  assert.equal(res.data, `http://localhost:4200/q/${code}`);
  console.log(`✔ QR ${code} → ${res.data}`);
}
await db.end();
