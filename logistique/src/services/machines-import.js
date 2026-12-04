// Lecture d'un inventaire de machines (Excel .xlsx, première feuille) : on reconnaît les colonnes par leur titre,
// sans exiger un format précis. Fonction pure (pas de base) : testée dans tests/machines-import.test.js.
import ExcelJS from 'exceljs';
import { HttpError } from '../utils.js';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const COLS = [
  ['designation', (h) => /^(designation|nom|machine|libelle|intitule)\b/.test(h)],
  ['reference', (h) => /^(ref|reference|n serie|numero|serie|n de serie|immat)/.test(h)],
  ['categorie', (h) => /categor|famille|^type/.test(h)],
  ['marque', (h) => /^(marque|constructeur|fabricant)/.test(h)],
  ['modele', (h) => /^modele/.test(h)],
  ['poids_kg', (h) => /poids|masse|^kg$/.test(h)],
  ['longueur_mm', (h) => /^(longueur|long\b)/.test(h)],
  ['largeur_mm', (h) => /^(largeur|larg\b)/.test(h)],
  ['hauteur_mm', (h) => /^(hauteur|haut\b)/.test(h)],
  ['lieu', (h) => /^(lieu|emplacement|localisation|stockage)/.test(h)],
  ['etat', (h) => /^(etat|statut|situation)/.test(h)],
  ['caracteristiques', (h) => /caracteristique|descriptif|description|specification/.test(h)],
  ['notes', (h) => /^(notes?|observation|commentaire|remarque)/.test(h)],
];
export const MODELE_COLONNES = ['Désignation', 'Référence / n° de série', 'Catégorie', 'Marque', 'Modèle', 'Poids (kg)', 'Longueur (mm)', 'Largeur (mm)', 'Hauteur (mm)', 'Lieu', 'État', 'Caractéristiques', 'Notes'];

const cellText = (c) => {
  const v = c.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return String(v.result ?? v.text ?? (v.richText ? v.richText.map((t) => t.text).join('') : '')).trim();
  return String(v).trim();
};

// « 1 250,5 kg » -> 1250.5 ; texte sans nombre -> null.
export const looseNumber = (s) => {
  const m = /-?\d+(?:[.,]\d+)?/.exec(String(s ?? '').replace(/[\s ]/g, ''));
  return m ? m[0].replace(',', '.') : null;
};
export const etatDe = (s) => {
  const h = norm(s);
  if (/hors|panne|rebut|casse|vendu/.test(h)) return 'hors_service';
  if (/maint|repar|revision|controle/.test(h)) return 'en_maintenance';
  return 'disponible';
};

// -> { colonnes: ['designation', …], lignes: [{ ligne, data }] } ; 400 si aucune colonne « désignation ».
export async function lireInventaire(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw new HttpError(400, 'Fichier Excel (.xlsx) illisible.'); }
  const ws = wb.worksheets[0];
  if (!ws) throw new HttpError(400, 'Le classeur est vide.');
  let headerRow = 0;
  const col = {};
  for (let r = 1; r <= Math.min(ws.rowCount, 10) && !headerRow; r++) {
    const found = {};
    ws.getRow(r).eachCell({ includeEmpty: false }, (c, n) => {
      const h = norm(cellText(c));
      for (const [key, test] of COLS) if (h && !(key in found) && !Object.values(found).includes(n) && test(h)) found[key] = n;
    });
    if ('designation' in found) { headerRow = r; Object.assign(col, found); }
  }
  if (!headerRow) throw new HttpError(400, 'Colonne « Désignation » introuvable dans les 10 premières lignes.');
  const lignes = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const get = (k) => (k in col ? cellText(ws.getRow(r).getCell(col[k])) : '');
    const designation = get('designation');
    if (!designation || norm(designation) === 'designation') continue;
    const data = { designation };
    for (const k of ['reference', 'categorie', 'marque', 'modele', 'lieu', 'caracteristiques', 'notes']) if (get(k)) data[k] = get(k);
    for (const k of ['poids_kg', 'longueur_mm', 'largeur_mm', 'hauteur_mm']) { const n = looseNumber(get(k)); if (n !== null) data[k] = k === 'poids_kg' ? n : String(Math.round(Number(n))); }
    if (get('etat')) data.etat = etatDe(get('etat'));
    lignes.push({ ligne: r, data });
  }
  return { colonnes: Object.keys(col), lignes };
}

// Classeur modèle à remplir (téléchargeable depuis l'écran).
export async function modeleInventaire() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Machines');
  ws.addRow(MODELE_COLONNES).font = { bold: true };
  ws.addRow(['Pelle 8 t', 'KX080-12345', 'Levage', 'Kubota', 'KX080', 8200, 6100, 2200, 2600, 'Atelier A2', 'Disponible', 'Godet 600 mm', '']);
  ws.columns.forEach((c) => { c.width = 18; });
  return wb.xlsx.writeBuffer();
}
