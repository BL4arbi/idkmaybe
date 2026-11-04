// Manual check: renders the label PDFs (every size) to PNG with pdf.js in the browser.
//   node tests/pdf-preview.mjs   (local stack running; needs internet for pdf.js)
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, makeArticle, makeEmplacement, api, uid } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(OUT, { recursive: true });
const admin = await adminToken();
const mgr = await makeUser(admin, 'gestionnaire');
const emp = await makeEmplacement(mgr.token, `Armoire bleue R&D ${uid()}`);
const art = await makeArticle(mgr.token, { nom: 'Gants nitrile taille 9 (boîte de 100)', unite: 'boîte', emplacement_defaut_id: emp.id });

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox', '--allow-file-access-from-files'] });
const page = await browser.newPage();
await page.goto('about:blank');
await page.addScriptTag({ url: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js' });
await page.evaluate(() => { pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; });
for (const [key, extra] of [['a4_21', 'copies=3'], ['a4_8', 'copies=3&traits=1'], ['a4_4', 'traits=1'], ['a4_2', 'traits=1'], ['a4_1', ''], ['unit', ''], ['a4_8', 'copies=2&depart=7&traits=1']]) {
  const r = await api('GET', `/etiquettes.pdf?codes=${art.code},${emp.code}&format=${key}&${extra}`, { token: mgr.token });
  const b64 = Buffer.from(r.data).toString('base64');
  const png = await page.evaluate(async (data) => {
    const pdf = await pdfjsLib.getDocument({ data: atob(data), standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/' }).promise;
    const p = await pdf.getPage(1);
    const vp = p.getViewport({ scale: 1.4 });
    const c = document.createElement('canvas');
    c.width = vp.width; c.height = vp.height;
    await p.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return c.toDataURL('image/png');
  }, b64);
  const file = path.join(OUT, `etiquettes-${key}${extra.includes('depart') ? '-depart' : ''}.png`);
  fs.writeFileSync(file, Buffer.from(png.split(',')[1], 'base64'));
  console.log('OK', file);
}
await browser.close();
process.exit(0);
