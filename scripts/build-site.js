/**
 * build-site.js - Prépare le dossier à publier : uniquement les fichiers du site
 * Usage : node scripts/build-site.js <dossier de sortie, absent ou vide>
 * Utilisé par .github/workflows/deploy.yml et par tests/site.test.js.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SITE = ['index.html', 'manifest.json', 'sw.js', 'css', 'js', 'icons'];

/**
 * Fichiers locaux cités par index.html, le cache de sw.js, le manifeste, les scripts et les styles
 */
function listReferences(dir) {
  const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
  const refs = [...read('index.html').matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);

  const assets = read('sw.js').match(/const ASSETS = \[([\s\S]*?)\]/);
  if (!assets) throw new Error('Liste ASSETS introuvable dans sw.js');
  refs.push(...[...assets[1].matchAll(/'([^']+)'/g)].map(m => m[1]));

  const manifest = JSON.parse(read('manifest.json'));
  refs.push(manifest.start_url, ...manifest.icons.map(i => i.src));

  const scripts = ['sw.js', ...fs.readdirSync(path.join(dir, 'js')).map(f => 'js/' + f)];
  scripts.forEach(f => refs.push(...[...read(f).matchAll(/['"`](\.\/[\w./-]+\.\w+)['"`]/g)].map(m => m[1])));

  fs.readdirSync(path.join(dir, 'css')).forEach(f => {
    [...read('css/' + f).matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].forEach(m => {
      refs.push(/^(data:|https?:|#)/.test(m[1]) ? m[1] : path.posix.join('css', m[1]));
    });
  });

  const local = refs.filter(r => !/^(https?:|data:|#)/.test(r))
    .map(r => path.posix.normalize(r.split(/[?#]/)[0]))
    .map(r => (r === './' || r === '.' ? 'index.html' : r));
  return [...new Set(local)].sort();
}

function buildSite(outDir) {
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    throw new Error(`Le dossier de sortie n'est pas vide : ${outDir}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  SITE.forEach(f => fs.cpSync(path.join(ROOT, f), path.join(outDir, f), { recursive: true }));

  const missing = listReferences(outDir).filter(f => !fs.existsSync(path.join(outDir, f)));
  if (missing.length > 0) throw new Error(`Fichiers cités mais absents : ${missing.join(', ')}`);
}

if (require.main === module) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error('Usage : node scripts/build-site.js <dossier de sortie>');
    process.exit(1);
  }
  buildSite(path.resolve(outDir));
  console.log(`Site prêt dans ${outDir}`);
}

module.exports = { ROOT, listReferences, buildSite };
