import test from 'node:test';
import assert from 'node:assert/strict';
import { joursDe, semainesDe, semaineDu, checkSemaine, dureePlage, totauxJour, totauxSemaine, lignesValides } from '../src/services/pointage.js';

test('semaines ISO : dates dynamiques, jamais en dur', () => {
  const s4 = joursDe(2025, 4);
  assert.equal(s4[0].jour, '2025-01-20');
  assert.equal(s4[6].jour, '2025-01-26');
  assert.deepEqual(s4.map((j) => j.numero), [20, 21, 22, 23, 24, 25, 26]);
  assert.equal(joursDe(2026, 1)[0].jour, '2025-12-29', 'la semaine 1 de 2026 commence en décembre 2025');
  assert.equal(joursDe(2024, 1)[0].jour, '2024-01-01');
  assert.equal(semainesDe(2026), 53);
  assert.equal(semainesDe(2025), 52);
  assert.deepEqual(semaineDu('2025-01-22'), { annee: 2025, semaine: 4 });
  assert.deepEqual(semaineDu('2025-12-29'), { annee: 2026, semaine: 1 });
  assert.deepEqual(semaineDu('2027-01-01'), { annee: 2026, semaine: 53 });
  assert.throws(() => checkSemaine(2025, 53));
  assert.throws(() => checkSemaine(2025, 0));
  assert.deepEqual(checkSemaine('2026', '53'), { annee: 2026, semaine: 53 });
});

test('plage : durée, nuit 22h-6h, passage de minuit', () => {
  assert.deepEqual(dureePlage('08:00', '12:30'), { total: 4.5, nuit: 0 });
  assert.deepEqual(dureePlage('21:00', '00:00'), { total: 3, nuit: 2 });
  assert.deepEqual(dureePlage('20:00', '02:00'), { total: 6, nuit: 4 });
  assert.deepEqual(dureePlage('04:00', '08:00'), { total: 4, nuit: 2 });
  assert.equal(dureePlage('', ''), null);
  assert.throws(() => dureePlage('08:00', ''));
});

test('jour : exemple 1 du modèle (17h-20h + 21h-00h, 1 h de voyage -> voyage 1, jour 3, nuit 2)', () => {
  const t = totauxJour([{ debut: '17:00', fin: '20:00', h_voyage: 1 }, { debut: '21:00', fin: '00:00' }]);
  assert.deepEqual(t, { voyage: 1, jour: 3, nuit: 2, total: 6 });
});

test('jour : exemple 2 (8h-12h30 + 14h-17h30 = 8 h) et lundi du modèle (4,5 + 2,75)', () => {
  assert.equal(totauxJour([{ debut: '08:00', fin: '12:30' }, { debut: '14:00', fin: '17:30' }]).jour, 8);
  assert.equal(totauxJour([{ debut: '08:00', fin: '12:30' }, { debut: '14:00', fin: '16:45' }]).jour, 7.25);
});

test('voyage plus long que la journée refusé ; arrondi au quart d’heure', () => {
  assert.throws(() => totauxJour([{ debut: '08:00', fin: '09:00', h_voyage: 2 }]));
  assert.equal(totauxJour([{ debut: '08:00', fin: '08:08' }]).jour, 0.25, '8 min -> 0,25 h');
  assert.equal(totauxJour([{ debut: '08:00', fin: '08:07' }]).jour, 0, '7 min -> 0');
});

test('semaine du modèle : 35,75 h travaillées', () => {
  const j = joursDe(2025, 4);
  const l = (jour, plage, debut, fin) => ({ jour, plage, debut, fin });
  const lignes = lignesValides([
    l(j[0].jour, 1, '8:00', '12:30'), l(j[0].jour, 2, '14:00', '16:45'),
    l(j[1].jour, 1, '8:30', '12:30'), l(j[1].jour, 2, '13:45', '16:45'),
    l(j[2].jour, 1, '8:00', '12:30'), l(j[2].jour, 2, '14:00', '16:45'),
    l(j[3].jour, 1, '8:00', '12:30'), l(j[3].jour, 2, '14:00', '16:45'),
    l(j[4].jour, 1, '8:30', '12:30'), l(j[4].jour, 2, '14:00', '17:00'),
    l(j[5].jour, 1, '', ''),
  ], 2025, 4);
  assert.equal(totauxSemaine(lignes, 2025, 4).semaine.jour, 35.75);
});

test('lignes : jour hors semaine, plage en double, voyage au quart d’heure', () => {
  const j = joursDe(2025, 4)[0].jour;
  assert.throws(() => lignesValides([{ jour: '2025-02-03', plage: 1, debut: '08:00', fin: '09:00' }], 2025, 4));
  assert.throws(() => lignesValides([{ jour: j, plage: 1, debut: '08:00', fin: '09:00' }, { jour: j, plage: 1, debut: '10:00', fin: '11:00' }], 2025, 4));
  assert.throws(() => lignesValides([{ jour: j, plage: 3, debut: '08:00', fin: '09:00' }], 2025, 4));
  assert.throws(() => lignesValides([{ jour: j, plage: 1, debut: '08:00', fin: '12:00', h_voyage: '0,3' }], 2025, 4));
  assert.equal(lignesValides([{ jour: j, plage: 1, debut: '8:00', fin: '12:00', h_voyage: '0,5', affaire: ' TT ' }], 2025, 4)[0].affaire, 'TT');
});

import ExcelJS from 'exceljs';
import { fraisValides, montantsFrais } from '../src/services/pointage.js';
import { exportPointage, nomFichier } from '../src/services/pointage-export.js';

test('frais : validation, forfaits du modèle', () => {
  const j = joursDe(2025, 4);
  const f = fraisValides([{ jour: j[0].jour, pays: 'Suisse', repas: true, hotel: 'standard' }, { jour: j[1].jour }], 2025, 4);
  assert.equal(f.length, 1, 'un jour sans dépense n’est pas gardé');
  assert.deepEqual(montantsFrais(f[0]), { repas: 20.7, hotel: 55.1, divers: 0, total: 75.8 });
  assert.equal(montantsFrais({ hotel: 'paris', divers_montant: 12.5 }).total, 86.8);
  assert.equal(fraisValides(undefined, 2025, 4), undefined, 'frais non envoyés : on n’y touche pas');
  assert.throws(() => fraisValides([{ jour: '2025-02-03', repas: true }], 2025, 4));
  assert.throws(() => fraisValides([{ jour: j[0].jour, pays: 'Mars' }], 2025, 4));
  assert.throws(() => fraisValides([{ jour: j[0].jour, divers_montant: '-3' }], 2025, 4));
  assert.throws(() => fraisValides([{ jour: j[0].jour, repas: true }, { jour: j[0].jour, hotel: 'paris' }], 2025, 4));
});

test('export Excel : mêmes dates, heures et frais que l’écran', async () => {
  const j = joursDe(2025, 4);
  const lignes = [
    { jour: j[0].jour, plage: 1, debut: '17:00', fin: '20:00', h_voyage: 1, poste: 'Jour', vehicule: 'AR-008-LH', equipe: 'Maurice M', affaire: '21/01-005 ADF/ARCELOR DK' },
    { jour: j[0].jour, plage: 2, debut: '21:00', fin: '00:00', h_voyage: 0, poste: 'Nuit', vehicule: null, equipe: null, affaire: null },
    { jour: j[1].jour, plage: 1, debut: '08:00', fin: '12:30', h_voyage: 0, poste: 'Jour', vehicule: null, equipe: null, affaire: 'R&D' },
  ];
  const frais = fraisValides([{ jour: j[0].jour, pays: 'Autre', pays_autre: 'Belgique', repas: true, hotel: 'paris', divers_libelle: 'Péage', divers_montant: '12,5' }], 2025, 4);
  const buf = await exportPointage({ nom: 'Boutouil', annee: 2025, semaine: 4, statut: 'signe', signe_at: '2025-01-27T10:00:00Z', saisi_par_nom: null, lignes, frais });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['pointage_hebdomadaire', 'NOTE_DE_FRAIS']);
  const p = wb.getWorksheet('pointage_hebdomadaire');
  assert.equal(p.getCell('A1').value, 'POINTAGE HEBDOMADAIRE 2025');
  assert.equal(p.getCell('E4').value, 4);
  assert.equal(p.getCell('G4').value, '20/01/2025');
  assert.equal(p.getCell('I4').value, '26/01/2025');
  assert.equal(p.getCell('A8').value, 'LUNDI');
  assert.equal(p.getCell('B8').value, 20, 'le n° du jour suit la semaine (le modèle d’origine le décalait de 2 jours)');
  assert.equal(p.getCell('C8').value, 'De 17h00 à 20h00');
  assert.equal(p.getCell('D8').value, 1);
  assert.equal(p.getCell('E8').value, 3);
  assert.equal(p.getCell('F8').value, 2);
  assert.equal(p.getCell('G8').value, 'AR-008-LH · Maurice M');
  assert.equal(p.getCell('I10').value, 'R&D');
  assert.equal(p.getCell('E10').value, 4.5);
  assert.deepEqual(p.getCell('E22').value, { formula: 'SUM(E8:E21)' });
  assert.match(p.getCell('C24').value, /^Boutouil, le /);
  const n = wb.getWorksheet('NOTE_DE_FRAIS');
  assert.equal(n.getCell('A1').value, 'NOTE DE FRAIS HEBDOMADAIRE 2025', 'le titre suit l’année');
  assert.equal(n.getCell('D8').value, '21/01-005 ADF/ARCELOR DK');
  assert.equal(n.getCell('G8').value, 'Belgique');
  assert.equal(n.getCell('H8').value, 20.7);
  assert.equal(n.getCell('I8').value, 74.3);
  assert.equal(n.getCell('K8').value, 12.5);
  assert.deepEqual(n.getCell('I15').value, { formula: 'SUM(I8:I14)' });
  assert.equal(nomFichier({ annee: 2025, semaine: 4, nom: 'Jean-Éric Boutouil' }), 'pointage-2025-S04-Jean_Eric_Boutouil.xlsx');
});
