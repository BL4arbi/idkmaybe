// Confirmation des réservations de véhicules, rôle Achat (demandes de matière, commandes) et notifications.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, adminToken, makeUser, db, uid } from './helpers.js';

let admin, mgr, usr, usr2, buy, mat;
const inH = (h) => new Date(Date.now() + h * 3600000).toISOString();
const V = (token, m, u, body) => api(m, '/vehicules' + u, { token, body });
before(async () => {
  admin = await adminToken();
  mgr = await makeUser(admin, null, { access: { vehicules: 'gestionnaire', matiere: 'gestionnaire', stock: 'gestionnaire' } });
  usr = await makeUser(admin, null, { access: { vehicules: 'user', matiere: 'user', stock: 'user' } });
  usr2 = await makeUser(admin, null, { access: { vehicules: 'user' } });
  buy = await makeUser(admin, null, { access: { matiere: 'achat', stock: 'achat' } });
  mat = await makeUser(admin, null, { access: { matiere: 'user' } });
});
after(() => db.end());

const newVehicule = async () => (await V(mgr.token, 'POST', '', { plaque: `ZZ-${Math.floor(100 + Math.random() * 899)}-${uid().slice(0, 2).toUpperCase()}`, modele: 'Test', etat: 'disponible' })).data;

test('véhicules : la demande d’un utilisateur attend la confirmation et bloque déjà le créneau', async () => {
  const v = await newVehicule();
  const r1 = await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(24), fin: inH(30), affaire: 'A1' });
  assert.equal(r1.status, 201);
  assert.equal(r1.data.statut, 'en_attente');
  // le créneau est bloqué pour les autres, même en attente
  const clash = await V(usr2.token, 'POST', `/${v.id}/reservations`, { debut: inH(26), fin: inH(28) });
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, /demandé|réservé/i);
  // un gestionnaire réserve directement
  const direct = await V(mgr.token, 'POST', `/${v.id}/reservations`, { debut: inH(50), fin: inH(56) });
  assert.equal(direct.data.statut, 'active');
  assert.equal(direct.data.decide_par_nom, mgr.nom);
  // visible dans le planning, avec son statut
  const cal = (await V(usr2.token, 'GET', `/reservations?vehicule=${v.id}&du=${inH(0)}&au=${inH(100)}`)).data;
  assert.deepEqual(cal.map((x) => x.statut).sort(), ['active', 'en_attente']);
});

test('véhicules : seul un gestionnaire confirme ou refuse ; le refus exige une raison et libère le créneau', async () => {
  const v = await newVehicule();
  const r = (await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(24), fin: inH(30) })).data;
  assert.equal((await V(usr.token, 'POST', `/reservations/${r.id}/confirmer`)).status, 403, 'un utilisateur ne confirme pas');
  assert.equal((await V(usr.token, 'GET', '/reservations/a-confirmer')).status, 403);
  const queue = (await V(mgr.token, 'GET', '/reservations/a-confirmer')).data;
  assert.ok(queue.some((x) => x.id === r.id));
  assert.equal((await V(mgr.token, 'POST', `/reservations/${r.id}/refuser`, {})).status, 400, 'raison obligatoire');
  assert.equal((await V(mgr.token, 'POST', `/reservations/${r.id}/refuser`, { motif: 'Véhicule au garage' })).status, 200);
  assert.equal((await V(mgr.token, 'POST', `/reservations/${r.id}/confirmer`)).status, 409, 'déjà décidée');
  // le demandeur voit le refus et sa raison ; le créneau est libre
  const mine = (await V(usr.token, 'GET', `/reservations?moi=1&vehicule=${v.id}`)).data;
  assert.equal(mine[0].statut, 'refusee');
  assert.equal(mine[0].motif_refus, 'Véhicule au garage');
  assert.equal((await V(usr2.token, 'POST', `/${v.id}/reservations`, { debut: inH(25), fin: inH(27) })).status, 201);
  assert.equal((await V(usr.token, 'PATCH', `/reservations/${r.id}`, { affaire: 'x' })).status, 409, 'une demande refusée ne se modifie plus');
});

test('véhicules : confirmation, modification des dates (retour en attente) et annulation', async () => {
  const v = await newVehicule();
  const r = (await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(24), fin: inH(30) })).data;
  assert.equal((await V(mgr.token, 'POST', `/reservations/${r.id}/confirmer`)).status, 200);
  assert.equal((await V(mgr.token, 'GET', '/reservations/a-confirmer')).data.some((x) => x.id === r.id), false);
  // changer les dates d'une réservation confirmée la remet en attente
  const moved = await V(usr.token, 'PATCH', `/reservations/${r.id}`, { debut: inH(25), fin: inH(31) });
  assert.equal(moved.data.statut, 'en_attente');
  // un gestionnaire qui modifie ne repasse pas en attente
  assert.equal((await V(mgr.token, 'POST', `/reservations/${r.id}/confirmer`)).status, 200);
  const byMgr = await V(mgr.token, 'PATCH', `/reservations/${r.id}`, { debut: inH(26), fin: inH(32) });
  assert.equal(byMgr.data.statut, 'active');
  // le demandeur peut annuler sa demande en attente
  const w = (await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(60), fin: inH(66) })).data;
  assert.equal((await V(usr.token, 'POST', `/reservations/${w.id}/annuler`)).status, 200);
  assert.equal((await V(mgr.token, 'POST', `/reservations/${w.id}/confirmer`)).status, 409, 'annulée : plus confirmable');
});

test('rôle Achat : traite les demandes de matière avec délai et référence ; l’utilisateur voit la réponse', async () => {
  const d = (await api('POST', '/matiere/demandes', { token: usr.token, body: { libelle: `Laiton ${uid()}`, quantite: 3, unite: 'barre' } })).data;
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: usr.token, body: { action: 'valider' } })).status, 403, 'un utilisateur ne traite pas');
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: mat.token, body: { action: 'valider' } })).status, 403);
  // Achat voit toutes les demandes
  assert.ok((await api('GET', '/matiere/demandes', { token: buy.token })).data.some((x) => x.id === d.id));
  const four = (await api('POST', '/fournisseurs', { token: buy.token, body: { nom: `Fourn ${uid()}` } }));
  assert.equal(four.status, 201, 'Achat crée un fournisseur');
  const ok = await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: buy.token, body: { action: 'commander', fournisseur_id: four.data.id, date_attendue: '2031-03-15', reference: 'BC-778', reponse: 'Livraison en début de semaine' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.statut, 'commandee');
  assert.equal(ok.data.date_attendue, '2031-03-15');
  assert.equal(ok.data.reference, 'BC-778');
  const seen = (await api('GET', '/matiere/demandes', { token: usr.token })).data.find((x) => x.id === d.id);
  assert.equal(seen.date_attendue, '2031-03-15');
  assert.equal(seen.reponse, 'Livraison en début de semaine');
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: buy.token, body: { action: 'commander', date_attendue: '2031-03-16' } })).status, 409, 'déjà commandée');
  const d2 = (await api('POST', '/matiere/demandes', { token: usr.token, body: { libelle: `Alu ${uid()}`, quantite: 1 } })).data;
  assert.equal((await api('POST', `/matiere/demandes/${d2.id}/traiter`, { token: buy.token, body: { action: 'refuser' } })).status, 400, 'raison du refus obligatoire');
  assert.equal((await api('POST', `/matiere/demandes/${d2.id}/traiter`, { token: buy.token, body: { action: 'commander', date_attendue: 'demain' } })).status, 400, 'date invalide');
});

test('rôle Achat : commandes fournisseurs du Stock ouvertes à Achat, pas à l’utilisateur', async () => {
  const f = (await api('POST', '/fournisseurs', { token: buy.token, body: { nom: `Cmd ${uid()}` } })).data;
  assert.equal((await api('POST', '/commandes', { token: usr.token, body: { fournisseur_id: f.id } })).status, 403);
  const c = await api('POST', '/commandes', { token: buy.token, body: { fournisseur_id: f.id, date_attendue: '2031-04-01' } });
  assert.equal(c.status, 201);
  assert.equal((await api('PATCH', `/commandes/${c.data.commande?.id ?? c.data.id}`, { token: buy.token, body: { reference: 'CMD-1', date_attendue: '2031-04-02', version: (c.data.commande ?? c.data).version } })).status, 200);
  // l'accès Achat ne donne pas les droits de gestionnaire sur les articles
  assert.equal((await api('POST', '/articles', { token: buy.token, body: { nom: `Art ${uid()}`, unite: 'pièce' } })).status, 403);
});

test('notifications : à confirmer / à traiter pour les responsables, réponse pour les demandeurs', async () => {
  const v = await newVehicule();
  const r = (await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(24), fin: inH(30) })).data;
  const d = (await api('POST', '/matiere/demandes', { token: usr.token, body: { libelle: `Cuivre ${uid()}`, quantite: 2 } })).data;
  const find = (data, cle) => data.items.filter((i) => i.cle === cle);
  // gestionnaire : la réservation à confirmer apparaît
  const nm = (await api('GET', '/notifications', { token: mgr.token })).data;
  assert.ok(find(nm, 'resa_a_confirmer')[0].nombre >= 1);
  assert.ok(nm.a_traiter >= 1);
  // Achat : les demandes de matière, pas les réservations de véhicules
  const nb = (await api('GET', '/notifications', { token: buy.token })).data;
  assert.ok(find(nb, 'demandes_a_traiter')[0].nombre >= 1);
  assert.equal(find(nb, 'resa_a_confirmer').length, 0);
  // le demandeur voit son attente
  const nu = (await api('GET', '/notifications', { token: usr.token })).data;
  assert.ok(find(nu, 'ma_resa_attente').length >= 1);
  assert.ok(find(nu, 'ma_demande_attente').length >= 1);
  assert.equal(find(nu, 'resa_a_confirmer').length, 0, 'un utilisateur n’a pas la file du gestionnaire');
  // après décision : confirmée / refusée / commandée avec délai
  await V(mgr.token, 'POST', `/reservations/${r.id}/refuser`, { motif: 'Pas de permis valide' });
  await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: buy.token, body: { action: 'commander', date_attendue: '2031-05-20' } });
  const after = (await api('GET', '/notifications', { token: usr.token })).data;
  const refus = find(after, 'ma_resa_refusee').find((i) => i.lignes.some((l) => l.includes('Pas de permis valide')));
  assert.ok(refus, 'la raison du refus est notifiée');
  const cmd = find(after, 'ma_demande_commandee').find((i) => i.lignes.some((l) => l.includes('20/05')));
  assert.ok(cmd, 'le délai de livraison est notifié');
  // quelqu'un sans accès n'a rien ; sans connexion : refusé
  const none = await makeUser(admin, null, { access: {} });
  assert.equal((await api('GET', '/notifications', { token: none.token })).data.total, 0);
  assert.equal((await api('GET', '/notifications')).status, 401);
  const me = (await api('GET', '/notifications', { token: buy.token })).data;
  assert.deepEqual(me.apps, ['stock', 'matiere'].filter((k) => k === 'stock' || k === 'matiere').sort((a, b) => me.apps.indexOf(a) - me.apps.indexOf(b)));
  assert.equal(me.nom, buy.nom, 'le nom sert à l’accueil téléphone');
});

test('la croix ferme une réponse (refus de véhicule, demande de matière) pour la personne seulement', async () => {
  const v = await newVehicule();
  const r = (await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(24), fin: inH(30) })).data;
  await V(mgr.token, 'POST', `/reservations/${r.id}/refuser`, { motif: 'Essai' });
  const refus = (token) => api('GET', '/notifications', { token }).then((x) => x.data.items.filter((i) => i.vu === `resa:${r.id}:refusee`));
  assert.equal((await refus(usr.token)).length, 1);
  assert.equal((await V(usr.token, 'GET', `/reservations?moi=1&vehicule=${v.id}`)).data.some((x) => x.statut === 'refusee'), true);
  assert.equal((await api('POST', '/notifications/vu', { token: usr.token, body: { cle: 'n’importe quoi' } })).status, 400);
  assert.equal((await api('POST', '/notifications/vu', { token: usr.token, body: { cle: `resa:${r.id}:refusee` } })).status, 200);
  assert.equal((await api('POST', '/notifications/vu', { token: usr.token, body: { cle: `resa:${r.id}:refusee` } })).status, 200, 'sans effet la deuxième fois');
  assert.equal((await refus(usr.token)).length, 0, 'plus dans les notifications');
  assert.equal((await V(usr.token, 'GET', `/reservations?moi=1&vehicule=${v.id}`)).data.some((x) => x.statut === 'refusee'), false, 'plus dans « Vos demandes »');
  assert.equal((await api('POST', '/notifications/vu', { body: { cle: 'resa:1:refusee' } })).status, 401);
  // les demandes de matière aussi
  const d = (await api('POST', '/matiere/demandes', { token: usr.token, body: { libelle: `Zinc ${uid()}`, quantite: 1 } })).data;
  await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: buy.token, body: { action: 'refuser', reponse: 'Hors budget' } });
  const has = async () => (await api('GET', '/notifications', { token: usr.token })).data.items.some((i) => i.vu === `demande:${d.id}:refusee`);
  assert.equal(await has(), true);
  await api('POST', '/notifications/vu', { token: usr.token, body: { cle: `demande:${d.id}:refusee` } });
  assert.equal(await has(), false);
  // la fermeture d'un utilisateur ne touche pas celle des autres
  assert.equal((await api('GET', '/notifications', { token: usr2.token })).data.items.some((i) => i.vu === `resa:${r.id}:refusee`), false);
});

test('rappel à J-2 : la personne et les gestionnaires sont prévenus ; « remis » retire l’alerte, la croix du rappel seulement pour soi', async () => {
  const v = await newVehicule();
  const proche = (await V(usr.token, 'POST', `/${v.id}/reservations`, { debut: inH(30), fin: inH(36), affaire: 'A9' })).data;
  const loin = (await V(usr.token, 'POST', `/${(await newVehicule()).id}/reservations`, { debut: inH(100), fin: inH(106) })).data;
  await V(mgr.token, 'POST', `/reservations/${proche.id}/confirmer`, {});
  await V(mgr.token, 'POST', `/reservations/${loin.id}/confirmer`, {});
  const get = async (t) => (await api('GET', '/notifications', { token: t })).data.items;
  // la personne : un rappel pour la réservation proche, aucun pour celle dans 4 jours
  const mien = (await get(usr.token)).filter((i) => i.cle === 'rappel_ma_resa');
  assert.equal(mien.length, 1);
  assert.equal(mien[0].vu, `resa:${proche.id}:rappel`);
  // le gestionnaire : « véhicule réservé par … », avec la personne
  const g = (await get(mgr.token)).filter((i) => i.cle === 'rappel_resa_gestion' && i.vu === `resa:${proche.id}:remis`);
  assert.equal(g.length, 1);
  assert.match(g[0].titre, new RegExp(usr.nom));
  // un utilisateur ne peut pas dire « remis » ; la croix de son rappel ne touche que lui
  assert.equal((await api('POST', '/notifications/vu', { token: usr.token, body: { cle: `resa:${proche.id}:remis` } })).status, 403);
  assert.equal((await api('POST', '/notifications/vu', { token: usr.token, body: { cle: `resa:${proche.id}:rappel` } })).status, 200);
  assert.equal((await get(usr.token)).filter((i) => i.cle === 'rappel_ma_resa').length, 0);
  assert.equal((await get(mgr.token)).filter((i) => i.vu === `resa:${proche.id}:remis`).length, 1);
  // « véhicule remis » par un gestionnaire : disparaît
  assert.equal((await api('POST', '/notifications/vu', { token: mgr.token, body: { cle: `resa:${proche.id}:remis` } })).status, 200);
  assert.equal((await get(mgr.token)).filter((i) => i.vu === `resa:${proche.id}:remis`).length, 0);
});
