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

// Planche A4 3 x 7 (63,5 x 38,1 mm, format L7160) ou une étiquette par page (70 x 40 mm).
export function labelsPdf(items, { format = 'a4' } = {}) {
  const unit = format === 'unit';
  const doc = new PDFDocument({ size: unit ? [70 * MM, 40 * MM] : 'A4', margin: 0, autoFirstPage: false });
  const W = 63.5 * MM, H = 38.1 * MM;
  const perPage = unit ? 1 : 21;
  const hasLogo = fs.existsSync(LOGO);

  (async () => {
    for (let i = 0; i < items.length; i++) {
      if (i % perPage === 0) doc.addPage();
      const slot = i % perPage;
      const x = unit ? 3.25 * MM : 7.2 * MM + (slot % 3) * 66 * MM;
      const y = unit ? 0.95 * MM : 15.1 * MM + Math.floor(slot / 3) * H;
      const item = items[i];
      const qr = await qrPng(item.code, 300);
      doc.image(qr, x + 1.5 * MM, y + 5 * MM, { width: 26 * MM, height: 26 * MM });
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#000')
        .text(item.code, x + 1.5 * MM, y + 31.5 * MM, { width: 26 * MM, align: 'center', lineBreak: false });
      if (hasLogo) doc.image(LOGO, x + 29 * MM, y + 2.5 * MM, { fit: [30 * MM, 7 * MM] });
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#000')
        .text(item.nom, x + 29 * MM, y + 11 * MM, { width: W - 30 * MM, height: 20 * MM, ellipsis: true });
      if (item.unite) doc.font('Helvetica').fontSize(8).fillColor('#444')
        .text(`Unité : ${item.unite}`, x + 29 * MM, y + 31.5 * MM, { width: W - 30 * MM, lineBreak: false });
    }
    if (!items.length) doc.addPage();
    doc.end();
  })().catch((err) => doc.destroy(err));
  return doc;
}
