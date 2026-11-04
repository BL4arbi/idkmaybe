import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, adminToken, makeUser, makeEmplacement, makeArticle, db, uid } from './helpers.js';
import { checkConsistency } from '../src/services/stock.js';

let admin, manager, worker, emp1;

before(async () => {
  admin = await adminToken();
  manager = await makeUser(admin, 'gestionnaire');
  worker = await makeUser(admin, 'user');
  emp1 = await makeEmplacement(manager.token, `Armoire cmd ${uid()}`);
});
after(() => db.end());

const stockOf = async (code) => (await api('GET', `/articles/${code}`, { token: worker.token })).data;
const get = async (code) => (await api('GET', `/commandes/${code}`, { token: worker.token })).data;
const post = (user, url, body = {}) => api('POST', url, { token: user.token, body });

test('commandes : générer depuis « à commander », envoyer, réceptionner en deux fois, le stock suit', async () => {
  const f = (await api('POST', '/fournisseurs', { token: manager.token, body: { nom: `Fourn ${uid()}`, email: 'f@ex.fr' } })).data;
  const a = await makeArticle(manager.token, { nom: `Huile ${uid()}`, seuil_alerte: 5, quantite_commande: 20, quantite_initiale: 2, emplacement_defaut_id: emp1.id, fournisseur_id: f.id });
  const sans = await makeArticle(manager.token, { nom: `Sans four ${uid()}`, seuil_alerte: 5, quantite_initiale: 1, emplacement_defaut_id: emp1.id });
  assert.equal((await stockOf(a.code)).article.a_commander, true);

  assert.equal((await post(worker, '/commandes/generer')).status, 403);
  const g = (await post(manager, '/commandes/generer')).data;
  assert.ok(g.sans_fournisseur.some((x) => x.code === sans.code), 'article sans fournisseur signalé');
  const liste = (await api('GET', `/commandes?fournisseur=${f.id}`, { token: worker.token })).data;
  assert.equal(liste.length, 1);
  assert.equal(liste[0].statut, 'brouillon');
  let c = await get(liste[0].code);
  assert.equal(c.lignes.length, 1);
  assert.equal(c.lignes[0].quantite_commandee, 20, 'quantité habituelle reprise');
  const g2 = (await post(manager, '/commandes/generer')).data;
  assert.equal((await api('GET', `/commandes?fournisseur=${f.id}`, { token: worker.token })).data.length, 1);
  assert.equal(g2.ajoutes, 0, 'une 2e génération ne duplique rien');

  const cid = c.commande.id;
  const lid = c.lignes[0].id;
  assert.equal((await api('PATCH', `/commandes/${cid}/lignes/${lid}`, { token: manager.token, body: { quantite: '24', version: c.commande.version } })).status, 200);
  const stale = await api('PATCH', `/commandes/${cid}/lignes/${lid}`, { token: manager.token, body: { quantite: '30', version: c.commande.version } });
  assert.equal(stale.status, 409, 'version périmée refusée');
  const pdf = await api('GET', `/commandes/${c.commande.code}/bon.pdf`, { token: manager.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  const tot = await post(manager, `/commandes/${cid}/reception`, { lignes: [{ ligne_id: lid, quantite: 1, dest: emp1.id }] });
  assert.equal(tot.data.erreurs.length, 1, 'pas de réception avant l’envoi');
  const sent = await post(manager, `/commandes/${cid}/envoyer`);
  assert.equal(sent.data.commande.statut, 'envoyee');
  assert.equal((await post(manager, `/commandes/${cid}/envoyer`)).status, 409);

  const apres = (await stockOf(a.code)).article;
  assert.equal(apres.en_commande, 24);
  assert.equal(apres.a_commander, false, 'commandé : plus à commander');
  assert.equal(apres.stock_bas, true);
  const ac = (await api('GET', '/a-commander', { token: worker.token })).data;
  assert.ok(!ac.groupes.some((gr) => gr.articles.some((x) => x.code === a.code)));
  assert.ok(ac.deja_commandes.some((x) => x.code === a.code && x.en_commande === 24));
  const att = (await api('GET', `/commandes/en-attente/${a.code}`, { token: worker.token })).data;
  assert.equal(att[0].quantite_commandee, 24);

  const cl1 = randomUUID();
  const r1 = await post(worker, `/commandes/${cid}/reception`, { lignes: [{ ligne_id: lid, quantite: 10, dest: emp1.id, client_id: cl1 }] });
  assert.equal(r1.data.erreurs.length, 0);
  assert.equal(r1.data.commande.statut, 'partielle');
  await post(worker, `/commandes/${cid}/reception`, { lignes: [{ ligne_id: lid, quantite: 10, dest: emp1.id, client_id: cl1 }] });
  assert.equal((await stockOf(a.code)).total, 12, '2 + 10, pas 22 (même client_id)');
  assert.equal((await stockOf(a.code)).article.en_commande, 14);
  const r2 = await post(manager, `/commandes/${cid}/reception`, { lignes: [{ ligne_id: lid, quantite: 14, dest: emp1.id }] });
  assert.equal(r2.data.commande.statut, 'recue');
  assert.equal((await stockOf(a.code)).total, 26);
  assert.equal(r2.data.receptions.length, 2);
  assert.equal((await stockOf(a.code)).article.en_commande, 0);

  const mvt = r2.data.receptions[0];
  const fix = await post(manager, '/mouvements', { type: 'correction', corrige_id: mvt.id });
  assert.equal(fix.status, 201);
  assert.equal((await stockOf(a.code)).total, 12, 'correction : le stock revient');
  const back = await get(c.commande.code);
  assert.equal(back.commande.statut, 'partielle');
  assert.equal(back.lignes[0].quantite_recue, 10);
  const clo = await post(manager, `/commandes/${cid}/clore`, { motif: 'reliquat annulé' });
  assert.equal(clo.data.commande.statut, 'recue');
  const hist = (await api('GET', `/commandes/${c.commande.code}/historique`, { token: worker.token })).data;
  assert.ok(hist.some((h) => h.action === 'envoi') && hist.some((h) => h.action === 'cloture'));
  assert.equal((await post(manager, `/commandes/${cid}/annuler`)).status, 409);
});

test('commandes : réceptions simultanées sans écrasement, annulation, commande vide', async () => {
  const f = (await api('POST', '/fournisseurs', { token: manager.token, body: { nom: `Conc ${uid()}` } })).data;
  const a = await makeArticle(manager.token, { nom: `Vis ${uid()}`, emplacement_defaut_id: emp1.id, fournisseur_id: f.id });
  const mk = await post(manager, '/commandes', { fournisseur_id: f.id, lignes: [{ article_id: a.id, quantite: 60 }] });
  assert.equal(mk.status, 201);
  const c = mk.data;
  assert.equal((await post(manager, `/commandes/${c.commande.id}/envoyer`)).status, 200);
  const res = await Promise.all(Array.from({ length: 6 }, () => post(worker, `/commandes/${c.commande.id}/reception`,
    { lignes: [{ ligne_id: c.lignes[0].id, quantite: 10, dest: emp1.id, client_id: randomUUID() }] })));
  assert.ok(res.every((r) => r.status === 200));
  const fin = await get(c.commande.code);
  assert.equal(fin.lignes[0].quantite_recue, 60, 'les 6 réceptions sont toutes comptées');
  assert.equal((await stockOf(a.code)).total, 60);
  assert.equal(fin.commande.statut, 'recue');
  const trop = await post(worker, `/commandes/${c.commande.id}/reception`, { lignes: [{ ligne_id: c.lignes[0].id, quantite: 10, dest: emp1.id, client_id: randomUUID() }] });
  assert.equal(trop.data.erreurs.length, 1, 'commande soldée : une réception de plus est refusée');
  assert.equal((await stockOf(a.code)).total, 60);
  const b = (await post(manager, '/commandes', { fournisseur_id: f.id })).data;
  assert.equal((await post(manager, `/commandes/${b.commande.id}/envoyer`)).status, 400);
  assert.equal((await post(manager, `/commandes/${b.commande.id}/annuler`)).data.commande.statut, 'annulee');
  assert.equal((await api('PATCH', `/commandes/${b.commande.id}`, { token: manager.token, body: { commentaire: 'x' } })).status, 409);
  assert.deepEqual(await checkConsistency(db), []);
});
