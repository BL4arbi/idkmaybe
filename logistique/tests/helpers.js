// Integration tests run against the LOCAL stack (docker-compose.local.yml):
//   docker compose -f docker-compose.local.yml up -d --build
//   cd logistique && npm test
// Never against 192.168.0.134. Real Hub (accounts, roles) + real logistics server.

import pg from 'pg';

export const HUB = process.env.TEST_HUB_URL || 'http://localhost:4100';
export const LOG = process.env.TEST_LOG_URL || 'http://localhost:4200';
const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres:localtest@localhost:5543/tacquet_logistique';

if (/192\.168\.0\.134/.test(HUB + LOG + DB)) throw new Error('Tests refused: they must never run against the server.');

export const db = new pg.Pool({ connectionString: DB, max: 5 });
export const uid = () => Math.random().toString(36).slice(2, 8);

export async function call(base, method, url, { token, body, raw, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload = raw;
  if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}
export const hub = (m, u, o) => call(HUB, m, u, o);
export const api = (m, u, o) => call(LOG, m, '/api' + u, o);

// Le compte « admin » de la pile locale : son mot de passe initial est celui de ADMIN_INITIAL_PASSWORD (variable donnée au Hub de test,
// reprise ici en TEST_ADMIN_PASSWORD). Il doit être changé à la première connexion : on le fait une fois, puis on utilise le nouveau.
export async function adminToken() {
  const initial = process.env.TEST_ADMIN_PASSWORD;
  if (!initial) throw new Error('Définissez TEST_ADMIN_PASSWORD (le mot de passe initial du compte admin de la pile locale).');
  const changed = initial + '-Tests42';
  let r = await hub('POST', '/api/auth/login', { body: { identifier: 'admin', password: changed } });
  if (r.status !== 200) {
    r = await hub('POST', '/api/auth/login', { body: { identifier: 'admin', password: initial } });
    if (r.status !== 200) throw new Error('Hub admin login failed: is the local stack running? ' + JSON.stringify(r.data));
    const done = await hub('POST', '/api/auth/change-password', { token: r.data.token, body: { current_password: initial, new_password: changed } });
    if (done.status !== 200) throw new Error('Hub admin password change failed: ' + JSON.stringify(done.data));
    r = await hub('POST', '/api/auth/login', { body: { identifier: 'admin', password: changed } });
  }
  const token = r.data.token;
  // The admin gets the Stock app (what an administrator does in the Hub).
  await hub('PUT', `/api/admin/users/${r.data.user.id}/access`, { token, body: { access: { stock: 'gestionnaire' } } });
  return token;
}

// A real Hub account with the given Stock role (null = no access to the app).
export async function makeUser(admin, role, { changePassword = true, access } = {}) {
  const email = `test-${uid()}@tacquet-industries.fr`;
  const created = await hub('POST', '/api/admin/users', { token: admin, body: { full_name: `Test ${role || 'sans accès'} ${uid()}`, company_email: email, password: 'Temp1234' } });
  if (created.status !== 201) throw new Error('create user: ' + JSON.stringify(created.data));
  const { user } = created.data;
  if (role || access) await hub('PUT', `/api/admin/users/${user.id}/access`, { token: admin, body: { access: access || { stock: role } } });
  const login = await hub('POST', '/api/auth/login', { body: { identifier: email, password: 'Temp1234' } });
  let token = login.data.token;
  if (changePassword) {
    await hub('POST', '/api/auth/change-password', { token, body: { current_password: 'Temp1234', new_password: 'Final-12345' } });
    token = (await hub('POST', '/api/auth/login', { body: { identifier: email, password: 'Final-12345' } })).data.token;
  }
  return { id: user.id, email, token, nom: user.full_name };
}

export async function makeEmplacement(token, nom = `Emp ${uid()}`, parent_id) {
  const r = await api('POST', '/emplacements', { token, body: { nom, parent_id } });
  if (r.status !== 201) throw new Error('emplacement: ' + JSON.stringify(r.data));
  return r.data;
}

export async function makeArticle(token, extra = {}) {
  const r = await api('POST', '/articles', { token, body: { nom: `Article ${uid()}`, unite: 'pièce', ...extra } });
  if (r.status !== 201) throw new Error('article: ' + JSON.stringify(r.data));
  return r.data;
}
