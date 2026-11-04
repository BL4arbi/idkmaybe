// Manual check: text really stored in the label PDF (independent of fonts used to draw it).
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, makeArticle, api } from './helpers.js';
const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const admin = await adminToken();
const mgr = await makeUser(admin, 'gestionnaire');
const art = await makeArticle(mgr.token, { nom: 'Gants nitrile taille 9 (boîte de 100)', unite: 'boîte' });
const r = await api('GET', `/etiquettes.pdf?codes=${art.code}&format=a4_8`, { token: mgr.token });
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('about:blank');
await page.addScriptTag({ url: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js' });
await page.evaluate(() => { pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; });
const text = await page.evaluate(async (d) => {
  const pdf = await pdfjsLib.getDocument({ data: atob(d) }).promise;
  const t = await (await pdf.getPage(1)).getTextContent();
  return t.items.map((i) => i.str).join(' | ');
}, Buffer.from(r.data).toString('base64'));
console.log('attendu :', art.code, '| Gants nitrile…');
console.log('PDF     :', text);
await browser.close();
process.exit(0);
