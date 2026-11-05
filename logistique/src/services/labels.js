// QR labels. The QR holds an address (PUBLIC_URL/q/CODE): the phone's normal
// camera opens it, no app and no https needed. Error correction M (labels get
// dirty in a workshop), QR 26 mm (> 2.5 cm).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

const MM = 72 / 25.4;
const here = path.dirname(fileURLToPath(import.meta.url));
const LOGO = path.join(here, '..', '..', 'public', 'logo.png');

export function publicUrl() {
  return (process.env.PUBLIC_URL || 'http://192.168.0.134:4200').replace(/\/+$/, '');
}

export function qrContent(code) {
  return `${publicUrl()}/q/${code}`;
}

export function qrPng(code, width = 400) {
  return QRCode.toBuffer(qrContent(code), { errorCorrectionLevel: 'M', margin: 1, width });
}

// Formats : taille d'une étiquette et position sur la page A4. Les planches
// autocollantes courantes (Avery L7160, L7165) ont des marges précises ; les grands
// formats sont découpés dans du papier ordinaire (option « traits de découpe »).
export const FORMATS = {
  a4_21: { nom: 'Petites : 21 par page A4 (63,5 × 38,1 mm)', page: 'A4', cols: 3, rows: 7, w: 63.5, h: 38.1, left: 7.2, top: 15.1, pitchX: 66, pitchY: 38.1 },
  a4_8: { nom: 'Moyennes : 8 par page A4 (99,1 × 67,7 mm)', page: 'A4', cols: 2, rows: 4, w: 99.1, h: 67.7, left: 4.65, top: 13.1, pitchX: 101.6, pitchY: 67.7 },
  a4_4: { nom: 'Grandes : 4 par page A4 (105 × 148,5 mm)', page: 'A4', cols: 2, rows: 2, w: 105, h: 148.5, left: 0, top: 0, pitchX: 105, pitchY: 148.5 },
  a4_2: { nom: 'Très grandes : 2 par page A4 (210 × 148,5 mm)', page: 'A4', cols: 1, rows: 2, w: 210, h: 148.5, left: 0, top: 0, pitchX: 210, pitchY: 148.5 },
  a4_1: { nom: 'Affiche : 1 par page A4 (armoire, étagère)', page: 'A4', cols: 1, rows: 1, w: 210, h: 297, left: 0, top: 0, pitchX: 210, pitchY: 297 },
  unit: { nom: 'Imprimante d’étiquettes : 1 par page (70 × 40 mm)', page: [70, 40], cols: 1, rows: 1, w: 63.5, h: 38.1, left: 3.25, top: 0.95, pitchX: 66, pitchY: 38.1 },
};
const ALIASES = { a4: 'a4_21' };
export const formatKey = (f) => (FORMATS[ALIASES[f] || f] ? ALIASES[f] || f : null);
export const perPage = (key) => FORMATS[key].cols * FORMATS[key].rows;

// items: [{code, nom, unite}] ; copies : nombre d'exemplaires de chaque ;
// depart : numéro de la première case utilisée (pour finir une planche entamée).
export function labelsPdf(items, { format = 'a4_21', copies = 1, depart = 1, traits = false } = {}) {
  const key = formatKey(format) || 'a4_21';
  const f = FORMATS[key];
  const doc = new PDFDocument({ size: f.page === 'A4' ? 'A4' : [f.page[0] * MM, f.page[1] * MM], margin: 0, autoFirstPage: false });
  const per = perPage(key);
  const hasLogo = fs.existsSync(LOGO);
  const list = items.flatMap((it) => Array.from({ length: Math.max(1, copies) }, () => it));
  const offset = Math.min(Math.max(1, depart), per) - 1;

  (async () => {
    for (let i = 0; i < list.length; i++) {
      const n = i + offset;
      if (i === 0 || n % per === 0) doc.addPage();
      const slot = n % per;
      const x = (f.left + (slot % f.cols) * f.pitchX) * MM;
      const y = (f.top + Math.floor(slot / f.cols) * f.pitchY) * MM;
      if (traits) doc.save().lineWidth(0.4).dash(2, { space: 2 }).strokeColor('#999').rect(x, y, f.w * MM, f.h * MM).stroke().restore();
      await drawLabel(doc, list[i], x, y, f.w, f.h, hasLogo);
    }
    if (!list.length) doc.addPage();
    doc.end();
  })().catch((err) => doc.destroy(err));
  return doc;
}

// Paysage (QR à gauche, texte à droite) ou portrait (QR en haut, texte dessous),
// le tout proportionnel à la taille de l'étiquette.
async function drawLabel(doc, item, x, y, w, h, hasLogo) {
  const qr = await qrPng(item.code, 600);
  if (w / h >= 1.3) {
    const s = Math.min(w / 63.5, h / 38.1);
    const q = Math.min(26 * s, h - 12 * s);
    doc.image(qr, x + 1.5 * s * MM, y + 5 * s * MM, { width: q * MM, height: q * MM });
    doc.font('Helvetica-Bold').fontSize(9 * s).fillColor('#000')
      .text(item.code, x + 1.5 * s * MM, y + (5 * s + q + 0.8 * s) * MM, { width: q * MM, align: 'center', lineBreak: false });
    const tx = x + (q + 4 * s) * MM;
    const tw = (w - q - 5.5 * s) * MM;
    if (hasLogo) doc.image(LOGO, tx, y + 2.5 * s * MM, { fit: [Math.min(30 * s, w - q - 6 * s) * MM, 7 * s * MM] });
    // Le format / l'unité se place juste sous le nom (et non plus en bas) : on gagne de la place pour le nom.
    const unitH = item.unite ? 4.5 * s : 0;
    const maxH = (h - 11 * s - 3 * s - unitH) * MM;
    doc.font('Helvetica-Bold').fontSize(10 * s).fillColor('#000');
    const nameH = Math.min(doc.heightOfString(item.nom, { width: tw }), maxH);
    doc.text(item.nom, tx, y + 11 * s * MM, { width: tw, height: maxH, ellipsis: true });
    if (item.unite) doc.font('Helvetica').fontSize(8 * s).fillColor('#444')
      .text(`Unité : ${item.unite}`, tx, y + 11 * s * MM + nameH + 1 * s * MM, { width: tw, lineBreak: false });
  } else {
    const s = Math.min(w / 105, h / 148.5);
    const pad = 8 * s;
    const q = Math.min(w - 2 * pad, h * 0.55);
    doc.image(qr, x + (w - q) / 2 * MM, y + pad * MM, { width: q * MM, height: q * MM });
    doc.font('Helvetica-Bold').fontSize(20 * s).fillColor('#000')
      .text(item.code, x + pad * MM, y + (pad + q + 2 * s) * MM, { width: (w - 2 * pad) * MM, align: 'center', lineBreak: false });
    const unitH = item.unite ? 7 * s : 0;
    const maxH = (h - q - pad * 2 - 34 * s - unitH) * MM;
    doc.font('Helvetica-Bold').fontSize(24 * s).fillColor('#000');
    const nameH = Math.min(doc.heightOfString(item.nom, { width: (w - 2 * pad) * MM }), maxH);
    doc.text(item.nom, x + pad * MM, y + (pad + q + 14 * s) * MM, { width: (w - 2 * pad) * MM, height: maxH, align: 'center', ellipsis: true });
    if (hasLogo) doc.image(LOGO, x + (w - 40 * s) / 2 * MM, y + (h - 14 * s) * MM, { fit: [40 * s * MM, 9 * s * MM] });
    if (item.unite) doc.font('Helvetica').fontSize(12 * s).fillColor('#444')
      .text(`Unité : ${item.unite}`, x + pad * MM, y + (pad + q + 14 * s) * MM + nameH + 1.5 * s * MM, { width: (w - 2 * pad) * MM, align: 'center', lineBreak: false });
  }
}
