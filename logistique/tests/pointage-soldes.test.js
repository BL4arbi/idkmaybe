import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { joursDe, lignesValides, totauxSemaine } from '../src/services/pointage.js';
import { absencesValides, modeleValide, appliquerModele, versModele, heuresSemaine, calculCompteurs } from '../src/services/pointage-soldes.js';
import { exportPointage, exportAnnee } from '../src/services/pointage-export.js';

const J = joursDe(2025, 4);   // du 2025-01-20 au 2025-01-26

test('absences : validation (jour dans la semaine, type, durée, pas de doublon, pas d’heures un jour d’absence complet)', () => {
  assert.equal(absencesValides(undefined, 2025, 4), undefined, 'non envoyé = on ne touche à rien');
  assert.deepEqual(absencesValides([{ jour: J[0].jour, type: 'cp', duree: 1 }], 2025, 4), [{ jour: J[0].jour, type: 'cp', duree: 1 }]);
  assert.throws(() => absencesValides([{ jour: '2025-02-03', type: 'cp', duree: 1 }], 2025, 4), /pas dans la semaine/);
  assert.throws(() => absencesValides([{ jour: J[0].jour, type: 'vacances', duree: 1 }], 2025, 4), /inconnu/);
  assert.throws(() => absencesValides([{ jour: J[0].jour, type: 'cp', duree: 2 }], 2025, 4), /demi-journée/);
  assert.throws(() => absencesValides([{ jour: J[0].jour, type: 'cp', duree: 1 }, { jour: J[0].jour, type: 'recup', duree: 0.5 }], 2025, 4), /double/);
  const heures = [{ jour: J[0].jour, plage: 1, debut: '08:00', fin: '12:00' }];
  assert.throws(() => absencesValides([{ jour: J[0].jour, type: 'cp', duree: 1 }], 2025, 4, heures), /journée d’absence/);
  assert.equal(absencesValides([{ jour: J[0].jour, type: 'cp', duree: 0.5 }], 2025, 4, heures).length, 1, 'une demi-journée peut côtoyer des heures');
});

test('semaine type : enregistrement, application à une autre semaine, retour depuis une semaine saisie', () => {
  const m = modeleValide('  Atelier ', [
    { dow: 0, plage: 1, debut: '8:00', fin: '12:00', affaire: 'Atelier' }, { dow: 0, plage: 2, debut: '13:00', fin: '17:00', affaire: 'Atelier' },
    { dow: 4, plage: 1, debut: '08:00', fin: '12:00' },
  ]);
  assert.equal(m.nom, 'Atelier');
  assert.deepEqual(m.lignes.map((l) => [l.dow, l.plage, l.debut, l.fin]), [[0, 1, '08:00', '12:00'], [0, 2, '13:00', '17:00'], [4, 1, '08:00', '12:00']]);
  // appliquée à la semaine 4 de 2025 : le lundi de CETTE semaine, pas de dates en dur
  const l = appliquerModele(m.lignes, 2025, 4);
  assert.equal(l[0].jour, '2025-01-20');
  assert.equal(l[2].jour, '2025-01-24');
  assert.equal(appliquerModele(m.lignes, 2026, 1)[0].jour, '2025-12-29');
  // les lignes datées passent la validation d'une vraie feuille
  assert.equal(totauxSemaine(lignesValides(l, 2025, 4), 2025, 4).semaine.jour, 12);
  // retour : lignes datées -> semaine type
  const retour = versModele(lignesValides(l, 2025, 4), 2025, 4);
  assert.deepEqual(retour.map((x) => x.dow), [0, 0, 4]);
  assert.throws(() => modeleValide('', m.lignes), /nom/);
  assert.throws(() => modeleValide('Vide', []), /vide/);
  assert.throws(() => modeleValide('X', [{ dow: 7, plage: 1, debut: '08:00', fin: '09:00' }]), /invalide/);
  assert.throws(() => modeleValide('X', [{ dow: 1, plage: 1, debut: '08:00', fin: '' }]), /début et une heure de fin/);
});

test('heures supplémentaires : au-delà du contrat, seuil réduit par les absences', () => {
  assert.deepEqual(heuresSemaine(35, [], 35), { travaille: 35, seuil: 35, hs: 0 });
  assert.equal(heuresSemaine(38.5, [], 35).hs, 3.5);
  assert.equal(heuresSemaine(30, [], 35).hs, 0, 'moins que le contrat : pas d’heure sup, pas de dette');
  // un jour de CP = 7 h de moins au seuil : 32 h travaillées sur 4 jours -> 4 h sup
  assert.deepEqual(heuresSemaine(32, [{ type: 'cp', duree: 1 }], 35), { travaille: 32, seuil: 28, hs: 4 });
  assert.equal(heuresSemaine(28, [{ type: 'cp', duree: 1 }], 35).hs, 0);
  assert.equal(heuresSemaine(35, [{ type: 'recup', duree: 0.5 }], 35).hs, 3.5);
  assert.equal(heuresSemaine(40, [], 39).hs, 1, 'contrat à 39 h');
});

test('compteurs : CP acquis / pris, heures sup, récupération prise, report d’année en année', () => {
  const feuilles = [
    { annee: 2025, semaine: 10, total: 39, absences: [] },                                   // +4 h
    { annee: 2025, semaine: 11, total: 36, absences: [{ type: 'cp', duree: 1 }] },           // seuil 28 -> +8 h, 1 j CP
    { annee: 2025, semaine: 20, total: 28, absences: [{ type: 'recup', duree: 1 }] },        // seuil 28 -> 0 h sup, 1 j de récup = 7 h
    { annee: 2025, semaine: 30, total: 35, absences: [{ type: 'cp', duree: 0.5 }, { type: 'maladie', duree: 1 }] },
  ];
  const c = calculCompteurs({ heuresHebdo: 35, feuilles, soldes: { 2025: { cp_acquis: 25, recup_initial: 2 } }, annee: 2025 });
  assert.deepEqual(c.cp, { acquis: 25, pris: 1.5, solde: 23.5 });
  assert.equal(c.recup.initial, 2);
  assert.equal(c.recup.hs, 12 + 0 + 0 + heuresSemaine(35, [{ type: 'cp', duree: 0.5 }, { type: 'maladie', duree: 1 }], 35).hs);
  assert.equal(c.recup.pris, 7);
  assert.equal(c.recup.solde, c.recup.initial + c.recup.hs - 7);
  assert.equal(c.recup.solde_jours, Math.round(c.recup.solde / 7 * 100) / 100);
  assert.equal(c.absences.maladie, 1);
  // année suivante sans report saisi : reprend le solde de fin 2025
  const c26 = calculCompteurs({ heuresHebdo: 35, feuilles, soldes: { 2025: { cp_acquis: 25, recup_initial: 2 } }, annee: 2026 });
  assert.equal(c26.recup.initial, c.recup.solde);
  assert.equal(c26.recup.report_auto, true);
  assert.deepEqual(c26.cp, { acquis: 0, pris: 0, solde: 0 }, 'les CP ne se reportent pas tout seuls : la gestion saisit les droits');
  // report saisi par la gestion : il remplace le calcul
  const c26b = calculCompteurs({ heuresHebdo: 35, feuilles, soldes: { 2026: { cp_acquis: 30, recup_initial: 10 } }, annee: 2026 });
  assert.equal(c26b.recup.initial, 10);
  assert.equal(c26b.recup.report_auto, false);
  assert.equal(c26b.cp.solde, 30);
  // personne sans rien : tout à zéro, contrat par défaut
  const vide = calculCompteurs({ feuilles: [], soldes: {}, annee: 2026 });
  assert.equal(vide.heures_hebdo, 35);
  assert.equal(vide.recup.solde, 0);
  // une année passée n'est pas polluée par les suivantes
  const c24 = calculCompteurs({ heuresHebdo: 35, feuilles, soldes: {}, annee: 2024 });
  assert.equal(c24.recup.hs, 0);
});

test('Excel : une absence apparaît dans la feuille de la semaine ; récapitulatif annuel avec totaux et compteurs', async () => {
  const f = { nom: 'Test Salarié', annee: 2025, semaine: 4, statut: 'signe', signe_at: '2025-01-27T10:00:00Z', saisi_par_nom: null,
    lignes: [{ jour: J[1].jour, plage: 1, debut: '08:00', fin: '12:00', h_voyage: 0 }], frais: [],
    absences: [{ jour: J[0].jour, type: 'cp', duree: 1 }, { jour: J[1].jour, type: 'recup', duree: 0.5 }] };
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await exportPointage(f));
  const ws = wb.getWorksheet('pointage_hebdomadaire');
  assert.equal(ws.getCell('C8').value, 'Congé payé', 'lundi : congé payé');
  assert.equal(ws.getCell('C10').value, 'De 8h00 à 12h00');
  assert.match(String(ws.getCell('C11').value), /Récupération \(½ journée\)/, 'mardi, 2e plage : demi-journée de récup');

  const feuilles = [
    { semaine: 4, du: '2025-01-20', au: '2025-01-26', statut: 'saisi', totaux: { voyage: 0, jour: 30, nuit: 2, total: 32 }, heures_sup: 4, absences: [{ type: 'cp', duree: 1 }], frais_total: 20.7 },
    { semaine: 5, du: '2025-01-27', au: '2025-02-02', statut: 'brouillon', totaux: { voyage: 1, jour: 30, nuit: 0, total: 31 }, heures_sup: null, absences: [], frais_total: 0 },
  ];
  const compteurs = calculCompteurs({ heuresHebdo: 35, feuilles: [{ annee: 2025, semaine: 4, total: 32, absences: [{ type: 'cp', duree: 1 }] }], soldes: { 2025: { cp_acquis: 25 } }, annee: 2025 });
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(await exportAnnee({ nom: 'Test Salarié', annee: 2025, feuilles, compteurs }));
  const y = wb2.getWorksheet('pointage_2025');
  assert.equal(y.getCell('A1').value, 'RÉCAPITULATIF DU POINTAGE 2025');
  assert.equal(y.getCell('A6').value, 4);
  assert.equal(y.getCell('D7').value, 'Brouillon');
  assert.equal(y.getCell('J6').value, 1, '1 jour de CP');
  assert.equal(y.getCell('E8').value.formula, 'SUM(E6:E7)', 'totaux en formules');
  assert.match(String(y.getCell('C11').value), /acquis 25 j · pris 1 j · solde 24 j/);
});

test('correction par la gestion : le résumé dit ce qui a changé', async () => {
  const { resumeCorrection } = await import('../src/services/pointage-soldes.js');
  const l = (debut, fin, extra = {}) => ({ jour: J[0].jour, plage: 1, debut, fin, h_voyage: 0, ...extra });
  const base = { lignes: [l('08:00', '12:00')], absences: [], frais: [] };
  assert.equal(resumeCorrection(base, base, 2025, 4), 'aucun changement de contenu');
  assert.equal(resumeCorrection(base, { ...base, lignes: [l('08:00', '13:30')] }, 2025, 4), 'heures de jour 4 → 5,5');
  assert.equal(resumeCorrection(base, { ...base, lignes: [l('08:00', '12:00', { affaire: '26/05-0389' })] }, 2025, 4), 'horaires ou détails modifiés');
  assert.match(resumeCorrection(base, { ...base, lignes: [l('21:00', '23:00')] }, 2025, 4), /heures de jour 4 → 1 · heures de nuit 0 → 1$/);
  assert.match(resumeCorrection(base, { ...base, absences: [{ jour: J[1].jour, type: 'cp', duree: 1 }], frais: [{ jour: J[0].jour, repas: true }] }, 2025, 4), /absences modifiées · note de frais modifiée/);
});
