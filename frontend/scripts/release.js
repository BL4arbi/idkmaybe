/**
 * Nouvelle version du Hub : version +1, copie des apps à jour, installateur, commit et tag.
 *
 * Usage : npm run update
 *         npm run update -- --allow-dirty-apps   (accepte des apps sources non commitées : à éviter)
 *
 * Refuse de démarrer si le dépôt du Hub a des modifications non commitées, ou si une app source
 * (apps.sources.json) en a : sinon le code publié n'est pas dans Git. Après un build réussi, commite
 * « chore: vX.Y.Z » et pose le tag vX.Y.Z (jamais de push automatique).
 *
 * Donne les 3 fichiers à livrer sur https://github.com/BL4arbi/idkmaybe/releases :
 * l'installateur .exe, son .blockmap et latest.yml. Les Hubs installés le
 * proposent au démarrage (ou dans les 4 heures) : « Mettre à jour » →
 * pourcentage de téléchargement → installation → le Hub se rouvre.
 * Si la variable GH_TOKEN est définie (token GitHub, droit "Contents: write"),
 * la release est envoyée directement en brouillon.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkgPath = path.join(root, 'package.json');
const allowDirtyApps = process.argv.includes('--allow-dirty-apps');

const git = (args, cwd = root) => execSync(`git ${args}`, { cwd, encoding: 'utf8' }).trim();

// ── Avant tout : rien ne doit être non commité (sinon la release n'est pas reproductible) ──
const refus = [];
const sale = git('status --porcelain');
if (sale) refus.push(`Le dépôt du Hub a des modifications non commitées :\n${sale.split('\n').slice(0, 15).map((l) => '     ' + l).join('\n')}`);
const sources = JSON.parse(fs.readFileSync(path.join(root, 'apps.sources.json'), 'utf8'));
for (const [nom, dir] of Object.entries(sources)) {
  try {
    const s = git('status --porcelain -- .', dir);
    if (s && !allowDirtyApps) refus.push(`L'app « ${nom} » (${dir}) a des modifications non commitées (${s.split('\n').length} fichier(s)). Commitez-les, ou relancez avec --allow-dirty-apps.`);
  } catch (e) {
    refus.push(`L'app « ${nom} » (${dir}) : état Git illisible (${e.message.split('\n')[0]}).`);
  }
}
if (refus.length) {
  console.error('\n Release refusée :\n');
  for (const r of refus) console.error(` - ${r}\n`);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const [major, minor, patch] = pkg.version.split('.').map(Number);
const newVersion = `${major}.${minor}.${patch + 1}`;
if (git(`tag --list v${newVersion}`)) {
  console.error(`\n Release refusée : le tag v${newVersion} existe déjà (corrigez la version dans package.json).\n`);
  process.exit(1);
}
pkg.version = newVersion;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
console.log(`\n Version : ${major}.${minor}.${patch} → ${newVersion}\n`);

console.log(' Copie des applications…');
execSync('node scripts/sync-apps.js', { stdio: 'inherit', cwd: root });

console.log('\n Construction de l’installateur…\n');
const publish = process.env.GH_TOKEN ? 'always' : 'never';
execSync(`npx electron-builder --publish ${publish}`, { stdio: 'inherit', cwd: root });

const dir = path.join(root, 'release');
const exe = `Tacquet-Hub-Setup-${newVersion}.exe`;
const files = [exe, `${exe}.blockmap`, 'latest.yml'];
for (const f of files) {
  if (!fs.existsSync(path.join(dir, f))) throw new Error(`Fichier manquant : ${path.join(dir, f)}`);
}

// Le code publié = le code du tag. Le commit contient la version et le package-lock éventuellement mis à jour.
git('add package.json package-lock.json');
git(`commit -m "chore: v${newVersion}"`);
git(`tag v${newVersion}`);
const manifest = path.join(root, 'apps', 'manifest.json');
if (fs.existsSync(manifest)) {
  console.log('\n Apps embarquées (commit de chaque source) :');
  for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(manifest, 'utf8')))) console.log(`   ${k.padEnd(8)} ${String(v.version).padEnd(8)} ${v.commit}`);
}

console.log(`\n Terminé — Tacquet Hub ${newVersion}  (commit + tag v${newVersion} créés)`);
if (publish === 'always') {
  console.log(' Envoyé sur GitHub en brouillon : https://github.com/BL4arbi/idkmaybe/releases → "Publish release".');
} else {
  console.log(' → https://github.com/BL4arbi/idkmaybe/releases/new');
  console.log(` → Tag : v${newVersion}`);
  console.log(' → Téléverse ces 3 fichiers, puis "Publish release" :');
  for (const f of files) console.log(`     ${path.join(dir, f)}`);
}
console.log('\n Puis : git push --follow-tags\n');
