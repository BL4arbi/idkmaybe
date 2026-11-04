import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { api, adminToken, makeUser, db, uid } from './helpers.js';

const OCTET = { 'Content-Type': 'application/octet-stream' };
let admin, mgr, u1, u2, u3, u4, outsider;
const plateN = () => `${'ABCDEFGH'[Math.floor(Math.random() * 8)]}${'ABCDEFGH'[Math.floor(Math.random() * 8)]}-${String(Math.floor(Math.random() * 900) + 100)}-${'JKLMNPQR'[Math.floor(Math.random() * 8)]}${'JKLMNPQR'[Math.floor(Math.random() * 8)]}`;
const dayOffset = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();

before(async () => {
  admin = await adminToken();
  mgr = await makeUser(admin, null, { access: { vehicules: 'gestionnaire' } });
  [u1, u2, u3, u4] = await Promise.all([1, 2, 3, 4].map(() => makeUser(admin, null, { access: { vehicules: 'user' } })));
  outsider = await makeUser(admin, 'user'); // a le Stock mais pas les véhicules
});
after(() => db.end());

const V = (token, method, url, body) => api(method, '/vehicules' + url, { token, body });
const newVeh = async (extra = {}) => (await V(mgr.token, 'POST', '', { plaque: plateN(), modele: 'BERLINGO', ...extra })).data;

test('accès et parc : rôles, plaque normalisée, doublon refusé, rappels réservés au gestionnaire', async () => {
  assert.equal((await V(outsider.token, 'GET', '')).status, 403);
  assert.equal((await V(u1.token, 'POST', '', { plaque: 'AA-111-BB' })).status, 403);
  const p = plateN().replace(/-/g, ' ').toLowerCase();
  const v = (await V(mgr.token, 'POST', '', { plaque: p, modele: 'MERCEDES VITO', attribution: 'Agence du nord', date_controle_technique: dayOffset(-1), date_controle_pollution: dayOffset(10), kilometrage: '42 000' })).data;
  assert.match(v.plaque, /^[A-Z]{2}-\d{3}-[A-Z]{2}$/);
  assert.match(v.code, /^V\d{5}$/);
  assert.equal(v.kilometrage, 42000);
  assert.equal((await V(mgr.token, 'POST', '', { plaque: v.plaque })).status, 409);
  assert.equal((await V(mgr.token, 'POST', '', { plaque: '' })).status, 400);
  assert.equal((await V(mgr.token, 'POST', '', { plaque: plateN(), date_controle_technique: '2026-13-45' })).status, 400);
  const asMgr = (await V(mgr.token, 'GET', '')).data.find((x) => x.id === v.id);
  const asUser = (await V(u1.token, 'GET', '')).data.find((x) => x.id === v.id);
  assert.equal(asMgr.echeances.find((e) => e.type === 'controle_technique').niveau, 'retard');
  assert.equal(asMgr.echeances.find((e) => e.type === 'pollution').niveau, 'bientot');
  assert.equal(asUser.echeances, undefined, 'les rappels ne sont pas pour l’utilisateur simple');
  const al = await V(mgr.token, 'GET', '/alertes');
  assert.equal(al.status, 200);
  assert.ok(al.data.items.some((i) => i.code === v.code && i.type === 'controle_technique' && i.niveau === 'retard'));
  assert.ok(al.data.items.some((i) => i.code === v.code && i.type === 'pollution' && i.jours === 10));
  assert.ok(al.data.retard >= 1 && al.data.bientot >= 1);
  assert.equal((await V(u1.token, 'GET', '/alertes')).status, 403, 'rappels : gestionnaire uniquement');
});

test('modification : version, historique, état', async () => {
  const v = await newVeh();
  const a = await V(mgr.token, 'PATCH', `/${v.id}`, { attribution: 'Henri', version: v.version });
  assert.equal(a.status, 200);
  assert.equal((await V(mgr.token, 'PATCH', `/${v.id}`, { attribution: 'Autre', version: v.version })).status, 409);
  const h = (await V(mgr.token, 'GET', `/${v.code}/historique`)).data;
  assert.equal(h[0].changements.attribution.vers, 'Henri');
  assert.equal(h[0].user_nom, mgr.nom);
  assert.equal((await V(u1.token, 'PATCH', `/${v.id}`, { attribution: 'x' })).status, 403);
});

test('prise / retour : kilométrage, dernier utilisateur, oubli de retour, droits', async () => {
  const v = await newVeh({ kilometrage: 1000 });
  const a = await V(u1.token, 'POST', `/${v.id}/prise`, { km_debut: 1005, affaire: '24-05-0339', source: 'telephone' });
  assert.equal(a.status, 201);
  let f = (await V(u2.token, 'GET', `/${v.code}`)).data;
  assert.equal(f.vehicule.en_cours.user_nom, u1.nom);
  assert.equal(f.vehicule.kilometrage, 1005);
  const b = await V(u2.token, 'POST', `/${v.id}/prise`, {});
  assert.equal(b.status, 409);
  assert.equal(b.data.code, 'DEJA_PRIS');
  assert.match(b.data.error, new RegExp(u1.nom));
  assert.equal((await V(u1.token, 'POST', `/${v.id}/prise`, {})).status, 409, 'on ne le reprend pas soi-même');
  assert.equal((await V(u2.token, 'POST', `/${v.id}/retour`, { km_fin: 1100 })).status, 403, 'seul celui qui l’a pris le rend');
  assert.equal((await V(u1.token, 'POST', `/${v.id}/retour`, {})).status, 400, 'km obligatoire au retour');
  assert.equal((await V(u1.token, 'POST', `/${v.id}/retour`, { km_fin: 1000 })).status, 400, 'retour < départ refusé');
  const r = await V(u1.token, 'POST', `/${v.id}/retour`, { km_fin: 1060, commentaire: 'RAS' });
  assert.equal(r.status, 200);
  assert.equal(r.data.km_fin, 1060);
  assert.equal((await V(u1.token, 'POST', `/${v.id}/retour`, { km_fin: 1070 })).status, 409, 'déjà rendu');
  f = (await V(u2.token, 'GET', `/${v.code}`)).data;
  assert.equal(f.vehicule.en_cours, null);
  assert.equal(f.vehicule.dernier_usage.user_nom, u1.nom, 'dernière personne à l’avoir utilisé');
  assert.equal(f.vehicule.kilometrage, 1060);
  assert.equal((await V(u2.token, 'POST', `/${v.id}/prise`, { km_debut: 900 })).status, 400, 'compteur en arrière refusé');

  // Oubli de retour : u3 prend, u4 confirme qu'il est revenu et le prend.
  await V(u3.token, 'POST', `/${v.id}/prise`, { km_debut: 1070 });
  const forced = await V(u4.token, 'POST', `/${v.id}/prise`, { km_debut: 1090, forcer: true });
  assert.equal(forced.status, 201);
  f = (await V(u4.token, 'GET', `/${v.code}`)).data;
  const closed = f.usages.find((x) => x.user_nom === u3.nom);
  assert.equal(closed.cloture_par_nom, u4.nom);
  assert.ok(closed.fin);
  assert.equal(f.vehicule.en_cours.user_nom, u4.nom);
  // Le gestionnaire peut rendre pour quelqu'un.
  assert.equal((await V(mgr.token, 'POST', `/${v.id}/retour`, { km_fin: 1100 })).status, 200);
  // Indisponible : pas de prise.
  await V(mgr.token, 'PATCH', `/${v.id}`, { etat: 'en_maintenance' });
  assert.equal((await V(u1.token, 'POST', `/${v.id}/prise`, {})).status, 409);
});

test('prises simultanées : une seule sortie en cours, jamais deux', async () => {
  const v = await newVeh();
  const res = await Promise.all([u1, u2, u3, u4].map((u) => V(u.token, 'POST', `/${v.id}/prise`, {})));
  assert.equal(res.filter((r) => r.status === 201).length, 1);
  assert.equal(res.filter((r) => r.status === 409).length, 3);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM vehicule_usages WHERE vehicule_id = $1 AND fin IS NULL', [v.id]);
  assert.equal(rows[0].n, 1);
});

test('planning : réservation, conflit refusé avec le nom, droits, simultanéité, avertissement à la prise', async () => {
  const v = await newVeh();
  const mk = (u, from, to, extra = {}) => V(u.token, 'POST', `/${v.id}/reservations`, { debut: inHours(from), fin: inHours(to), affaire: 'A1', ...extra });
  const r1 = await mk(u1, 24, 30);
  assert.equal(r1.status, 201);
  const clash = await mk(u2, 26, 34);
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, new RegExp(u1.nom));
  assert.equal((await mk(u2, 30, 36)).status, 201, 'bout à bout : accepté');
  assert.equal((await mk(u2, 40, 39)).status, 400, 'fin avant début');
  assert.equal((await mk(u2, -30, -20)).status, 400, 'période passée');
  // Pour quelqu'un d'autre : gestionnaire seulement.
  const pour = await mk(mgr, 50, 52, { pour: 'Sylvain Test' });
  assert.equal(pour.data.user_nom, 'Sylvain Test');
  assert.equal((await mk(u3, 60, 62, { pour: 'Quelqu’un' })).data.user_nom, u3.nom, 'un utilisateur ne réserve que pour lui');

  // Droits de modification / annulation.
  assert.equal((await V(u3.token, 'POST', `/reservations/${r1.data.id}/annuler`)).status, 403);
  assert.equal((await V(u1.token, 'PATCH', `/reservations/${r1.data.id}`, { debut: inHours(24), fin: inHours(31), version: r1.data.version })).status, 409, 'chevauche celle de u2');
  const ok = await V(u1.token, 'PATCH', `/reservations/${r1.data.id}`, { debut: inHours(25), fin: inHours(29), version: r1.data.version });
  assert.equal(ok.status, 200);
  assert.equal((await V(u1.token, 'PATCH', `/reservations/${r1.data.id}`, { affaire: 'x', version: r1.data.version })).status, 409, 'version périmée');
  assert.equal((await V(mgr.token, 'POST', `/reservations/${r1.data.id}/annuler`)).status, 200, 'le gestionnaire peut annuler');
  assert.equal((await mk(u3, 25, 29)).status, 201, 'créneau libéré');

  // Lecture du calendrier.
  const cal = (await V(u4.token, 'GET', `/reservations?du=${inHours(0)}&au=${inHours(100)}&vehicule=${v.id}`)).data;
  assert.ok(cal.length >= 4 && cal.every((x) => x.vehicule_id === v.id));
  assert.equal((await V(u1.token, 'GET', `/reservations?moi=1&vehicule=${v.id}`)).data.every((x) => x.user_nom === u1.nom), true);

  // Même créneau demandé par 4 personnes en même temps : un seul gagnant.
  const w = await newVeh();
  const slot = { debut: inHours(100), fin: inHours(110) };
  const race = await Promise.all([u1, u2, u3, u4].map((u) => V(u.token, 'POST', `/${w.id}/reservations`, slot)));
  assert.equal(race.filter((r) => r.status === 201).length, 1);
  assert.equal(race.filter((r) => r.status === 409).length, 3);

  // Prise pendant la réservation de quelqu'un d'autre : avertissement, puis on peut forcer.
  const x = await newVeh();
  const now = await V(u1.token, 'POST', `/${x.id}/reservations`, { debut: new Date(Date.now() + 60000).toISOString(), fin: inHours(3) });
  assert.equal(now.status, 201);
  const warn = await V(u2.token, 'POST', `/${x.id}/prise`, {});
  assert.equal(warn.status, 409);
  assert.equal(warn.data.code, 'RESERVE');
  assert.equal((await V(u1.token, 'POST', `/${x.id}/prise`, {})).status, 201, 'le titulaire de la réservation peut le prendre');
  // Maintenance : pas de réservation.
  const m = await newVeh({ etat: 'hors_service' });
  assert.equal((await V(u1.token, 'POST', `/${m.id}/reservations`, { debut: inHours(5), fin: inHours(6) })).status, 409);
});

async function sheet(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Feuil1');
  ws.addRow(['#', 'N° d\'immatriculation', 'N° d\'immatriculation', 'Modèle', 'Modèle', 'Attribution', 'Attribution', 'Date du prochain contrôle pollution', 'Date du prochain contrôle pollution', 'Date du prochain contrôle technique', 'Date du prochain contrôle technique']);
  rows.forEach((r, i) => ws.addRow([i + 1, r[0], r[0], r[1], r[1], r[2], r[2], r[3], r[3], r[4], r[4]]));
  ws.addRow([99, null, null, null, null, null, null, null, null, null, null]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('import Excel : colonnes du listing, plaques normalisées, dates, doublons ignorés, mise à jour optionnelle', async () => {
  const p1 = plateN();
  const p2 = plateN();
  const buf = await sheet([[p1.replace(/-/g, ' '), 'PEUGEOT EXPERT', 'Henri', new Date('2027-09-08T00:00:00Z'), new Date('2027-10-01T00:00:00Z')], [p2, 'MERCEDES VITO', 'Agence du nord', null, null]]);
  assert.equal((await api('POST', '/vehicules/import', { token: u1.token, raw: buf, headers: OCTET })).status, 403);
  const r = await api('POST', '/vehicules/import', { token: mgr.token, raw: buf, headers: OCTET });
  assert.equal(r.status, 200);
  assert.equal(r.data.crees, 2);
  assert.deepEqual(r.data.erreurs, []);
  const list = (await V(mgr.token, 'GET', '')).data;
  const a = list.find((x) => x.plaque === p1);
  assert.equal(a.modele, 'PEUGEOT EXPERT');
  assert.equal(a.attribution, 'Henri');
  assert.equal(String(a.date_controle_pollution).slice(0, 10), '2027-09-08');
  assert.equal(String(a.date_controle_technique).slice(0, 10), '2027-10-01');
  const b = list.find((x) => x.plaque === p2);
  assert.equal(b.date_controle_technique, null);
  assert.equal(b.echeances.find((e) => e.type === 'controle_technique').niveau, 'inconnue');
  // 2e import : tout est ignoré ; avec maj=1 les dates sont mises à jour sans toucher au reste.
  const again = await api('POST', '/vehicules/import', { token: mgr.token, raw: buf, headers: OCTET });
  assert.equal(again.data.crees, 0);
  assert.equal(again.data.ignores, 2);
  const buf2 = await sheet([[p1, 'PEUGEOT EXPERT', 'Henri', new Date('2028-01-01T00:00:00Z'), new Date('2028-02-02T00:00:00Z')]]);
  const maj = await api('POST', '/vehicules/import?maj=1', { token: mgr.token, raw: buf2, headers: OCTET });
  assert.equal(maj.data.mis_a_jour, 1);
  const after = (await V(mgr.token, 'GET', '')).data.find((x) => x.plaque === p1);
  assert.equal(String(after.date_controle_technique).slice(0, 10), '2028-02-02');
  assert.equal((await api('POST', '/vehicules/import', { token: mgr.token, raw: Buffer.from('pas un excel'), headers: OCTET })).status, 400);
});

test('étiquettes et QR des véhicules', async () => {
  const v = await newVeh();
  const pdf = await api('GET', `/vehicules/etiquettes.pdf?codes=${v.code}&format=a4_8&copies=2`, { token: mgr.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  assert.equal((await api('GET', `/vehicules/etiquettes.pdf?codes=${v.code}`, { token: u1.token })).status, 403);
  assert.equal((await api('GET', '/vehicules/etiquettes.pdf?codes=C00001', { token: mgr.token })).status, 400);
  const qr = await api('GET', `/vehicules/qr/${v.code}.png`, { token: u1.token });
  assert.equal(qr.status, 200);
  assert.equal(qr.data.subarray(1, 4).toString(), 'PNG');
  const q = await fetch(`${process.env.TEST_LOG_URL || 'http://localhost:4200'}/q/${v.code}`, { redirect: 'manual' });
  assert.equal(q.status, 302);
  assert.equal(q.headers.get('location'), `/m/vehicule/${v.code}`);
});

test('réservation pour un collègue choisi dans la liste du personnel', async () => {
  const lst = (await api('GET', '/vehicules/personnel', { token: u1.token })).data;
  assert.ok(Array.isArray(lst.personnel) && lst.personnel.length > 0, 'liste du personnel disponible (Hub en secours)');
  const me = lst.personnel.find((p) => p.nom === u1.nom);
  const other = lst.personnel.find((p) => p.nom !== u1.nom);
  assert.ok(me && other);
  const v = (await api('POST', '/vehicules', { token: mgr.token, body: { plaque: `PR-${Math.floor(Math.random() * 900 + 100)}-ZZ`, modele: 'PERSONNEL' } })).data;
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
  const r = await api('POST', `/vehicules/${v.id}/reservations`, { token: u1.token, body: { debut: day(1), fin: day(2), pour_ref: other.ref } });
  assert.equal(r.status, 201);
  assert.equal(r.data.user_nom, other.nom);
  assert.equal(r.data.user_id, null);
  assert.equal(r.data.created_by_nom, u1.nom, 'on sait qui a saisi');
  const self = await api('POST', `/vehicules/${v.id}/reservations`, { token: u1.token, body: { debut: day(3), fin: day(4), pour_ref: me.ref } });
  assert.equal(self.data.user_id, u1.id);
  assert.equal((await api('POST', `/vehicules/${v.id}/reservations`, { token: u1.token, body: { debut: day(5), fin: day(6), pour_ref: 'qhse:inconnu' } })).status, 400);
});
