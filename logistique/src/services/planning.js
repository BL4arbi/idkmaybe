// Planning de l'entreprise : fichier Excel partagé en LECTURE SEULE sur SharePoint (lien « Peut afficher »).
// Le serveur le télécharge de temps en temps, lit l'onglet « <année> PLANNING … » et ne l'écrit jamais.
// Disposition du fichier : lignes 1 à 4 = semaine, jour, date, nuit/jour ; une ligne par personne à partir de la ligne 5
// (col. A groupe, B nom, C prénom) ; chaque jour = 4 colonnes : nuit, matin, après-midi, nuit.
// Une case fusionnée sur le matin ET l'après-midi = journée complète ; sinon deux cases séparées.
// Les textes des colonnes « nuit » (STAGE, ARRIVEE 10H00, n° d'affaire…) sont des remarques du jour.
// Les dates de la ligne 3 sont des formules non recalculées dans le fichier : on les refait à partir de « SEMAINE n » + le nom du jour.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';   // déjà installé avec exceljs
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { HttpError } from '../utils.js';
import { joursDe } from './pointage.js';

const JOURS = ['LUNDI', 'MARDI', 'MERCREDI', 'JEUDI', 'VENDREDI', 'SAMEDI', 'DIMANCHE'];
const sansAccent = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');
const MAX_OCTETS = 40 * 1024 * 1024;

// ── Téléchargement (lien de partage SharePoint, sans connexion) ──────────
export async function telecharger(lien, fetchFn = fetch) {
  const depart = new URL(lien);
  depart.searchParams.set('download', '1');
  let url = depart;
  const cookies = new Map();
  for (let saut = 0; saut < 6; saut++) {
    if (url.protocol !== 'https:' || !/(^|\.)sharepoint\.com$/i.test(url.hostname)) throw new HttpError(502, 'Le lien du planning doit pointer vers SharePoint (https).');
    const res = await fetchFn(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(60000),
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36', cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url); continue; }
    if (!res.ok) throw new HttpError(502, `SharePoint a refusé le téléchargement du planning (code ${res.status}). Le lien doit être « Toute personne disposant du lien, peut afficher ».`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_OCTETS) throw new HttpError(502, 'Le fichier du planning est trop volumineux.');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_OCTETS) throw new HttpError(502, 'Le fichier du planning est trop volumineux.');
    if (buf.subarray(0, 2).toString() !== 'PK') throw new HttpError(502, 'SharePoint n’a pas renvoyé un fichier Excel : le lien demande probablement une connexion.');
    return buf;
  }
  throw new HttpError(502, 'Trop de redirections en téléchargeant le planning.');
}

// ── Lecture de l'onglet de l'année (lecture en flux : 2 s et ~120 Mo au lieu de 70 s et 500 Mo) ──
const valeur = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return '';
  if (typeof v === 'object') {
    if ('result' in v) return valeur(v.result);
    if (v.richText) return v.richText.map((t) => t.text).join('').trim();
    return v.formula ? '' : String(v.text ?? '').trim();
  }
  return String(v).replace(/\s+/g, ' ').trim();
};
const formuleSansResultat = (v) => v && typeof v === 'object' && v.formula && !('result' in v && v.result != null && v.result !== '');

// Cellules fusionnées d'un onglet (non fournies par la lecture en flux) : Map ligne -> [[col début, col fin], ...].
const colNum = (L) => [...L].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const dexml = (x) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
// Couleurs de remplissage des cases (reprises telles quelles dans l'affichage). Thème Excel : 0 lt1, 1 dk1, 2 lt2, 3 dk2, 4-9 accents.
const THEME_ORDRE = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
export async function paletteTheme(zip) {
  const f = zip.file('xl/theme/theme1.xml');
  const xml = f ? await f.async('string') : '';
  const bloc = /<a:clrScheme[\s\S]*?<\/a:clrScheme>/.exec(xml)?.[0] || '';
  const pal = {};
  for (const nom of THEME_ORDRE) {
    const m = new RegExp('<a:' + nom + '>\\s*<a:(?:srgbClr val|sysClr[^>]*lastClr)="([0-9A-Fa-f]{6})"').exec(bloc);
    if (m) pal[nom] = m[1];
  }
  return THEME_ORDRE.map((n) => pal[n] || null);
}
const hex2rgb = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
function teinte([r, g, b], t) {   // même calcul qu'Excel : la teinte joue sur la luminosité (HSL)
  const [R, G, B] = [r, g, b].map((x) => x / 255);
  const mx = Math.max(R, G, B); const mn = Math.min(R, G, B);
  let h = 0; let sat = 0; let l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn; sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === R ? (G - B) / d + (G < B ? 6 : 0) : mx === G ? (B - R) / d + 2 : (R - G) / d + 4; h /= 6;
  }
  l = t < 0 ? l * (1 + t) : l * (1 - t) + t;
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat; const p = 2 * l - q;
  const f = (x) => { x = (x + 1) % 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < 0.5 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p; };
  return mx === mn ? [l, l, l].map((x) => Math.round(x * 255)) : [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((x) => Math.round(x * 255));
}
export function couleurDe(fill, palette = []) {
  if (!fill || fill.type !== 'pattern' || fill.pattern !== 'solid' || !fill.fgColor) return null;
  const c = fill.fgColor;
  let rgb = null;
  if (c.argb && /^[0-9A-Fa-f]{8}$/.test(c.argb)) rgb = hex2rgb(c.argb.slice(2));
  else if (Number.isInteger(c.theme) && palette[c.theme]) rgb = hex2rgb(palette[c.theme]);
  if (!rgb) return null;
  if (c.tint) rgb = teinte(rgb, c.tint);
  if (rgb.every((x) => x >= 246)) return null;   // blanc : pas de couleur
  return '#' + rgb.map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function fusionsDe(zip, nomOnglet) {
  const lire = async (p) => { const f = zip.file(p); return f ? f.async('string') : ''; };
  const wb = await lire('xl/workbook.xml');
  const rels = await lire('xl/_rels/workbook.xml.rels');
  const feuille = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => attrs(m[0])).find((a) => dexml(a.name || '') === nomOnglet);
  const rel = feuille && [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => attrs(m[0])).find((a) => a.Id === feuille['r:id']);
  const out = new Map();
  if (!rel) return out;
  const xml = await lire('xl/' + rel.Target.replace(/^\/?(xl\/)?/, ''));
  for (const m of xml.matchAll(/<mergeCell\s+ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const r1 = Number(m[2]); const r2 = Number(m[4]);
    if (r2 < 5) continue;
    for (let r = Math.max(r1, 5); r <= r2; r++) { if (!out.has(r)) out.set(r, []); out.get(r).push([colNum(m[1]), colNum(m[3])]); }
  }
  return out;
}

export async function lireFeuille(buffer, annee) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]), { worksheets: 'emit', sharedStrings: 'cache', styles: 'cache', hyperlinks: 'ignore' });
  let res = null;
  let zip = null; let palette = [];
  for await (const ws of reader) {
    const m = /^\s*(\d{4})\s+PLANNING/i.exec(ws.name || '');
    if (res || !m || Number(m[1]) !== annee) { for await (const _ of ws) { /* onglet ignoré */ } continue; }
    zip ||= await JSZip.loadAsync(buffer);
    palette = await paletteTheme(zip);
    const rows = new Map();
    for await (const row of ws) {
      const cells = new Map();
      row.eachCell({ includeEmpty: false }, (c, n) => { cells.set(n, { v: valeur(c.value), f: formuleSansResultat(c.value), k: couleurDe(c.fill, palette) }); });
      rows.set(row.number, cells);
    }
    res = analyser(rows, annee, await fusionsDe(zip, ws.name));
  }
  if (!res) throw new HttpError(404, `Onglet « ${annee} PLANNING » introuvable dans le fichier.`);
  return res;
}

export function analyser(rows, annee, fusions = new Map()) {
  const t = (r, c) => rows.get(r)?.get(c)?.v || '';
  const maxCol = Math.max(0, ...[...rows.values()].flatMap((r) => [...r.keys()]));
  const colonnes = new Map();   // jour 'AAAA-MM-JJ' -> [colonne nuit, matin, après-midi, nuit]
  const datesSemaine = new Map();
  let sem = null; let an = annee; let jourIdx = null; let pos = 0;
  for (let c = 4; c <= maxCol; c++) {
    const l = /SEMAINE\s+(\d+)(?:\s*\/\s*(\d{4}))?/i.exec(t(1, c));
    if (l) { sem = Number(l[1]); an = l[2] ? Number(l[2]) : annee; jourIdx = null; }
    const j = JOURS.indexOf(sansAccent(t(2, c)).toUpperCase());
    if (j >= 0) { jourIdx = j; pos = 0; }
    if (sem === null || jourIdx === null) continue;
    const cle = `${an}-${sem}`;
    if (!datesSemaine.has(cle)) { try { datesSemaine.set(cle, joursDe(an, sem).map((x) => x.jour)); } catch { datesSemaine.set(cle, null); } }
    const dates = datesSemaine.get(cle);
    if (dates && pos <= 3) { const jr = dates[jourIdx]; if (!colonnes.has(jr)) colonnes.set(jr, []); colonnes.get(jr)[pos] = c; }
    pos++;
  }
  const lignes = [];
  let groupe = '';
  for (const [n, cells] of [...rows].sort((a, b) => a[0] - b[0])) {
    if (n < 5) continue;
    const nom1 = t(n, 2);
    if (/^ED WELDING/i.test(nom1)) break;   // à partir d'ici : sous-traitants, machines, légende (hors personnel)
    if (!nom1 || /^effectif/i.test(nom1)) continue;
    const prenom = cells.get(3);
    const nom = `${nom1} ${prenom?.v || ''}`.replace(/\s+/g, ' ').trim();
    const jours = {};
    const mg = fusions.get(n) || [];
    const fusion = (c) => mg.find(([x, y]) => x <= c && c <= y);
    const cellule = (c) => { if (!c) return null; const f = fusion(c); return (f ? cells.get(f[0]) : cells.get(c)) || null; };
    const val = (c) => cellule(c)?.v || '';
    const col = (c) => cellule(c)?.k || null;
    for (const [jour, [c0, c1, c2, c3]] of colonnes) {
      const f1 = c1 && fusion(c1);
      const plein = Boolean(f1 && c2 && f1 === fusion(c2));          // une seule case sur matin + après-midi
      const m = val(c1); const ap = plein ? '' : val(c2);
      const nuit = [];   // remarques des colonnes « nuit », sans doublon : [texte, couleur]
      for (const c of [c0, c3]) if (c && !(fusion(c) && (fusion(c) === f1 || fusion(c) === fusion(c2))) && val(c) && !nuit.some(([t2]) => t2 === val(c))) nuit.push([val(c), col(c)]);
      if (!m && !ap && !nuit.length) continue;
      jours[jour] = { m, a: ap, plein, n: nuit.map(([t2]) => t2), cm: m ? col(c1) : null, ca: plein ? col(c1) : (ap ? col(c2) : null), nc: nuit.map(([, k]) => k) };
    }
    // La colonne A n'est remplie qu'à la première ligne de chaque section (BE, CARVIN, LE HAVRE...) : les suivantes en héritent.
    // Une seule lettre (ex. « B ») n'est pas un nom de section.
    const etiquette = t(n, 1).replace(/\*/g, '').trim();
    if (etiquette.length > 1) groupe = etiquette;
    lignes.push({ nom, groupe, incomplet: !prenom?.v, jours });
  }
  return { annee, lignes };
}

// BE et administration ne saisissent ni véhicule ni équipe (ils peuvent avoir des heures de voyage) ;
// Carvin, Le Havre, Le Sud (et les autres sections) les saisissent.
export const sansVehicule = (groupe) => /^(BE|ADMIN)/i.test(String(groupe || '').trim());

// ── Qui est qui : le planning écrit « NOM Prénom (apprenti) - N1 », le Hub « Prénom NOM » ──
export function jetons(nom) {
  const propre = sansAccent(String(nom || '')).replace(/\(.*?\)/g, ' ').replace(/\s-.*$/, ' ').toUpperCase();
  return new Set(propre.split(/[^A-Z]+/).filter((x) => x.length > 1));
}
const inclus = (a, b) => [...a].every((x) => b.has(x));
export function lignesDe(lignes, nomHub) {
  const moi = jetons(nomHub);
  if (!moi.size) return [];
  const ok = lignes.filter((l) => {
    const j = jetons(l.nom);
    if (!j.size) return false;
    if (l.incomplet) return inclus(j, moi);     // seul le nom de famille est lisible (formule sans résultat)
    return (inclus(j, moi) && inclus(moi, j)) || (j.size >= 2 && moi.size >= 2 && (inclus(j, moi) || inclus(moi, j)));
  });
  return ok.some((l) => !l.incomplet) ? ok.filter((l) => !l.incomplet) : ok;
}

// ── Préremplissage du pointage depuis le planning : n° d'affaire / code et absences (jamais les heures) ──
const norm = (s) => sansAccent(String(s || '')).toUpperCase().replace(/\s+/g, ' ').trim();
const ABS = [[/^(CP|CONGES?\b)/, 'cp'], [/^RECUP/, 'recup'], [/^MALADIE/, 'maladie'], [/^(FERIE|JOUR FERIE)/, 'ferie']];
const absenceDe = (txt) => { const n = norm(txt); const a = ABS.find(([re]) => re.test(n)); return a ? a[1] : null; };
const REF_AFFAIRE = /\b\d{2}\/\d{2}-\d{3,4}\b/;
// ligne : { jours: { 'AAAA-MM-JJ': { m, a, plein, n } } } ; codes : codes d'activité connus (TT, Atelier, Bureau…)
// -> { 'AAAA-MM-JJ': { absence: 'cp:1' | 'recup:0.5' | null, plage1: '…', plage2: '…' } }
export function prefillSemaine(ligne, jours, codes = []) {
  const out = {};
  const code = (txt) => {
    const n = norm(txt);
    if (/^(TELETRAVAIL|TELE TRAVAIL|T EN H)$/.test(n)) return codes.find((c) => norm(c) === 'TT') || 'TT';
    return codes.find((c) => norm(c) === n) || null;
  };
  const affaire = (txt, refs) => {
    if (!txt || /^INDISPONIBLE/i.test(norm(txt))) return '';
    const c = code(txt); if (c) return c;
    const ref = refs.find((r) => REF_AFFAIRE.test(r));
    return (ref && !txt.includes(ref) ? `${REF_AFFAIRE.exec(ref)[0]} ${txt}` : txt).slice(0, 190);
  };
  for (const j of jours) {
    const d = ligne?.jours?.[j];
    if (!d) continue;
    const m = d.m || ''; const a = d.plein ? m : (d.a || '');
    const am = absenceDe(m); const aa = absenceDe(a);
    const x = { absence: null, plage1: '', plage2: '' };
    if (am && aa && am === aa) x.absence = `${am}:1`;
    else if (am || aa) { x.absence = `${am || aa}:0.5`; if (!am) x.plage1 = affaire(m, d.n || []); if (!aa) x.plage2 = affaire(a, d.n || []); }
    else { x.plage1 = affaire(m, d.n || []); x.plage2 = affaire(a, d.n || []); }
    if (x.absence || x.plage1 || x.plage2) out[j] = x;
  }
  return out;
}

// ── Cache : le fichier est téléchargé au plus toutes les N minutes, EN ARRIÈRE-PLAN (on sert la dernière version connue) ──
const cache = { buf: null, le: 0, essai: 0, enCours: null, erreur: null };
const lus = new Map();   // année -> { le, donnees }
const ttl = () => (Number(process.env.PLANNING_REFRESH_MIN) || 15) * 60000;

function actualiser(lien) {
  cache.enCours ||= (process.env.PLANNING_FILE ? readFile(process.env.PLANNING_FILE) : telecharger(lien))
    .then(async (b) => {
      cache.buf = b; cache.le = Date.now(); cache.erreur = null;
      for (const a of [...lus.keys()]) lus.set(a, { le: cache.le, donnees: await lireFeuille(b, a) });   // relit les années déjà demandées
    })
    .catch((e) => { cache.erreur = e.message; if (!cache.buf) throw e; })
    .finally(() => { cache.enCours = null; cache.essai = Date.now(); });
  return cache.enCours;
}

async function fichier() {
  const lien = process.env.PLANNING_URL;
  if (!lien && !process.env.PLANNING_FILE) throw new HttpError(503, 'Le lien du planning n’est pas configuré sur le serveur (PLANNING_URL).');
  if (!cache.buf) {
    // tout premier chargement : on attend. Après un échec, on ne réessaie qu'au bout d'une minute (le serveur n'atteint peut-être pas SharePoint).
    if (cache.erreur && !cache.enCours && Date.now() - cache.essai < 60000) throw new HttpError(503, `Planning indisponible : ${cache.erreur}`);
    await actualiser(lien);
  }
  else if (Date.now() - Math.max(cache.le, cache.essai) > ttl()) actualiser(lien).catch(() => {});   // ensuite : en arrière-plan
  return cache;
}

export async function planningAnnee(annee) {
  const f = await fichier();
  let lu = lus.get(annee);
  if (!lu) { lu = { le: f.le, donnees: await lireFeuille(f.buf, annee) }; lus.set(annee, lu); }
  return { ...lu.donnees, maj: new Date(lu.le).toISOString(), erreur: f.erreur };
}

// Au démarrage du serveur : lit déjà l'année en cours pour que le premier affichage soit instantané.
export function prechauffer() {
  if (!process.env.PLANNING_URL && !process.env.PLANNING_FILE) return;
  const a = new Date().getFullYear();
  planningAnnee(a).then(() => planningAnnee(a + 1)).catch((e) => console.error('planning (préchauffage) :', e.message));
}

// Semaine ISO d'un jour « AAAA-MM-JJ ».
export function isoDe(iso) {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return { annee: t.getUTCFullYear(), semaine: Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7) };
}
