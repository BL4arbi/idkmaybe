// « Mes habilitations » : rapprochement par nom et prénom, chacun ne reçoit que SES documents. Base QHSE factice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { utiliserBase, personneDe, mesHabilitations, monDocument, formationsAJour, formationsDeLigne, estAJour, estPartie } from '../src/services/habilitations.js';

const personnes = [
  { id: 'p1', nom: 'BOUTOUIL', prenom: 'Larbi', poste: 'Apprenti', localisation: 'BE' },
  { id: 'p2', nom: 'LASLAA', prenom: 'Toufik', poste: 'Tech', localisation: 'Carvin' },
  { id: 'p3', nom: 'LASLAA', prenom: 'Mohamed', poste: 'Alternant', localisation: 'BE' },
];
const docs = [{ id: 'd1', personnel_id: 'p1', titre: 'CACES R489', nom_fichier: 'caces.pdf', type_mime: 'application/pdf', taille: 3, contenu: Buffer.from('abc'), created_at: '2026-01-01' },
  { id: 'd2', personnel_id: 'p2', titre: 'H0V', nom_fichier: 'h0v.pdf', type_mime: 'application/pdf', taille: 3, contenu: Buffer.from('xyz'), created_at: '2026-01-01' }];
const liens = [
  { personnel_id: 'p1', nom: 'SST', statut: 'termine', validite: '2027-05-01' },
  { personnel_id: 'p1', nom: 'SST', statut: 'termine', validite: '2025-01-01' },   // ancienne échéance : on garde la plus lointaine
  { personnel_id: 'p1', nom: 'CACES R489', statut: 'termine', validite: '2025-01-01' },   // expirée : jamais à jour
  { personnel_id: 'p1', nom: 'ATEX', statut: 'planifie', validite: '2030-01-01' },   // pas encore faite
  { personnel_id: 'p1', nom: 'EPI', statut: 'termine', validite: '' },   // terminée sans échéance : à jour
  { personnel_id: 'p2', nom: 'H0V', statut: 'termine', validite: '2028-01-01' },
];
utiliserBase({
  async query(sql, p = []) {
    if (/archived_at IS NOT NULL/.test(sql)) return [[{ id: 'p9', nom: 'CHEVALIER', prenom: 'Clément' }]];
    if (/FROM personnel WHERE archived_at/.test(sql)) return [personnes];
    if (/FROM personnel_document WHERE personnel_id = \? ORDER/.test(sql)) return [docs.filter((d) => d.personnel_id === p[0])];
    if (/FROM personnel_document WHERE id = \?/.test(sql)) return [docs.filter((d) => d.id === p[0] && d.personnel_id === p[1])];
    if (/SELECT fp\.personnel_id/.test(sql)) return [liens];
    if (/FROM formation f/.test(sql)) return [[{ id: 'f1', nom: 'SST', validite: '2027-01-01' }]];
    throw new Error('requête inattendue : ' + sql);
  },
});

test('rapprochement : ordre, casse et accents sans importance ; homonymes de nom de famille distingués', async () => {
  assert.equal((await personneDe('Larbi BOUTOUIL')).id, 'p1');
  assert.equal((await personneDe('boutouil larbi')).id, 'p1');
  assert.equal((await personneDe('Toufik Laslaa')).id, 'p2');
  assert.equal(await personneDe('Laslaa'), null);          // ambigu : jamais deviné
  assert.equal(await personneDe('Inconnu Personne'), null);
});

test('chacun ne voit que ses propres justificatifs', async () => {
  const r = await mesHabilitations('Larbi Boutouil');
  assert.deepEqual(r.docs.map((d) => d.id), ['d1']);
  assert.equal(r.person.lieu, 'BE');
  assert.equal(r.formations.length, 1);
  assert.deepEqual(await mesHabilitations('Personne Inconnue'), { person: null, docs: [], formations: [] });
});

test('un document d\'une autre personne est refusé (404)', async () => {
  assert.equal((await monDocument('Larbi Boutouil', 'd1')).nom_fichier, 'caces.pdf');
  await assert.rejects(() => monDocument('Larbi Boutouil', 'd2'), { status: 404 });
  await assert.rejects(() => monDocument('Inconnu Personne', 'd1'), { status: 404 });
});

test('planning : formations à jour par personne, rapprochement strict', async () => {
  const data = await formationsAJour('2026-12-04');
  assert.deepEqual(formationsDeLigne(data, 'BOUTOUIL Larbi'), ['EPI', 'SST']);
  assert.deepEqual(formationsDeLigne(data, 'Larbi Boutouil - HN1'), ['EPI', 'SST']);   // suffixe du planning ignoré
  assert.deepEqual(formationsDeLigne(data, 'LASLAA Toufik'), ['H0V']);
  assert.equal(formationsDeLigne(data, 'Chevalier Clément'), null);    // absent de QHSE : rien d'inventé
  assert.equal(estPartie(data, 'CHEVALIER Clément - N1'), true);       // fiche archivée : masqué du planning
  assert.equal(estPartie(data, 'BOUTOUIL Larbi'), false);
  assert.equal(estPartie(data, 'Inconnu Personne'), false);            // inconnu de QHSE : pas masqué
  assert.equal(formationsDeLigne(data, 'LASLAA'), null);               // ambigu : jamais deviné
});

test('estAJour', () => {
  assert.equal(estAJour({ statut: 'termine', validite: '2026-12-04' }, '2026-12-04'), true);
  assert.equal(estAJour({ statut: 'termine', validite: '2026-12-03' }, '2026-12-04'), false);
  assert.equal(estAJour({ statut: 'planifie', validite: '2030-01-01' }, '2026-12-04'), false);
  assert.equal(estAJour({ statut: 'termine', validite: '' }, '2026-12-04'), true);
});
