import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { api, adminToken, makeUser, makeEmplacement, makeArticle, db, uid } from './helpers.js';

let admin, mgr, usr, emp;
before(async () => {
  admin = await adminToken();
  mgr = await makeUser(admin, 'gestionnaire', { access: { stock: 'gestionnaire', vehicules: 'gestionnaire' } });
  usr = await makeUser(admin, 'user', { access: { stock: 'user', vehicules: 'user' } });
  emp = await makeEmplacement(mgr.token, `Armoire ${uid()}`);
});
after(() => db.end());

const readXlsx = async (data) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(data); return wb; };
const rowsOf = (ws) => { const out = []; ws.eachRow((r, n) => { if (n > 1) out.push(r.values.slice(1)); }); return out; };

test('export Excel des véhicules : parc avec alertes, utilisations, réservations ; gestionnaire seulement', async () => {
  const plaque = `EX-${Math.floor(Math.random() * 900 + 100)}-KL`;
  const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const v = (await api('POST', '/vehicules', { token: mgr.token, body: { plaque, modele: 'EXPORT TEST', date_controle_technique: yesterday, kilometrage: 100 } })).data;
  await api('POST', `/vehicules/${v.id}/prise`, { token: usr.token, body: { km_debut: 120 } });
  await api('POST', `/vehicules/${v.id}/retour`, { token: usr.token, body: { km_fin: 150 } });
  await api('POST', `/vehicules/${v.id}/reservations`, { token: usr.token, body: { debut: new Date(Date.now() + 86400000).toISOString(), fin: new Date(Date.now() + 2 * 86400000).toISOString() } });

  assert.equal((await api('GET', '/vehicules/export.xlsx', { token: usr.token })).status, 403);
  const r = await api('GET', '/vehicules/export.xlsx', { token: mgr.token });
  assert.equal(r.status, 200);
  const wb = await readXlsx(r.data);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Parc', 'Utilisations', 'Réservations']);
  const parc = rowsOf(wb.getWorksheet('Parc')).find((x) => x[1] === plaque);
  assert.ok(parc, 'le véhicule est dans l’export');
  assert.equal(parc[2], 'EXPORT TEST');
  assert.equal(parc[6], 150, 'kilométrage à jour');
  assert.equal(parc[8], usr.nom, 'dernier utilisateur');
  assert.ok(parc.includes('EN RETARD'), 'le contrôle technique dépassé est signalé');
  const use = rowsOf(wb.getWorksheet('Utilisations')).find((x) => x[0] === plaque);
  assert.equal(use[1], usr.nom);
  assert.equal(use[6], 30, '150 − 120 = 30 km');
  assert.ok(rowsOf(wb.getWorksheet('Réservations')).some((x) => x[0] === plaque && x[6] === 'en attente'));
});

test('export Excel des commandes : commandes et lignes avec le reçu et le reste ; gestionnaire seulement', async () => {
  const f = (await api('POST', '/fournisseurs', { token: mgr.token, body: { nom: `ExpF ${uid()}` } })).data;
  const a = await makeArticle(mgr.token, { nom: `ExpA ${uid()}`, unite: 'L', emplacement_defaut_id: emp.id, fournisseur_id: f.id });
  const c = (await api('POST', '/commandes', { token: mgr.token, body: { fournisseur_id: f.id, lignes: [{ article_id: a.id, quantite: 10 }] } })).data;
  await api('POST', `/commandes/${c.commande.id}/envoyer`, { token: mgr.token, body: {} });
  await api('POST', `/commandes/${c.commande.id}/reception`, { token: mgr.token, body: { lignes: [{ ligne_id: c.lignes[0].id, quantite: 4, dest: emp.id }] } });

  assert.equal((await api('GET', '/commandes/export.xlsx', { token: usr.token })).status, 403);
  const r = await api('GET', '/commandes/export.xlsx', { token: mgr.token });
  assert.equal(r.status, 200);
  const wb = await readXlsx(r.data);
  const cmd = rowsOf(wb.getWorksheet('Commandes')).find((x) => x[0] === c.commande.code);
  assert.equal(cmd[1], f.nom);
  assert.equal(cmd[2], 'Reçue en partie');
  assert.equal(cmd[10], 10);
  assert.equal(cmd[11], 4);
  assert.equal(cmd[5], mgr.nom, 'créée par');
  const ligne = rowsOf(wb.getWorksheet('Lignes')).find((x) => x[0] === c.commande.code);
  assert.equal(ligne[4], a.nom);
  assert.equal(ligne[6], 10);
  assert.equal(ligne[7], 4);
  assert.equal(ligne[8], 6, 'reste à recevoir');
});
