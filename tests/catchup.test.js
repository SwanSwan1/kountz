/**
 * Essais du rattrapage : node --test tests/catchup.test.js
 * Charge les vrais fichiers js/ dans un contexte isolé, avec horloge et stockage simulés.
 */
process.env.TZ = 'Europe/Paris';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

// Lit un fichier du projet, ou sa version publiée 2.9 dans l'historique git
const readNow = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const v29Files = new Map();
const readV29 = f => {
  if (!v29Files.has(f)) {
    v29Files.set(f, execFileSync('git', ['show', `8ac82bb:${f}`],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  }
  return v29Files.get(f);
};

function load(data, { read = readNow, files = ['catchup', 'store', 'objectives', 'session-day', 'stats', 'catchup-ui'] } = {}) {
  const clock = { now: 0 };
  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(clock.now); }
    static now() { return clock.now; }
  }
  const storage = new Map();
  if (data) storage.set('kountz_data', JSON.stringify(data));
  const context = vm.createContext({
    Date: FakeDate, console,
    UI: { escHtml: String },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    }
  });
  const code = files.map(f => read(`js/${f}.js`)).join('\n');
  const names = files.includes('catchup') ? 'CatchUp, Store, Objectives, SessionDay, Stats, CatchUpUI' : 'Store, Objectives, Stats';
  const api = vm.runInContext(`${code}\n;({ ${names} })`, context);
  // at('2026-12-24T20:00') : heure locale de Paris
  api.at = iso => { clock.now = new Date(iso).getTime(); };
  api.raw = () => JSON.parse(storage.get('kountz_data'));
  return api;
}

const objective = (startDate, durationDays, extra = {}) => ({
  id: 'o1', name: 'Pompes', dailyTarget: 20, maxPerSet: 20, restMinutes: 1, distribution: 'uniform',
  startDate, durationDays, active: true, ...extra
});
const oldSession = (date, completed = true) => ({
  id: 's' + date, objectiveId: 'o1', date, totalDone: completed ? 20 : 0, completed,
  sets: [{ planned: 20, actual: completed ? 20 : null, completedAt: completed ? '20:00' : null }]
});
const seed = (obj, sessions = []) => ({ objectives: [obj], sessions, counters: [], counterEntries: [] });
const plain = v => JSON.parse(JSON.stringify(v));

// Fait une série, comme l'application : affichage, puis enregistrement
function doSet(k) {
  const decision = k.SessionDay.resolve('o1');
  assert.equal(decision.status, 'ready');
  const next = k.Objectives.getNextSetIndex(k.SessionDay.getSession('o1'));
  return k.SessionDay.recordSet('o1', next, null);
}

// Fait toute la séance d'un jour, puis quitte l'écran
function doSession(k, date) {
  if (date) k.SessionDay.pick('o1', date);
  let s;
  do { s = doSet(k); } while (!s.completed);
  k.SessionDay.clearUnless(null);
  return s;
}

test('jour manqué puis rattrapé le lendemain soir', () => {
  const k = load(seed(objective('2026-12-20', 10), [oldSession('2026-12-20'), oldSession('2026-12-21')]));
  k.at('2026-12-23T20:00');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), ['2026-12-22']);
  doSession(k);
  const s = doSession(k, '2026-12-22');
  assert.equal(s.date, '2026-12-22');
  assert.equal(s.sets[0].completedOn, '2026-12-23');
  assert.equal(s.sets[0].completedAt, '20:00');
  const c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.daysCompleted, c.daysCaughtUp, c.daysMissed], [4, 1, 0]);
  // Le streak n'est pas réparé par un rattrapage tardif
  assert.deepEqual(plain(k.Store.getStreak('o1')), { current: 1, best: 2 });
});

test('00 h 01 : choix proposé, compté pour hier, le soir reste libre, streak gardé', () => {
  const k = load(seed(objective('2026-12-23', 10), [oldSession('2026-12-23')]));
  k.at('2026-12-25T00:01');
  assert.equal(k.SessionDay.resolve('o1').status, 'choice');
  const s = doSession(k, '2026-12-24');
  assert.equal(s.date, '2026-12-24');
  assert.equal(s.sets[0].completedOn, '2026-12-25');
  assert.equal(s.sets[0].completedAt, '00:01');
  assert.equal(k.Store.getChallengeInfo('o1').daysCaughtUp, 0);
  assert.equal(k.Store.getChallengeInfo('o1').daysMissed, 0);
  assert.equal(k.Store.getStreak('o1').current, 2);
  k.at('2026-12-25T20:00');
  assert.deepEqual(plain(k.SessionDay.resolve('o1')), { status: 'ready', date: '2026-12-25' });
  assert.equal(k.Store.getTodaySession('o1'), null);
  doSession(k);
  assert.equal(k.Store.getStreak('o1').current, 3);
});

test('00 h 01 : compté pour aujourd\'hui, la veille se rattrape le soir', () => {
  const k = load(seed(objective('2026-12-24', 10)));
  k.at('2026-12-25T00:01');
  const s = doSession(k, '2026-12-25');
  assert.equal(s.date, '2026-12-25');
  assert.equal('completedOn' in s.sets[0], false);
  k.at('2026-12-25T20:00');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), ['2026-12-24']);
  doSession(k, '2026-12-24');
  assert.equal(k.Store.getChallengeInfo('o1').daysMissed, 0);
});

test('limite : 3 h 59 propose hier, 4 h 00 ne propose plus', () => {
  const k = load(seed(objective('2026-12-24', 10)));
  k.at('2026-12-25T03:59');
  assert.equal(k.SessionDay.resolve('o1').status, 'choice');
  k.at('2026-12-25T04:00');
  assert.deepEqual(plain(k.SessionDay.resolve('o1')), { status: 'ready', date: '2026-12-25' });
  assert.equal(k.Store.getMissedDays('o1').length, 1);
  assert.equal(k.CatchUp.isOnTime(doSession(k, '2026-12-24')), false);
});

test('pas de choix la nuit si la veille est faite, ou hors du défi', () => {
  const done = load(seed(objective('2026-12-24', 10), [oldSession('2026-12-24')]));
  done.at('2026-12-25T00:30');
  assert.equal(done.SessionDay.resolve('o1').status, 'ready');
  const first = load(seed(objective('2026-12-25', 10)));
  first.at('2026-12-25T00:30');
  assert.equal(first.SessionDay.resolve('o1').status, 'ready');
});

test('exercice lancé à 23 h 58 et fini à 00 h 05 : compté pour la veille', () => {
  const k = load(seed(objective('2026-12-24', 1)));
  k.at('2026-12-24T23:58');
  k.SessionDay.resolve('o1');
  k.at('2026-12-25T00:05');
  const s = k.SessionDay.recordSet('o1', 0, null);
  assert.equal(s.date, '2026-12-24');
  // L'écran « terminé » s'affiche une fois, puis le jour visé s'oublie
  assert.deepEqual(plain(k.SessionDay.resolve('o1')), { status: 'ready', date: '2026-12-24' });
  assert.equal(k.SessionDay.resolve('o1').status, 'finished');
  const c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.isSuccess, c.daysCaughtUp], [true, 0]);
});

test('écran ouvert à 23 h 50 sans rien faire : la question est posée après minuit', () => {
  const k = load(seed(objective('2026-12-24', 10)));
  k.at('2026-12-24T23:50');
  k.SessionDay.resolve('o1');
  k.at('2026-12-25T00:05');
  assert.equal(k.SessionDay.isStale('o1'), true);
  assert.equal(k.SessionDay.resolve('o1').status, 'choice');
});

test('« hier » choisi à 00 h 30, application laissée ouverte : à 20 h, c\'est aujourd\'hui', () => {
  const k = load(seed(objective('2026-12-24', 10)));
  k.at('2026-12-25T00:30');
  k.SessionDay.pick('o1', '2026-12-24');
  doSet(k);
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-24'); // écran « terminé »
  k.at('2026-12-25T20:00');
  assert.equal(k.SessionDay.isStale('o1'), true);
  assert.equal(doSet(k).date, '2026-12-25');
  assert.equal(k.Store.getStreak('o1').current, 2);
});

test('trois séries à 23 h 50, 00 h 05 et 20 h : celle du soir va au jour en cours', () => {
  const k = load(seed(objective('2026-12-24', 10, { type: 'timed', setsPerDay: 3, repsPerSet: 5 })));
  k.at('2026-12-24T23:50');
  assert.equal(doSet(k).date, '2026-12-24');
  k.at('2026-12-25T00:05');
  assert.equal(doSet(k).date, '2026-12-24'); // séance entamée : elle continue sans question
  k.at('2026-12-25T03:59');
  assert.equal(k.SessionDay.isStale('o1'), false);
  k.at('2026-12-25T04:00');
  assert.equal(k.SessionDay.isStale('o1'), true);
  k.at('2026-12-25T20:00');
  assert.equal(doSet(k).date, '2026-12-25');
  assert.equal(k.CatchUp.isUnfinished(k.Store.getSessionForDate('o1', '2026-12-24')), true);
});

test('« hier » choisi mais inachevé s\'oublie à 4 h', () => {
  const k = load(seed(objective('2026-12-24', 10, { type: 'timed', setsPerDay: 2, repsPerSet: 5 })));
  k.at('2026-12-25T03:50');
  k.SessionDay.pick('o1', '2026-12-24');
  doSet(k);
  k.at('2026-12-25T04:01');
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-25');
});

test('rattrapage choisi un autre jour : oublié le lendemain', () => {
  const k = load(seed(objective('2026-12-20', 10)));
  k.at('2026-12-24T20:00');
  k.SessionDay.pick('o1', '2026-12-21');
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-21');
  k.at('2026-12-25T20:00');
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-25');
});

test('ouvrir un jour manqué sans rien faire n\'enregistre rien', () => {
  const k = load(seed(objective('2026-12-20', 10)));
  k.at('2026-12-24T20:00');
  k.SessionDay.pick('o1', '2026-12-21');
  k.SessionDay.resolve('o1');
  k.SessionDay.getSession('o1');
  assert.equal(k.Store.getSessions().length, 0);
});

const MWF = { activeDays: [1, 3, 5] };

test('jours de repos : défi lundi, mercredi, vendredi fait à 100 % = réussi', () => {
  // Du lundi 7 au dimanche 20 décembre 2026
  const done = ['07', '09', '11', '14', '16', '18'].map(d => oldSession('2026-12-' + d));
  const k = load(seed(objective('2026-12-07', 14, MWF), done));
  k.at('2026-12-18T21:00');
  assert.equal(k.Store.getChallengeInfo('o1').isSuccess, true);
  k.at('2026-12-19T00:30');
  assert.equal(k.SessionDay.resolve('o1').status, 'ready');
  k.at('2026-12-20T00:30'); // nuit après un jour de repos : pas de question
  assert.deepEqual(plain(k.SessionDay.resolve('o1')), { status: 'ready', date: '2026-12-20' });
  k.at('2026-12-22T20:00');
  const c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.daysMissed, c.isSuccess, c.plannedDays, c.completionRate], [0, true, 6, 100]);
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), []);
});

test('jours de repos : on peut rattraper lundi le mardi, jour de repos', () => {
  const k = load(seed(objective('2026-12-07', 7, MWF), [oldSession('2026-12-09'), oldSession('2026-12-11')]));
  k.at('2026-12-12T20:00');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), ['2026-12-07']);
  doSession(k, '2026-12-07');
  const c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.daysMissed, c.daysCaughtUp, c.isSuccess], [0, 1, true]);
  assert.equal(k.Store.getStreak('o1').current, 2);
});

test('m1 : séance entamée un jour de repos, continuée pour la veille jusqu\'à 4 h', () => {
  const timed = { type: 'timed', setsPerDay: 3, repsPerSet: 5 };
  // Mardi 22 décembre 2026 : repos
  const k = load(seed(objective('2026-12-21', 14, { ...MWF, ...timed }), [oldSession('2026-12-21')]));
  k.at('2026-12-22T23:50');
  assert.equal(doSet(k).date, '2026-12-22');
  k.at('2026-12-23T00:05');
  assert.equal(k.SessionDay.isStale('o1'), false);
  k.SessionDay.clearUnless(null); // même après avoir quitté l'écran
  assert.equal(doSet(k).date, '2026-12-22');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), []);
  k.at('2026-12-23T04:00');
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-23');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), []);
  assert.equal(k.CatchUpUI.dayBanner('o1', '2026-12-23'), ''); // un repos n'est pas proposé à la reprise
});

test('m1 : repos sans séance, ou séance de repos terminée : pas de retour à la veille', () => {
  for (const sessions of [[], [oldSession('2026-12-22')], [oldSession('2026-12-22', false)]]) {
    const k = load(seed(objective('2026-12-22', 14, MWF), sessions));
    k.at('2026-12-23T00:05');
    assert.deepEqual(plain(k.SessionDay.resolve('o1')), { status: 'ready', date: '2026-12-23' });
  }
});

test('m2 : exercice lancé à 3 h 55 et fini à 4 h 03 : gardé pour la veille, streak compris', () => {
  const k = load(seed(objective('2026-12-23', 10, { type: 'routine', setsPerDay: 1, segments: [] }), [oldSession('2026-12-23')]));
  k.at('2026-12-25T03:55');
  k.SessionDay.pick('o1', '2026-12-24');
  k.SessionDay.resolve('o1');
  k.SessionDay.markStart('o1');
  k.at('2026-12-25T04:03');
  const s = k.SessionDay.recordSet('o1', 0, 1);
  assert.deepEqual(plain(s.sets[0]), {
    planned: 1, actual: 1, completedAt: '04:03', completedOn: '2026-12-25', startedAt: '2026-12-25T03:55'
  });
  assert.equal(s.date, '2026-12-24');
  assert.equal(k.CatchUp.isCaughtUp(s), false);
  assert.deepEqual(plain(k.Store.getStreak('o1')), { current: 2, best: 2 });
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-24'); // écran « terminé »
  assert.equal(k.CatchUpUI.doneTitle('o1', '2026-12-24', ''), 'Séance d\'hier terminée !');
  assert.doesNotMatch(k.CatchUpUI.dayBanner('o1', '2026-12-24'), /Rattrapage/);
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-25');
});

test('m2 : lancé après 4 h, le rattrapage reste un rattrapage ; l\'heure notée ne sert qu\'une fois', () => {
  const k = load(seed(objective('2026-12-24', 10, { type: 'timed', setsPerDay: 2, repsPerSet: 5 })));
  k.at('2026-12-25T03:55');
  k.SessionDay.pick('o1', '2026-12-24');
  k.SessionDay.markStart('o1');
  k.at('2026-12-25T04:03');
  k.SessionDay.recordSet('o1', 0, 5);
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-25'); // passé 4 h, la suite est pour aujourd'hui
  k.SessionDay.pick('o1', '2026-12-24');
  k.SessionDay.markStart('o1');
  k.at('2026-12-25T04:10');
  const s = k.SessionDay.recordSet('o1', 1, 5);
  assert.equal('startedAt' in s.sets[1], false);
  assert.equal(k.CatchUp.isCaughtUp(s), true);
});

test('m3 : défi sans aucun jour d\'exercice : ni échec, ni rattrapage proposé', () => {
  // Samedi 19 et dimanche 20 décembre 2026, exercice en semaine
  const k = load(seed(objective('2026-12-19', 2, { activeDays: [1, 2, 3, 4, 5] })));
  k.at('2026-12-22T20:00');
  const c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.plannedDays, c.daysMissed, c.isSuccess], [0, 0, false]);
  const html = k.CatchUpUI.challengeResult(c) + k.CatchUpUI.finishedSection() + k.CatchUpUI.catchUpButton('o1', true);
  assert.match(html, /Aucun jour d'exercice/);
  assert.doesNotMatch(html, /[Rr]attrap|réussi/);
});

test('aucune séance enregistrée ne change de jour ni de contenu', () => {
  // Séances telles que les écrit la 2.10 : normales, de nuit, rattrapées, entamées
  const withSet = (date, extra) => {
    const s = oldSession(date);
    Object.assign(s.sets[0], extra);
    return s;
  };
  const sessions = [oldSession('2026-12-14'), withSet('2026-12-15', { completedAt: '03:59', completedOn: '2026-12-16' }),
    withSet('2026-12-16', { completedAt: '04:03', completedOn: '2026-12-17' }),
    withSet('2026-12-17', { completedAt: '01:00', completedOn: '2026-12-20' }), oldSession('2026-12-18', false)];
  const data = seed(objective('2026-12-14', 10), sessions);
  const k = load(data);
  k.at('2026-12-19T03:55');
  k.SessionDay.resolve('o1');
  k.Store.getChallengeInfo('o1');
  k.Store.getStreak('o1');
  assert.deepEqual(k.raw(), data);
  assert.deepEqual(sessions.map(s => k.CatchUp.isCaughtUp(s)), [false, false, true, true, false]);
  k.SessionDay.pick('o1', '2026-12-18');
  doSet(k);
  assert.deepEqual(k.raw().sessions.slice(0, 4), sessions.slice(0, 4));
  assert.deepEqual(k.raw().sessions.map(s => s.date), sessions.map(s => s.date));
});

test('sans rattrapage : manqués, taux, streak et calendrier identiques à la 2.9', t => {
  const files = ['store', 'objectives', 'stats'];
  try { readV29('js/store.js'); } catch (e) { t.skip('version 2.9 absente de l\'historique git'); return; }
  let seedValue = 20261225;
  const rnd = n => { seedValue = (seedValue * 1103515245 + 12345) % 2147483648; return Math.floor(seedValue / 65536) % n; };
  const addDays = load().CatchUp.addDays;
  let compared = 0, dst = 0;
  for (let i = 0; i < 2000; i++) {
    const start = addDays('2026-01-01', rnd(365));
    const duration = 1 + rnd(60);
    const days = [0, 1, 2, 3, 4, 5, 6].filter(() => rnd(3) > 0);
    const rate = 1 + rnd(10);
    const sessions = [];
    const last = rnd(80);
    for (let d = 0; d <= last; d++) {
      const date = addDays(start, d);
      const planned = days.length === 0 || days.includes(new Date(date + 'T12:00:00').getDay());
      if (planned ? (rate === 10 || rnd(10) < rate) : rnd(12) === 0) sessions.push(oldSession(date, rnd(15) > 0 || rate === 10));
    }
    const data = seed(objective(start, duration, { activeDays: days.length ? days : null }), sessions);
    const now = `${addDays(start, last)}T${String(rnd(24)).padStart(2, '0')}:30`;
    const k = load(data), v29 = load(data, { read: readV29, files });
    k.at(now); v29.at(now);
    const a = plain(k.Store.getChallengeInfo('o1')), b = plain(v29.Store.getChallengeInfo('o1'));
    assert.deepEqual(plain(k.Store.getStreak('o1')), plain(v29.Store.getStreak('o1')));
    if (a.endDate !== b.endDate) {
      // Seul écart admis : la 2.9 perd le dernier jour au passage à l'heure d'été
      assert.ok(start <= '2026-03-29' && a.endDate >= '2026-03-29' && a.endDate === addDays(b.endDate, 1));
      dst++;
      continue;
    }
    for (const key of Object.keys(b)) assert.equal(a[key], b[key], `${key} ${start} ${duration} ${days} ${now}`);
    assert.equal(a.daysCaughtUp, 0);
    assert.equal(k.Store.getMissedDays('o1').length, b.daysMissed);
    if (now.slice(0, 10) > b.endDate && b.daysCompleted > 0) assert.equal(a.isSuccess, b.daysMissed === 0);
    const [y, m] = now.split('-').map(Number);
    assert.deepEqual(plain(k.Stats.getCalendarData('o1', y, m - 1)), plain(v29.Stats.getCalendarData('o1', y, m - 1)));
    compared++;
  }
  t.diagnostic(`${compared} défis identiques, ${dst} à cheval sur l'heure d'été`);
  assert.ok(compared > 1500);
});

test('écran resté ouvert jusqu\'au lendemain soir : à réafficher', () => {
  const k = load(seed(objective('2026-12-24', 10)));
  k.at('2026-12-24T20:00');
  k.SessionDay.resolve('o1');
  k.at('2026-12-25T20:00');
  assert.equal(k.SessionDay.isStale('o1'), true);
  assert.equal(k.SessionDay.resolve('o1').date, '2026-12-25');
});

test('changements d\'heure : aucun jour perdu ni doublé', () => {
  // Été : nuit du 28 au 29 mars 2026
  const k = load(seed(objective('2026-03-27', 5)));
  k.at('2026-04-02T12:00');
  assert.equal(k.Store.getChallengeEndDate(k.Store.getObjective('o1')), '2026-03-31');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')),
    ['2026-03-27', '2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31']);
  k.at('2026-03-29T00:30');
  doSession(k, '2026-03-28');
  k.at('2026-03-29T03:30');
  doSession(k);
  assert.equal(k.Store.getStreak('o1').current, 2);
  // Hiver : nuit du 24 au 25 octobre 2026
  const h = load(seed(objective('2026-10-23', 4)));
  h.at('2026-10-28T00:30');
  assert.deepEqual(plain(h.Store.getMissedDays('o1')), ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26']);
});

test('défi terminé : non réussi, puis réussi grâce aux rattrapages', () => {
  const k = load(seed(objective('2026-12-01', 3), [oldSession('2026-12-02')]));
  k.at('2026-12-10T20:00');
  assert.equal(k.SessionDay.resolve('o1').status, 'finished');
  assert.equal(k.Store.getFinishedChallenges().length, 1);
  let c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.isFinished, c.isSuccess, c.daysMissed], [true, false, 2]);
  doSession(k, '2026-12-01');
  doSession(k, '2026-12-03');
  c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.isSuccess, c.daysMissed, c.daysCompleted, c.daysCaughtUp, c.completionRate], [true, 0, 3, 2, 100]);
});

test('anciennes données : lues à l\'identique, jamais réécrites', () => {
  const data = seed(objective('2026-12-20', 10), [oldSession('2026-12-20'), oldSession('2026-12-21'), oldSession('2026-12-22', false)]);
  const k = load(data);
  k.at('2026-12-23T12:00');
  const c = k.Store.getChallengeInfo('o1');
  assert.deepEqual([c.daysCompleted, c.daysCaughtUp, c.daysMissed], [2, 0, 1]);
  assert.equal(k.Store.getStreak('o1').best, 2);
  assert.deepEqual(k.raw(), data);
  // Séance normale : même forme qu'avant ; rattrapage : réutilise la session vide existante
  const s = doSession(k);
  assert.deepEqual(Object.keys(s.sets[0]), ['planned', 'actual', 'completedAt']);
  doSession(k, '2026-12-22');
  const after = k.raw();
  assert.equal(after.sessions.length, 4);
  assert.deepEqual(after.sessions.slice(0, 2), data.sessions.slice(0, 2));
});

test('séance importée sans liste de séries : lue sans planter', () => {
  const broken = { id: 'x', objectiveId: 'o1', date: '2026-12-22', totalDone: 20, completed: true };
  const k = load(seed(objective('2026-12-22', 10), [broken]));
  k.at('2026-12-22T20:00');
  assert.equal(k.Store.getStreak('o1').current, 1);
  assert.equal(k.Store.getChallengeInfo('o1').daysCaughtUp, 0);
});

test('objectif sans durée : seule la veille se rattrape', () => {
  const k = load(seed(objective('2026-12-01', null)));
  k.at('2026-12-25T00:10');
  assert.deepEqual(plain(k.Store.getMissedDays('o1')), ['2026-12-24']);
  assert.equal(k.SessionDay.resolve('o1').status, 'choice');
});

test('séances minutées et routines : créées pour le jour visé', () => {
  for (const type of ['timed', 'routine']) {
    const k = load(seed(objective('2026-12-20', 10, { type, setsPerDay: 2, repsPerSet: 5, segments: [] })));
    k.at('2026-12-23T20:00');
    const s = doSession(k, '2026-12-21');
    assert.deepEqual([s.type, s.date, s.completed, k.CatchUp.isCaughtUp(s)], [type, '2026-12-21', true, true]);
  }
});

test('calendrier : jour rattrapé marqué sur la bonne case', () => {
  const k = load(seed(objective('2026-12-20', 10), [oldSession('2026-12-20')]));
  k.at('2026-12-22T20:00');
  doSession(k, '2026-12-21');
  const cells = k.Stats.getCalendarData('o1', 2026, 11).weeks.flat().filter(Boolean);
  assert.equal(cells.find(c => c.day === 20).status, 'complete');
  assert.equal(cells.find(c => c.day === 21).status, 'caughtup');
  assert.equal(cells.find(c => c.day === 22).status, 'none');
});

test('hors ligne : chaque script de index.html est dans le cache', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const scripts = [...read('index.html').matchAll(/src="(js\/[^"]+)"/g)].map(m => m[1]);
  scripts.forEach(f => assert.ok(read('sw.js').includes(`'./${f}'`), f));
});
