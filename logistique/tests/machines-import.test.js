import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { lireInventaire, modeleInventaire, looseNumber, etatDe } from '../src/services/machines-import.js';
import { toDate, chevauche, bilanTransport } from '../src/services/chantiers.js';

test('transport : poids des machines contre charge utile des véhicules', () => {
  const m = [{ designation: 'Pelle', poids_kg: 8200 }, { designation: 'Perceuse', poids_kg: 18.5 }];
  assert.equal(bilanTransport([], [{ plaque: 'A', charge_utile_kg: 1000 }]).statut, 'aucune_machine');
  assert.equal(bilanTransport(m, []).statut, 'sans_vehicule');
  const ok = bilanTransport(m, [{ plaque: 'AA-111-AA', charge_utile_kg: 9000 }]);
  assert.equal(ok.statut, 'ok');
  assert.equal(ok.marge_kg, 781.5);
  assert.equal(bilanTransport(m, [{ plaque: 'AA-111-AA', charge_utile_kg: 1200 }]).statut, 'depasse');
  assert.equal(bilanTransport(m, [{ plaque: 'A', charge_utile_kg: 1000 }, { plaque: 'B', charge_utile_kg: 8000 }]).capacite_kg, 9000, 'les charges s’additionnent');
  const inc = bilanTransport([{ designation: 'X', poids_kg: null }], [{ plaque: 'Z', charge_utile_kg: null }]);
  assert.ok(inc.incomplet);
  assert.deepEqual(inc.machines_sans_poids, ['X']);
});

test('nombres et états lus avec indulgence', () => {
  assert.equal(looseNumber('1 250,5 kg'), '1250.5');
  assert.equal(looseNumber('8200'), '8200');
  assert.equal(looseNumber('n/c'), null);
  assert.equal(etatDe('En panne'), 'hors_service');
  assert.equal(etatDe('Révision en cours'), 'en_maintenance');
  assert.equal(etatDe('OK'), 'disponible');
});

test('le classeur modèle est relu tel quel', async () => {
  const r = await lireInventaire(Buffer.from(await modeleInventaire()));
  assert.equal(r.lignes.length, 1);
  assert.deepEqual(r.lignes[0].data, {
    designation: 'Pelle 8 t', reference: 'KX080-12345', categorie: 'Levage', marque: 'Kubota', modele: 'KX080',
    lieu: 'Atelier A2', caracteristiques: 'Godet 600 mm', poids_kg: '8200', longueur_mm: '6100', largeur_mm: '2200', hauteur_mm: '2600', etat: 'disponible',
  });
});

test('inventaire libre : titres quelconques, ligne de titre décalée, lignes vides ignorées', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Inventaire 2025');
  ws.addRow(['INVENTAIRE MACHINES TACQUET']);
  ws.addRow([]);
  ws.addRow(['Machine', 'N° de série', 'Famille', 'Masse', 'Situation', 'Emplacement']);
  ws.addRow(['Perceuse magnétique', 'PM-12', 'Outillage', '18,5 kg', 'En maintenance', 'Étagère 3']);
  ws.addRow([]);
  ws.addRow(['Groupe électrogène', '', 'Énergie', 120, 'hors service', '']);
  const r = await lireInventaire(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.equal(r.lignes.length, 2);
  assert.equal(r.lignes[0].data.poids_kg, '18.5');
  assert.equal(r.lignes[0].data.etat, 'en_maintenance');
  assert.equal(r.lignes[0].data.reference, 'PM-12');
  assert.equal(r.lignes[1].data.etat, 'hors_service');
  assert.equal(r.lignes[1].ligne, 6);
});

test('fichier sans colonne désignation ou illisible : 400', async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('x').addRow(['a', 'b']);
  await assert.rejects(lireInventaire(Buffer.from(await wb.xlsx.writeBuffer())), (e) => e.status === 400);
  await assert.rejects(lireInventaire(Buffer.from('pas un xlsx')), (e) => e.status === 400);
});

test('dates et chevauchement (jours inclus)', () => {
  assert.equal(toDate('2026-03-05T10:00:00Z'), '2026-03-05');
  assert.equal(toDate(''), null);
  assert.throws(() => toDate('2026-02-30'));
  assert.throws(() => toDate('05/03/2026'));
  assert.ok(chevauche('2026-03-01', '2026-03-05', '2026-03-05', '2026-03-09'), 'un jour commun suffit');
  assert.ok(!chevauche('2026-03-01', '2026-03-04', '2026-03-05', '2026-03-09'));
});
