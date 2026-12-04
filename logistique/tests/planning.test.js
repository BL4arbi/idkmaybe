// Lecture du planning Excel : dates refaites depuis « SEMAINE n » + jour, rapprochement des noms. Sans réseau ni fichier réel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyser, jetons, lignesDe, isoDe, sansVehicule } from '../src/services/planning.js';

const cell = (v, f = false) => ({ v, f });
// Semaine 1 de 2026 commence un jeudi, semaine 2 un lundi ; 4 colonnes par jour (nuit, matin, après-midi, nuit).
function feuille() {
  const rows = new Map();
  const r = (n) => { if (!rows.has(n)) rows.set(n, new Map()); return rows.get(n); };
  r(1).set(5, cell('SEMAINE 1')); r(2).set(5, cell('JEUDI'));
  r(1).set(21, cell('SEMAINE 2')); r(2).set(21, cell('LUNDI')); r(2).set(25, cell('MARDI'));
  r(1).set(60, cell('SEMAINE 1 / 2027')); r(2).set(60, cell('LUNDI'));
  r(5).set(1, cell('BE')); r(5).set(2, cell('BOUTOUIL')); r(5).set(3, cell('Larbi (apprenti) - N1'));
  r(5).set(6, cell('BUREAU')); r(5).set(22, cell('CP')); r(5).set(23, cell('ATELIER')); r(5).set(21, cell('25/12-0832')); r(5).set(25, cell('CHANTIER X'));
  r(6).set(1, cell('METRO')); r(6).set(2, cell('LEWANDOWSKI')); r(6).set(3, cell('', true));
  r(7).set(2, cell('LEWANDOWSKI')); r(7).set(3, cell('Kevin - N1'));
  return rows;
}

test('dates refaites depuis le numéro de semaine et le jour', () => {
  const { lignes } = analyser(feuille(), 2026);
  const l = lignes[0];
  assert.equal(l.nom, 'BOUTOUIL Larbi (apprenti) - N1');
  assert.deepEqual(l.jours['2026-01-01'], { m: 'BUREAU', a: '', plein: false, n: [], cm: null, ca: null, nc: [] });          // jeudi de la semaine 1
  assert.equal(l.jours['2026-01-05'].m, 'CP');                                    // lundi de la semaine 2
  assert.equal(l.jours['2026-01-05'].a, 'ATELIER');
  assert.deepEqual(l.jours['2026-01-05'].n, ['25/12-0832']);                       // colonne « nuit » = référence
  assert.equal(l.jours['2026-01-06'].n[0], 'CHANTIER X');
});

test('case fusionnée sur matin + après-midi = journée complète, sinon deux cases', () => {
  const rows = feuille();
  // lundi 5 janvier : une seule case fusionnée (col. 22 et 23) ; la note de la colonne nuit reste une remarque
  rows.get(5).delete(23);
  const { lignes } = analyser(rows, 2026, new Map([[5, [[22, 23]]]]));
  assert.deepEqual(lignes[0].jours['2026-01-05'], { m: 'CP', a: '', plein: true, n: ['25/12-0832'], cm: null, ca: null, nc: [null] });
  // sans fusion : deux cases, l'après-midi est vide
  assert.deepEqual(analyser(rows, 2026).lignes[0].jours['2026-01-05'], { m: 'CP', a: '', plein: false, n: ['25/12-0832'], cm: null, ca: null, nc: [null] });
});

test('prénom illisible : ligne marquée incomplète', () => {
  const { lignes } = analyser(feuille(), 2026);
  assert.equal(lignes[1].incomplet, true);
  assert.equal(lignes[2].incomplet, false);
});

test('rapprochement des noms : ordre, accents, suffixes', () => {
  assert.deepEqual([...jetons('BOUTOUIL Larbi (apprenti) - N1')].sort(), ['BOUTOUIL', 'LARBI']);
  assert.deepEqual([...jetons('Jean-François THERON - N2')].sort(), ['FRANCOIS', 'JEAN', 'THERON']);
  const { lignes } = analyser(feuille(), 2026);
  assert.equal(lignesDe(lignes, 'Larbi BOUTOUIL').length, 1);
  assert.equal(lignesDe(lignes, 'boutouil larbi').length, 1);
  assert.equal(lignesDe(lignes, 'Paul MARTIN').length, 0);
  // deux LEWANDOWSKI : la ligne complète l'emporte sur la ligne dont le prénom est illisible
  assert.deepEqual(lignesDe(lignes, 'Kevin Lewandowski').map((x) => x.nom), ['LEWANDOWSKI Kevin - N1']);
});

test('semaine ISO d’un jour', () => {
  assert.deepEqual(isoDe('2026-01-01'), { annee: 2026, semaine: 1 });
  assert.deepEqual(isoDe('2026-12-31'), { annee: 2026, semaine: 53 });
  assert.deepEqual(isoDe('2027-01-03'), { annee: 2026, semaine: 53 });
});

test('préremplissage du pointage depuis le planning : codes, chantiers, absences, demi-journées', async () => {
  const { prefillSemaine } = await import('../src/services/planning.js');
  const ligne = { jours: {
    '2026-12-01': { m: 'ATELIER', a: '', plein: true, n: [] },
    '2026-12-02': { m: 'TELETRAVAIL', a: '', plein: true, n: [] },
    '2026-12-03': { m: 'LATESYS / ORANO', a: '', plein: true, n: ['26/10-0715'] },
    '2026-12-04': { m: 'RECUP', a: 'BUREAU', plein: false, n: [] },
    '2026-12-05': { m: 'CP', a: '', plein: true, n: ['STAGE'] },
    '2026-12-06': { m: 'INDISPONIBLE', a: '', plein: true, n: [] },
  } };
  const r = prefillSemaine(ligne, ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'], ['TT', 'Atelier', 'Bureau']);
  assert.equal(r['2026-11-30'], undefined);
  assert.deepEqual(r['2026-12-01'], { absence: null, plage1: 'Atelier', plage2: 'Atelier' });
  assert.equal(r['2026-12-02'].plage1, 'TT');
  assert.equal(r['2026-12-03'].plage1, '26/10-0715 LATESYS / ORANO');
  assert.deepEqual(r['2026-12-04'], { absence: 'recup:0.5', plage1: '', plage2: 'Bureau' });
  assert.deepEqual(r['2026-12-05'], { absence: 'cp:1', plage1: '', plage2: '' });
  assert.equal(r['2026-12-06'], undefined, 'INDISPONIBLE (week-end) ne propose rien');
});

test('les lignes à partir de « ED WELDING » (sous-traitants, machines, légende) sont ignorées', () => {
  const rows = feuille();
  rows.set(8, new Map([[2, cell('ED WELDING')]]));
  rows.set(9, new Map([[2, cell('MACHINES')], [6, cell('SITE + MACHINES')]]));
  const { lignes } = analyser(rows, 2026);
  assert.deepEqual(lignes.map((l) => l.nom.split(' ')[0]), ['BOUTOUIL', 'LEWANDOWSKI', 'LEWANDOWSKI']);
});

test('couleurs de remplissage : argb, thème avec teinte, blanc ignoré', async () => {
  const { couleurDe } = await import('../src/services/planning.js');
  const plein = (fgColor) => ({ type: 'pattern', pattern: 'solid', fgColor });
  assert.equal(couleurDe(plein({ argb: 'FF92D050' })), '#92d050');
  assert.equal(couleurDe(plein({ argb: 'FFFFFFFF' })), null);
  assert.equal(couleurDe({ type: 'pattern', pattern: 'none' }), null);
  const pal = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4'];
  assert.equal(couleurDe(plein({ theme: 4 }), pal), '#4472c4');
  assert.equal(couleurDe(plein({ theme: 0, tint: -0.0499893185216834 }), pal), '#f2f2f2');   // le gris clair d'Excel
});

test('la section (colonne A) est héritée par les lignes suivantes ; une lettre seule n\'est pas une section', () => {
  const rows = feuille();
  rows.get(7).set(1, cell('B'));
  const { lignes } = analyser(rows, 2026);
  assert.deepEqual(lignes.map((l) => l.groupe), ['BE', 'METRO', 'METRO']);
});

test('sansVehicule : BE et administration seulement', () => {
  assert.equal(sansVehicule('BE'), true);
  assert.equal(sansVehicule('ADMIN + QHSE'), true);
  for (const g of ['CARVIN', 'LE HAVRE', 'LE SUD', 'ATELIER', 'METRO', '']) assert.equal(sansVehicule(g), false);
});

test('suffixe de niveau collé au tiret (« DELVAL Frédéric -N1/HN1 ») ignoré ; prénom composé conservé', () => {
  assert.deepEqual([...jetons('DELVAL Frédéric -N1/HN1')].sort(), ['DELVAL', 'FREDERIC']);
  assert.deepEqual([...jetons('LEFEVRE Marie-Lou - N2/HN1/RP1')].sort(), ['LEFEVRE', 'LOU', 'MARIE']);
});
