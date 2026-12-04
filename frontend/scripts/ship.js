/**
 * Livraison en une commande : commit des dépôts modifiés (Hub + apps embarquées), contrôle des icônes,
 * puis nouvelle version du Hub (scripts/release.js), et en option envoi.
 *
 * Usage (depuis frontend) :
 *   npm run ship                          demande le message de commit (Entrée = message par défaut)
 *   npm run ship -- -m "feat: ..."        message donné, aucune question
 *   npm run ship -- --dry                 montre ce qui serait commité, ne change rien
 *   npm run ship -- --push                pousse ensuite les commits et le tag (git push --follow-tags)
 *   npm run ship -- --upload              envoie ensuite l'installateur en brouillon sur GitHub (GH_TOKEN requis)
 *
 * Garde-fous : rien n'est commité si un fichier sensible est dans la liste (.env, clés, identifiants,
 * planning, données Excel, gros fichiers). Le push et l'envoi ne se font que sur demande explicite.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { execFileSync, spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const dry = flag('--dry');
const mIdx = args.indexOf('-m');
let message = mIdx >= 0 ? args[mIdx + 1] : null;

const git = (cwd, ...a) => execFileSync('git', ['-c', 'core.quotepath=false', ...a], { cwd, encoding: 'utf8' }).trim();
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const fail = (txt) => { console.error(`\n Livraison arrêtée : ${txt}\n`); process.exit(1); };

// Fichiers qui ne doivent jamais partir dans Git (dépôt public).
const INTERDITS = [
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/i, 'fichier .env'],
  [/(^|\/)(planning|qhse-lecture)\.env$/i, 'configuration serveur'],
  [/\.(pem|key|pfx|p12)$/i, 'clé ou certificat'],
  [/(^|\/)db-config\.js$/i, 'identifiants base de données'],
  [/\.xlsx?$/i, 'classeur Excel (données réelles)'],
  [/(^|\/)(dist|release|node_modules)\//i, 'dossier généré'],
];
const GROS = 20 * 1024 * 1024;

// Dépôt du Hub + chaque app source (apps.sources.json). Un dossier source peut être un sous-dossier d'un dépôt.
const sources = JSON.parse(fs.readFileSync(path.join(root, 'apps.sources.json'), 'utf8'));
const depots = [{ nom: 'hub', dir: path.join(root, '..'), pathspec: '.' },
  ...Object.entries(sources).map(([nom, dir]) => ({ nom, dir, pathspec: '.' }))];

// ── 1. Icônes : toutes les apps doivent embarquer exactement l'icône du Hub ──
const iconeHub = path.join(root, 'asset', 'icon.ico');
const iconesApps = { measure: 'icon.ico', qhse: 'assets/icon.ico', tracker: 'asset/icon.ico' };
const refHub = md5(iconeHub);
const ecarts = [];
for (const [nom, rel] of Object.entries(iconesApps)) {
  if (!sources[nom]) continue;
  const f = path.join(sources[nom], rel);
  if (!fs.existsSync(f)) ecarts.push(`${nom} : ${f} introuvable`);
  else if (md5(f) !== refHub) ecarts.push(`${nom} : ${f} est différent de l'icône du Hub (copiez ${iconeHub})`);
}
if (ecarts.length) fail(`icônes différentes :\n   - ${ecarts.join('\n   - ')}`);
console.log(' Icônes : identiques dans le Hub et toutes les apps.');

// ── 2. Ce qui doit être commité ──
const aCommiter = [];
for (const d of depots) {
  let sale;
  try { sale = git(d.dir, 'status', '--porcelain', '--', d.pathspec); } catch (e) { fail(`${d.nom} : état Git illisible (${String(e.message).split('\n')[0]})`); }
  if (!sale) { console.log(` ${d.nom.padEnd(8)} propre`); continue; }
  const lignes = sale.split('\n');
  const fichiers = lignes.map((l) => l.slice(3).replace(/^"|"$/g, '').replace(/.* -> /, ''));
  const top = git(d.dir, 'rev-parse', '--show-toplevel');
  const problemes = [];
  for (const [i, f] of fichiers.entries()) {
    const nouveau = /^(\?\?|A)/.test(lignes[i]);   // un fichier déjà suivi par Git est seulement signalé
    for (const [re, why] of INTERDITS) {
      if (!re.test(f)) continue;
      if (nouveau) problemes.push(`${f} (${why})`);
      else console.log(`   ! ${d.nom} : ${f} (${why}) est déjà suivi par Git et sera commité modifié`);
    }
    try {
      const p = path.join(top, f);
      if (fs.statSync(p).isFile() && fs.statSync(p).size > GROS) problemes.push(`${f} (plus de 20 Mo)`);
    } catch { /* supprimé */ }
  }
  if (problemes.length) fail(`${d.nom} : fichiers à ne pas commiter :\n   - ${problemes.join('\n   - ')}\n   Ajoutez-les au .gitignore ou retirez-les, puis relancez.`);
  console.log(` ${d.nom.padEnd(8)} ${fichiers.length} fichier(s) à commiter`);
  aCommiter.push({ ...d, n: fichiers.length });
}

(async () => {
  if (aCommiter.length && !message && !dry) {
    const def = `chore: livraison du ${new Date().toLocaleDateString('fr-FR')}`;
    if (process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      message = await new Promise((r) => rl.question(`\n Message de commit [${def}] : `, (a) => { rl.close(); r(a.trim()); }));
    }
    message = message || def;
  }
  if (dry) { console.log('\n --dry : rien n\'a été modifié.\n'); return; }

  for (const d of aCommiter) {
    git(d.dir, 'add', '-A', '--', d.pathspec);
    git(d.dir, 'commit', '-m', `${message}\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`);
    console.log(` ${d.nom.padEnd(8)} commité : ${git(d.dir, 'log', '-1', '--format=%h %s').split('\n')[0]}`);
  }

  // ── 3. Nouvelle version du Hub (copie des apps, installateur, commit de version, tag) ──
  const r = spawnSync(process.execPath, [path.join(__dirname, 'release.js')], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) fail('la release a échoué (voir ci-dessus). Les commits ci-dessus restent faits.');

  if (flag('--upload')) {
    if (!process.env.GH_TOKEN) console.log('\n --upload ignoré : GH_TOKEN absent. Lancez ensuite : $env:GH_TOKEN="..." ; npm run upload');
    else spawnSync(process.execPath, [path.join(__dirname, 'upload-release.js')], { cwd: root, stdio: 'inherit' });
  }
  if (flag('--push')) {
    for (const d of depots) {
      try { git(d.dir, 'push', '--follow-tags'); console.log(` ${d.nom.padEnd(8)} poussé`); } catch (e) { console.error(` ${d.nom} : push refusé (${String(e.message).split('\n')[0]})`); }
    }
  } else {
    console.log(' Pour publier le code : npm run ship -- --push, ou git push --follow-tags dans chaque dépôt.\n');
  }
})();
