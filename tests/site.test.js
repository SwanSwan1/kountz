/**
 * Essai du dossier publié : node --test tests/site.test.js
 * Construit le site comme le fait .github/workflows/deploy.yml, sans rien publier.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ROOT, listReferences } = require('../scripts/build-site.js');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kountz-site-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8');

test('le workflow publie le dossier construit, pas tout le dépôt', () => {
  assert.match(workflow, /run: node scripts\/build-site\.js _site\r?\n/);
  assert.deepEqual([...workflow.matchAll(/^\s+path: '(.*)'\r?$/gm)].map(m => m[1]), ['_site']);
});

test('le dossier contient tout ce que le site utilise, et rien d\'autre', () => {
  // Même commande que le workflow
  execFileSync(process.execPath, ['scripts/build-site.js', path.join(base, '_site')], { cwd: ROOT });
  const site = path.join(base, '_site');
  const files = fs.readdirSync(site, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(site, path.join(e.parentPath, e.name)).replaceAll('\\', '/')).sort();

  const refs = listReferences(site);
  ['index.html', 'manifest.json', 'css/style.css', 'js/voice.js', 'icons/icon-512.svg'].forEach(f => assert.ok(refs.includes(f), f));
  refs.forEach(f => assert.ok(files.includes(f), `absent : ${f}`));
  // sw.js est chargé par app.js, il n'est cité ni par index.html ni par son propre cache
  assert.deepEqual(files, [...new Set([...refs, 'sw.js'])].sort());

  assert.deepEqual(fs.readdirSync(site).sort(), ['css', 'icons', 'index.html', 'js', 'manifest.json', 'sw.js']);
  assert.ok(!files.some(f => f.split('/').some(part => part.startsWith('.'))));
  assert.ok(!files.some(f => /\.md$|test/i.test(f)));
});

test('un fichier manquant fait échouer la construction', () => {
  const copy = path.join(base, 'copie');
  ['index.html', 'manifest.json', 'sw.js', 'css', 'js', 'icons', 'scripts']
    .forEach(f => fs.cpSync(path.join(ROOT, f), path.join(copy, f), { recursive: true }));
  fs.rmSync(path.join(copy, 'js/voice.js'));
  assert.throws(() => execFileSync(process.execPath, ['scripts/build-site.js', '_site'], { cwd: copy, stdio: 'pipe' }),
    /js\/voice\.js/);
});
