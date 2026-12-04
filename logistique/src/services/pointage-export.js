// Export Excel d'une semaine de pointage, calqué sur le modèle CMP-FOR-05 : deux feuilles,
// « pointage_hebdomadaire » et « NOTE_DE_FRAIS ». Les dates viennent de l'année et du n° de semaine (jamais en dur).
// Les totaux sont des formules, comme dans le modèle. Rien n'est écrit dans le fichier ODS d'origine.
import ExcelJS from 'exceljs';
import { joursDe, totauxJour, montantsFrais, FORFAITS } from './pointage.js';
import { ABSENCES } from './pointage-soldes.js';

const REF = 'CMP-FOR-05';
const REV = 'REV020124';
const MAIL = 'Mail: contact@tacquet-industries.fr';
const TEL = 'Tel: 03.21.13.13.00  FAX : 03.21.13.13.01';
const dayFr = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC' });
const hFr = (t) => (t ? t.replace(':', 'h').replace(/^0/, '') : '');
const absLabel = (a) => `${ABSENCES[a.type] || a.type}${Number(a.duree) === 0.5 ? ' (½ journée)' : ''}`;
const PLAGE = (l) => (l?.debut ? `De ${hFr(l.debut)} à ${hFr(l.fin)}` : 'De      à');
const thin = { style: 'thin', color: { argb: 'FF888888' } };
const box = { top: thin, left: thin, bottom: thin, right: thin };

function entete(ws, titre, f) {
  ws.getCell('A1').value = titre;
  ws.getCell('A1').font = { bold: true, size: 16 };
  ws.getCell('A2').value = REF;
  ws.getCell('B2').value = REV;
  const jours = joursDe(f.annee, f.semaine);
  ws.getCell('A4').value = 'NOM :';
  ws.getCell('B4').value = f.nom;
  ws.getCell('D4').value = 'SEMAINE N°';
  ws.getCell('E4').value = f.semaine;
  ws.getCell('F4').value = 'Du';
  ws.getCell('G4').value = dayFr(jours[0].jour);
  ws.getCell('H4').value = 'Au';
  ws.getCell('I4').value = dayFr(jours[6].jour);
  for (const a of ['A2', 'A4', 'D4', 'F4', 'H4', 'B4', 'E4', 'G4', 'I4']) ws.getCell(a).font = { bold: true };
  return jours;
}

function feuillePointage(wb, f) {
  const ws = wb.addWorksheet('pointage_hebdomadaire');
  ws.columns = [{ width: 13 }, { width: 8 }, { width: 22 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 28 }, { width: 10 }, { width: 44 }];
  const jours = entete(ws, `POINTAGE HEBDOMADAIRE ${f.annee}`, f);
  ws.getCell('A6').value = 'POINTAGE';
  ws.getCell('A6').font = { bold: true };
  ws.getCell('C6').value = 'Compléter la feuille de pointage en premier pour que les informations communes aux 2 documents se reportent dans la note de frais';
  const head = ['Jour', 'Date', 'PLAGE HORAIRE', "Nbre d'heures de voyage", "Nbre d'heures travaillées de jours", 'Nombre d’heures de nuit 22h - 6h', 'Véhicule utilisé / Equipe avec…', 'Poste de :', "N° AFFAIRE / Client / Site / DETAIL DES TRAVAUX"];
  const hr = ws.getRow(7);
  head.forEach((t, i) => { const c = hr.getCell(i + 1); c.value = t; c.font = { bold: true }; c.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' }; c.border = box; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E5E5' } }; });
  hr.height = 44;
  const first = 8;
  jours.forEach((j, d) => {
    const lignes = [1, 2].map((p) => f.lignes.find((l) => l.jour === j.jour && l.plage === p));
    let t = { voyage: 0, jour: 0, nuit: 0 };
    try { t = totauxJour(lignes.filter(Boolean)); } catch { /* feuille incohérente : totaux à 0, la saisie la refuse déjà */ }
    const r1 = first + d * 2;
    const abs = (f.absences || []).find((a) => a.jour === j.jour);
    lignes.forEach((l, k) => {
      const r = ws.getRow(r1 + k);
      r.getCell(3).value = !l && abs && k === (lignes[0] ? 1 : 0) ? absLabel(abs) : PLAGE(l);
      r.getCell(7).value = [l?.vehicule, l?.equipe].filter(Boolean).join(' · ') || null;
      r.getCell(8).value = l?.poste ? `☒ ${l.poste}` : '☐';
      r.getCell(9).value = l?.affaire || null;
      for (let c = 1; c <= 9; c++) r.getCell(c).border = box;
    });
    ws.getCell(r1, 1).value = j.nom;
    ws.getCell(r1, 2).value = j.numero;
    ws.getCell(r1, 4).value = t.voyage || null;
    ws.getCell(r1, 5).value = t.jour || null;
    ws.getCell(r1, 6).value = t.nuit || null;
    for (const c of [1, 2, 4, 5, 6]) { ws.mergeCells(r1, c, r1 + 1, c); ws.getCell(r1, c).alignment = { vertical: 'middle', horizontal: 'center' }; ws.getCell(r1, c).border = box; }
    ws.getCell(r1, 1).font = { bold: true };
    for (const c of [4, 5, 6]) ws.getCell(r1, c).numFmt = '0.00';
  });
  const last = first + 13;
  const tr = last + 1;
  ws.getCell(tr, 1).value = 'TOTAUX :';
  ws.getCell(tr, 1).font = { bold: true };
  for (const [c, col] of [[4, 'D'], [5, 'E'], [6, 'F']]) {
    const cell = ws.getCell(tr, c);
    cell.value = { formula: `SUM(${col}${first}:${col}${last})` };
    cell.numFmt = '0.00';
    cell.font = { bold: true };
    cell.border = box;
  }
  ws.getCell(tr, 7).value = 'Si vous avez des frais à déclarer, joindre le document "Note de Frais"';
  const sig = tr + 2;
  ws.getCell(sig, 1).value = 'VISA SALARIE';
  ws.getCell(sig, 3).value = f.signe_at ? `${f.nom}, le ${new Date(f.signe_at).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })}` : null;
  ws.getCell(sig, 7).value = 'SAISIE';
  ws.getCell(sig, 8).value = f.saisi_par_nom ? `${f.saisi_par_nom}` : null;
  ws.getCell(sig, 1).font = { bold: true };
  ws.getCell(sig, 7).font = { bold: true };
  ws.getCell(sig + 2, 1).value = MAIL;
  ws.getCell(sig + 2, 7).value = 'Rappel / info : 1/4 heure = 0,25 · 1/2 heure = 0,50 · 3/4 heure = 0,75';
  ws.getCell(sig + 3, 1).value = TEL;
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, paperSize: 9 };
  return ws;
}

function feuilleFrais(wb, f) {
  const ws = wb.addWorksheet('NOTE_DE_FRAIS');
  ws.columns = [{ width: 13 }, { width: 8 }, { width: 28 }, { width: 44 }, { width: 10 }, { width: 11 }, { width: 14 }, { width: 11 }, { width: 11 }, { width: 22 }, { width: 12 }];
  const jours = entete(ws, `NOTE DE FRAIS HEBDOMADAIRE ${f.annee}`, f);
  ws.getCell('A6').value = 'FRAIS';
  ws.getCell('A6').font = { bold: true };
  ws.getCell('C6').value = `Hôtel : ${FORFAITS.hotel.toFixed(2).replace('.', ',')} € - Repas : ${FORFAITS.repas.toFixed(2).replace('.', ',')} € sauf hôtel Paris + 92 + 93 + 94 : ${FORFAITS.hotel_paris.toFixed(2).replace('.', ',')} €`;
  const head = ['Jour', 'Date', 'Véhicule utilisé / Equipe avec…', "N° AFFAIRE / Client / Site / DETAIL DES TRAVAUX", 'SUISSE', 'ALLEMAGNE', 'Autre pays', 'REPAS', 'HOTEL', 'DIVERS libellé', 'DIVERS montant'];
  const hr = ws.getRow(7);
  head.forEach((t, i) => { const c = hr.getCell(i + 1); c.value = t; c.font = { bold: true }; c.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' }; c.border = box; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E5E5' } }; });
  hr.height = 34;
  const first = 8;
  jours.forEach((j, d) => {
    const r = ws.getRow(first + d);
    const dl = f.lignes.filter((l) => l.jour === j.jour);
    const fr = f.frais.find((x) => x.jour === j.jour);
    const m = fr ? montantsFrais(fr) : null;
    r.getCell(1).value = j.nom;
    r.getCell(2).value = j.numero;
    r.getCell(3).value = [...new Set(dl.map((l) => [l.vehicule, l.equipe].filter(Boolean).join(' · ')).filter(Boolean))].join(' / ') || null;
    r.getCell(4).value = [...new Set(dl.map((l) => l.affaire).filter(Boolean))].join(' / ') || null;
    r.getCell(5).value = fr?.pays === 'Suisse' ? 'X' : null;
    r.getCell(6).value = fr?.pays === 'Allemagne' ? 'X' : null;
    r.getCell(7).value = fr?.pays === 'Autre' ? (fr.pays_autre || 'X') : null;
    r.getCell(8).value = m?.repas || null;
    r.getCell(9).value = m?.hotel || null;
    r.getCell(10).value = fr?.divers_libelle || null;
    r.getCell(11).value = m?.divers || null;
    for (let c = 1; c <= 11; c++) r.getCell(c).border = box;
    for (const c of [8, 9, 11]) r.getCell(c).numFmt = '#,##0.00 "€"';
    r.getCell(1).font = { bold: true };
  });
  const tr = first + 7;
  ws.getCell(tr, 1).value = 'TOTAUX :';
  ws.getCell(tr, 1).font = { bold: true };
  for (const [c, col] of [[8, 'H'], [9, 'I'], [11, 'K']]) {
    const cell = ws.getCell(tr, c);
    cell.value = { formula: `SUM(${col}${first}:${col}${tr - 1})` };
    cell.numFmt = '#,##0.00 "€"';
    cell.font = { bold: true };
    cell.border = box;
  }
  ws.getCell(tr + 2, 1).value = MAIL;
  ws.getCell(tr + 2, 4).value = 'VISA SALARIE';
  ws.getCell(tr + 2, 8).value = 'Compta';
  ws.getCell(tr + 3, 1).value = TEL;
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, paperSize: 9 };
  return ws;
}

// f : { nom, annee, semaine, statut, signe_at, saisi_par_nom, lignes: [...], frais: [...] } -> Buffer .xlsx
export async function exportPointage(f) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tacquet Hub';
  wb.created = new Date();
  feuillePointage(wb, f);
  feuilleFrais(wb, f);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const nomFichier = (f) => `pointage-${f.annee}-S${String(f.semaine).padStart(2, '0')}-${String(f.nom).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}.xlsx`;

// Récapitulatif d'une année : une ligne par semaine, totaux en formules, compteurs en bas.
// f : { nom, annee, feuilles: [{ semaine, du, au, statut, totaux, heures_sup, absences, frais_total }], compteurs }
export async function exportAnnee(f) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tacquet Hub';
  wb.created = new Date();
  const ws = wb.addWorksheet(`pointage_${f.annee}`);
  ws.columns = [{ width: 10 }, { width: 12 }, { width: 12 }, { width: 18 }, { width: 11 }, { width: 11 }, { width: 11 }, { width: 11 }, { width: 12 }, { width: 10 }, { width: 10 }, { width: 14 }, { width: 12 }];
  ws.getCell('A1').value = `RÉCAPITULATIF DU POINTAGE ${f.annee}`;
  ws.getCell('A1').font = { bold: true, size: 16 };
  ws.getCell('A3').value = 'NOM :';
  ws.getCell('B3').value = f.nom;
  ws.getCell('A3').font = { bold: true };
  const head = ['Semaine', 'Du', 'Au', 'Statut', 'Voyage (h)', 'Jour (h)', 'Nuit (h)', 'Total (h)', 'Heures sup (h)', 'CP (j)', 'Récup (j)', 'Autres absences (j)', 'Frais (€)'];
  const hr = ws.getRow(5);
  head.forEach((t, i) => { const c = hr.getCell(i + 1); c.value = t; c.font = { bold: true }; c.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' }; c.border = box; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E5E5' } }; });
  hr.height = 34;
  const STATUT = { brouillon: 'Brouillon', signe: 'Signé', saisi: 'Saisi' };
  const somme = (as, types) => as.filter((a) => types.includes(a.type)).reduce((t, a) => t + Number(a.duree), 0);
  const first = 6;
  f.feuilles.forEach((x, i) => {
    const r = ws.getRow(first + i);
    const as = x.absences || [];
    const vals = [x.semaine, dayFr(x.du), dayFr(x.au), STATUT[x.statut] || x.statut, x.totaux.voyage, x.totaux.jour, x.totaux.nuit, x.totaux.total, x.heures_sup, somme(as, ['cp']), somme(as, ['recup']), somme(as, ['maladie', 'ferie', 'autre']), x.frais_total];
    vals.forEach((v, k) => { const c = r.getCell(k + 1); c.value = v === null || v === 0 ? null : v; c.border = box; if (k >= 4) c.numFmt = k === 12 ? '#,##0.00 "€"' : '0.00'; });
  });
  const last = first + f.feuilles.length - 1;
  const tr = last + 1;
  ws.getCell(tr, 1).value = 'TOTAUX :';
  ws.getCell(tr, 1).font = { bold: true };
  for (let c = 5; c <= 13; c++) {
    const col = String.fromCharCode(64 + c);
    const cell = ws.getCell(tr, c);
    cell.value = { formula: `SUM(${col}${first}:${col}${last})` };
    cell.numFmt = c === 13 ? '#,##0.00 "€"' : '0.00';
    cell.font = { bold: true };
    cell.border = box;
  }
  const k = f.compteurs;
  if (k) {
    const base = tr + 2;
    const lignes = [
      ['Contrat', `${k.heures_hebdo} h par semaine (${k.heures_jour} h par jour)`],
      ['Congés payés', `acquis ${k.cp.acquis} j · pris ${k.cp.pris} j · solde ${k.cp.solde} j`],
      ['Récupération', `report ${k.recup.initial} h + heures sup ${k.recup.hs} h − récup prise ${k.recup.pris} h = solde ${k.recup.solde} h (${k.recup.solde_jours} j)`],
      ['Note', 'Seules les semaines signées ou saisies comptent dans les compteurs.'],
    ];
    lignes.forEach(([a, b], i) => { ws.getCell(base + i, 1).value = a; ws.getCell(base + i, 1).font = { bold: true }; ws.getCell(base + i, 3).value = b; });
  }
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
