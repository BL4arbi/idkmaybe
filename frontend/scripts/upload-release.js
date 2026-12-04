/**
 * Envoie la release DÉJÀ construite (frontend/release) sur GitHub, sans passer par le navigateur
 * (le téléversement web échoue parfois sur le gros .exe : « Something went really wrong… »).
 * Ne reconstruit rien et ne change pas la version.
 *
 * Usage (PowerShell) :
 *   $env:GH_TOKEN = "<token GitHub : droit Contents: read/write sur BL4arbi/idkmaybe>"
 *   npm run upload
 *
 * La release est créée EN BROUILLON (ou réutilisée si le brouillon existe) : relire puis "Publish release"
 * sur https://github.com/BL4arbi/idkmaybe/releases. Relancer le script reprend les fichiers manquants.
 */
const fs = require('fs');
const path = require('path');

const OWNER = 'BL4arbi';
const REPO = 'idkmaybe';
const root = path.join(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const tag = `v${version}`;
const exe = `Tacquet-Hub-Setup-${version}.exe`;
const files = [exe, `${exe}.blockmap`, 'latest.yml'];
const token = process.env.GH_TOKEN;

const api = async (method, url, body, headers = {}) => {
  const res = await fetch(url.startsWith('http') ? url : `https://api.github.com/repos/${OWNER}/${REPO}${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'tacquet-hub-release', ...headers },
    body,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${method} ${url.slice(0, 80)} → ${res.status} ${json?.message || text.slice(0, 200)}`);
  return json;
};

(async () => {
  if (!token) throw new Error('GH_TOKEN absent. Dans PowerShell : $env:GH_TOKEN = "<votre token>" puis npm run upload');
  for (const f of files) if (!fs.existsSync(path.join(root, 'release', f))) throw new Error(`Fichier manquant : release/${f} (lancez d'abord npm run update)`);

  const list = await api('GET', '/releases?per_page=30');
  let rel = list.find((r) => r.tag_name === tag);
  if (rel && !rel.draft) throw new Error(`La release ${tag} est déjà publiée : rien à envoyer.`);
  if (!rel) {
    rel = await api('POST', '/releases', JSON.stringify({ tag_name: tag, name: tag, draft: true, generate_release_notes: false }), { 'Content-Type': 'application/json' });
    console.log(`Brouillon ${tag} créé.`);
  } else console.log(`Brouillon ${tag} existant réutilisé.`);

  const have = new Map((rel.assets || []).map((a) => [a.name, a]));
  for (const f of files) {
    const full = path.join(root, 'release', f);
    const size = fs.statSync(full).size;
    const old = have.get(f);
    if (old && old.state === 'uploaded' && old.size === size) { console.log(`✓ ${f} déjà envoyé`); continue; }
    if (old) await api('DELETE', `/releases/assets/${old.id}`);
    process.stdout.write(`↑ ${f} (${(size / 1048576).toFixed(1)} Mo)… `);
    const url = rel.upload_url.replace(/\{.*$/, '') + `?name=${encodeURIComponent(f)}`;
    await api('POST', url, fs.readFileSync(full), { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) });
    console.log('ok');
  }
  console.log(`\nTerminé. Relisez puis "Publish release" : https://github.com/${OWNER}/${REPO}/releases`);
})().catch((e) => { console.error('\nÉchec :', e.message); process.exit(1); });
