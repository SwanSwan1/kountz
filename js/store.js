/**
 * store.js - Gestion du stockage local pour Kountz
 * Utilise localStorage avec sérialisation JSON
 */

const Store = (() => {
  const STORAGE_KEY = 'kountz_data';
  const DEFAULT_SETS_PER_DAY = 3;

  // Structure par défaut
  const defaultData = {
    objectives: [],
    sessions: [],
    counters: [],
    counterEntries: []
  };

  // Cache en mémoire pour éviter de parser le JSON à chaque accès
  let _cache = null;

  /**
   * Génère un UUID v4 simple
   */
  function generateId() {
    return 'xxxx-xxxx-xxxx'.replace(/x/g, () =>
      Math.floor(Math.random() * 16).toString(16)
    );
  }

  /**
   * Retourne la date du jour au format YYYY-MM-DD
   */
  function today() {
    return toDateStr(new Date());
  }

  /**
   * Formate un objet Date en YYYY-MM-DD (heure locale, pas UTC)
   */
  function toDateStr(d) {
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  /**
   * Convertit une chaîne YYYY-MM-DD en Date locale (minuit)
   */
  function parseDateStr(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  /**
   * Indique si une date est un jour d'exercice pour l'objectif.
   * `activeDays` = liste de jours de semaine (0 = dimanche … 6 = samedi) ;
   * absent ou vide = tous les jours.
   */
  function isExerciseDay(obj, dateStr) {
    if (!obj || !Array.isArray(obj.activeDays) || obj.activeDays.length === 0) return true;
    return obj.activeDays.indexOf(parseDateStr(dateStr || today()).getDay()) !== -1;
  }

  /**
   * Migrations appliquées au chargement des données
   */
  function migrate(data) {
    (data.objectives || []).forEach(obj => {
      // v2.7 : le programme prescrit passe à 5 jours d'exercice par semaine (lundi → vendredi)
      const isPrescription = (obj.adjustables || []).some(a => a.key === 'mlReps');
      if (isPrescription && obj.activeDays === undefined) {
        obj.activeDays = PRESCRIPTION_DAYS.slice();
        obj.tips = (obj.tips || []).map(t => t.indexOf('Rythme :') === 0 ? PRESCRIPTION_RHYTHM_TIP : t);
      }
    });
    return data;
  }

  /**
   * Charge toutes les données depuis localStorage (avec cache mémoire)
   */
  function loadAll() {
    if (_cache) return _cache;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) { _cache = { ...defaultData }; return _cache; }
      const parsed = JSON.parse(raw);
      // Fusionne avec les valeurs par défaut pour gérer les migrations
      _cache = migrate({ ...defaultData, ...parsed });
      return _cache;
    } catch (e) {
      console.error('Erreur de chargement des données:', e);
      _cache = { ...defaultData };
      return _cache;
    }
  }

  /**
   * Sauvegarde toutes les données dans localStorage
   */
  function saveAll(data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      _cache = data;
    } catch (e) {
      console.error('Erreur de sauvegarde des données:', e);
    }
  }

  // --- Objectifs ---

  function getObjectives() {
    return loadAll().objectives;
  }

  function getActiveObjectives() {
    return loadAll().objectives.filter(o => o.active && !o.archived && !isChallengeExpired(o));
  }

  /**
   * Retourne les objectifs archivés (masqués de l'accueil, stats conservées)
   */
  function getArchivedObjectives() {
    return loadAll().objectives.filter(o => o.archived);
  }

  /**
   * Archive un objectif (le retire de la liste active sans perdre ses données)
   */
  function archiveObjective(id) {
    const data = loadAll();
    const obj = data.objectives.find(o => o.id === id);
    if (obj) {
      obj.archived = true;
      saveAll(data);
    }
    return obj;
  }

  /**
   * Réactive un objectif archivé (le remet dans la liste active)
   */
  function unarchiveObjective(id) {
    const data = loadAll();
    const obj = data.objectives.find(o => o.id === id);
    if (obj) {
      obj.archived = false;
      saveAll(data);
    }
    return obj;
  }

  /**
   * Vérifie si un défi à durée limitée est terminé (date dépassée)
   */
  function isChallengeExpired(obj) {
    if (!obj.durationDays || !obj.startDate) return false;
    const end = getChallengeEndDate(obj);
    return today() > end;
  }

  /**
   * Retourne la date de fin d'un défi (YYYY-MM-DD)
   */
  function getChallengeEndDate(obj) {
    if (!obj.durationDays || !obj.startDate) return null;
    return CatchUp.addDays(obj.startDate, obj.durationDays - 1);
  }

  /**
   * Défis arrivés à leur terme et non archivés
   */
  function getFinishedChallenges() {
    return loadAll().objectives.filter(o => o.active && !o.archived && isChallengeExpired(o));
  }

  /**
   * Jours d'exercice sans séance terminée, de start à end inclus (les repos sont ignorés)
   */
  function listOpenDays(obj, start, end) {
    const completedDates = new Set(
      getSessionsForObjective(obj.id).filter(s => s.completed).map(s => s.date)
    );
    const open = [];
    for (let day = start; day <= end; day = CatchUp.addDays(day, 1)) {
      if (isExerciseDay(obj, day) && !completedDates.has(day)) open.push(day);
    }
    return open;
  }

  /**
   * Retourne les jours manqués rattrapables, du plus ancien au plus récent.
   * Défi à durée limitée : tous ses jours passés. Objectif sans durée : la veille seulement.
   */
  function getMissedDays(objectiveId) {
    const obj = getObjective(objectiveId);
    if (!obj) return [];
    const yesterday = CatchUp.addDays(today(), -1);
    const endDate = getChallengeEndDate(obj);
    if (endDate) return listOpenDays(obj, obj.startDate, endDate < yesterday ? endDate : yesterday);
    const start = obj.startDate || obj.createdAt || today();
    return start > yesterday ? [] : listOpenDays(obj, yesterday, yesterday);
  }

  /**
   * Retourne les infos du défi pour un objectif
   * { currentDay, totalDays, plannedDays, daysCompleted, daysCaughtUp, daysMissed, daysRemaining,
   *   endDate, isActive, isFinished, isSuccess, completionRate }
   */
  function getChallengeInfo(objectiveId) {
    const obj = getObjective(objectiveId);
    if (!obj || !obj.durationDays || !obj.startDate) return null;

    const startDate = new Date(obj.startDate);
    const todayDate = new Date(today());
    const endDate = getChallengeEndDate(obj);

    // Jour actuel du défi (1-indexed)
    const diffMs = todayDate - startDate;
    const currentDay = Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;

    // Jours où l'objectif a été atteint
    const sessions = getSessionsForObjective(objectiveId);
    const completedSessions = sessions.filter(s => {
      return s.completed && s.date >= obj.startDate && s.date <= endDate;
    });

    // Set des dates complétées pour lookup O(1)
    const completedDates = new Set(
      sessions.filter(s => s.completed && s.date >= obj.startDate && s.date <= endDate).map(s => s.date)
    );

    // Jours d'exercice prévus jusqu'à aujourd'hui inclus, et jours manqués
    // (jours d'exercice passés sans complétion, hors aujourd'hui). Les jours de repos ne comptent pas.
    let missedCount = 0;
    let scheduledCount = 0;
    const d = parseDateStr(obj.startDate);
    const todayStr = today();
    while (toDateStr(d) <= todayStr && toDateStr(d) <= endDate) {
      const dateStr = toDateStr(d);
      if (isExerciseDay(obj, dateStr)) {
        scheduledCount++;
        if (dateStr < todayStr && !completedDates.has(dateStr)) missedCount++;
      } else if (completedDates.has(dateStr)) {
        // Séance faite un jour de repos : comptée comme un jour prévu réussi
        scheduledCount++;
      }
      d.setDate(d.getDate() + 1);
    }

    // Réussi quand il ne reste aucun jour d'exercice à faire sur toute la durée du défi
    const openCount = listOpenDays(obj, obj.startDate, endDate).length;
    const isSuccess = completedSessions.length > 0 && openCount === 0;

    return {
      currentDay: Math.min(currentDay, obj.durationDays),
      totalDays: obj.durationDays,
      plannedDays: completedSessions.length + openCount,
      daysCompleted: completedSessions.length,
      daysCaughtUp: completedSessions.filter(CatchUp.isCaughtUp).length,
      daysMissed: missedCount,
      daysRemaining: Math.max(0, obj.durationDays - currentDay),
      endDate,
      isActive: currentDay >= 1 && currentDay <= obj.durationDays,
      isFinished: isSuccess || todayStr > endDate,
      isSuccess,
      completionRate: scheduledCount > 0
        ? Math.min(100, Math.round((completedSessions.length / scheduledCount) * 100))
        : 0
    };
  }

  /**
   * Récupère un objectif par ID
   */
  function getObjective(id) {
    return loadAll().objectives.find(o => o.id === id) || null;
  }

  function saveObjective(obj) {
    const data = loadAll();
    if (!obj.id) {
      obj.id = generateId();
      obj.createdAt = today();
      data.objectives.push(obj);
    } else {
      const idx = data.objectives.findIndex(o => o.id === obj.id);
      if (idx >= 0) data.objectives[idx] = obj;
      else data.objectives.push(obj);
    }
    saveAll(data);
    return obj;
  }

  function deleteObjective(id) {
    const data = loadAll();
    data.objectives = data.objectives.filter(o => o.id !== id);
    // Supprimer aussi les sessions liées
    data.sessions = data.sessions.filter(s => s.objectiveId !== id);
    saveAll(data);
  }

  // --- Sessions ---

  function getSessions() {
    return loadAll().sessions;
  }

  function getSessionsForObjective(objectiveId) {
    return loadAll().sessions.filter(s => s.objectiveId === objectiveId);
  }

  function getTodaySession(objectiveId) {
    return getSessionForDate(objectiveId, today());
  }

  /**
   * Retourne la session qui compte pour un jour donné (YYYY-MM-DD)
   */
  function getSessionForDate(objectiveId, date) {
    return loadAll().sessions.find(
      s => s.objectiveId === objectiveId && s.date === date
    ) || null;
  }

  function saveSession(session) {
    const data = loadAll();
    if (!session.id) {
      session.id = generateId();
      data.sessions.push(session);
    } else {
      const idx = data.sessions.findIndex(s => s.id === session.id);
      if (idx >= 0) data.sessions[idx] = session;
      else data.sessions.push(session);
    }
    saveAll(data);
    return session;
  }

  // --- Compteurs libres ---

  function getCounters() {
    return loadAll().counters;
  }

  function getActiveCounters() {
    return loadAll().counters.filter(c => c.active);
  }

  function getCounter(id) {
    return loadAll().counters.find(c => c.id === id) || null;
  }

  function saveCounter(counter) {
    const data = loadAll();
    if (!counter.id) {
      counter.id = generateId();
      counter.createdAt = today();
      data.counters.push(counter);
    } else {
      const idx = data.counters.findIndex(c => c.id === counter.id);
      if (idx >= 0) data.counters[idx] = counter;
      else data.counters.push(counter);
    }
    saveAll(data);
    return counter;
  }

  function deleteCounter(id) {
    const data = loadAll();
    data.counters = data.counters.filter(c => c.id !== id);
    data.counterEntries = data.counterEntries.filter(e => e.counterId !== id);
    saveAll(data);
  }

  // --- Entrées de compteurs ---

  function getCounterEntry(counterId, date) {
    date = date || today();
    return loadAll().counterEntries.find(
      e => e.counterId === counterId && e.date === date
    ) || null;
  }

  function getCounterEntries(counterId) {
    return loadAll().counterEntries.filter(e => e.counterId === counterId);
  }

  function saveCounterEntry(entry) {
    const data = loadAll();
    const idx = data.counterEntries.findIndex(
      e => e.counterId === entry.counterId && e.date === entry.date
    );
    if (idx >= 0) {
      data.counterEntries[idx] = entry;
    } else {
      data.counterEntries.push(entry);
    }
    saveAll(data);
    return entry;
  }

  function incrementCounter(counterId, amount = 1) {
    const date = today();
    let entry = getCounterEntry(counterId, date);
    if (!entry) {
      entry = { counterId, date, count: 0 };
    }
    entry.count = Math.max(0, entry.count + amount);
    return saveCounterEntry(entry);
  }

  // --- Statistiques utilitaires ---

  /**
   * Retourne les sessions des N derniers jours pour un objectif
   */
  function getRecentSessions(objectiveId, days = 30) {
    const sessions = getSessionsForObjective(objectiveId);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffStr = toDateStr(cutoff);
    return sessions.filter(s => s.date >= cutoffStr).sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Calcule le streak actuel pour un objectif
   * (un jour rattrapé après la nuit ne répare pas le streak, voir CatchUp.isOnTime)
   */
  function getStreak(objectiveId) {
    const obj = getObjective(objectiveId);
    if (!obj) return { current: 0, best: 0 };

    const sessions = getSessionsForObjective(objectiveId)
      .filter(CatchUp.isOnTime)
      .map(s => s.date)
      .sort()
      .reverse();

    if (sessions.length === 0) return { current: 0, best: 0 };

    const sessionSet = new Set(sessions);
    const todayStr = today();
    const firstDate = [...sessions].sort()[0];

    // Streak actuel : on remonte depuis aujourd'hui. Un jour de repos ne casse pas la série ;
    // aujourd'hui non plus tant que la journée n'est pas finie.
    let current = 0;
    let d = parseDateStr(todayStr);
    while (toDateStr(d) >= firstDate) {
      const dateStr = toDateStr(d);
      if (sessionSet.has(dateStr)) {
        current++;
      } else if (dateStr !== todayStr && isExerciseDay(obj, dateStr)) {
        break;
      }
      d.setDate(d.getDate() - 1);
    }

    // Meilleur streak : jours réussis consécutifs, jours de repos ignorés
    let best = 0;
    let streak = 0;
    d = parseDateStr(firstDate);
    while (toDateStr(d) <= todayStr) {
      const dateStr = toDateStr(d);
      if (sessionSet.has(dateStr)) {
        streak++;
        best = Math.max(best, streak);
      } else if (dateStr !== todayStr && isExerciseDay(obj, dateStr)) {
        streak = 0;
      }
      d.setDate(d.getDate() + 1);
    }

    return { current, best };
  }

  /**
   * Exporte toutes les données (pour backup)
   */
  function exportData() {
    return JSON.stringify(loadAll(), null, 2);
  }

  /**
   * Importe des données (depuis backup)
   */
  function importData(jsonStr) {
    try {
      const data = JSON.parse(jsonStr);
      saveAll({ ...defaultData, ...data });
      return true;
    } catch (e) {
      console.error('Erreur d\'import:', e);
      return false;
    }
  }

  /**
   * Efface toutes les données
   */
  function clearAll() {
    localStorage.removeItem(STORAGE_KEY);
    _cache = null;
  }

  // --- Presets d'exercices minutés ---

  /**
   * Répète un segment en N séries séparées par un repos (segment « breathe »).
   * @param {number} count - nombre de séries
   * @param {function} makeSeg - (i, count) => segment de la série i (1-indexé)
   * @param {number} restSeconds - repos entre deux séries
   */
  function buildSeries(count, makeSeg, restSeconds) {
    const segments = [];
    for (let i = 1; i <= count; i++) {
      segments.push(makeSeg(i, count));
      if (i < count) {
        segments.push({
          kind: 'breathe', label: 'Repos', phaseLabel: 'REPOS', voiceIntro: 'Repos',
          instruction: 'Récupérez avant la série suivante', durationSeconds: restSeconds
        });
      }
    }
    return segments;
  }

  /**
   * Routine « Isométrie - 6 tenues » : tenues longues (réglage isoHold) et poussées courtes à fond
   */
  function buildIsometrySegments() {
    // Tenue longue : 2 maintiens séparés par un repos
    const hold = (label, voiceIntro, holdInstruction, rest) => ({
      kind: 'contract', label, reps: 2, holdSeconds: 20, releaseSeconds: rest,
      holdLabel: 'TENEZ', releaseLabel: 'REPOS', holdInstruction, voiceIntro,
      adjust: { holdSeconds: 'isoHold' }
    });
    const push = (label, reps, holdLabel, holdVoice, voiceIntro) => ({
      kind: 'contract', label, reps, holdSeconds: 4, releaseSeconds: 6,
      holdLabel, holdVoice, releaseLabel: 'RELÂCHEZ', voiceIntro,
      holdInstruction: 'Soufflez en poussant', releaseInstruction: 'Respirez'
    });
    return [
      hold('1 · Bas de la pompe',
        'Tenue 1, le bas de la pompe. La poitrine juste au-dessus d\'une serviette roulée, coudes serrés, corps droit. Poussez le sol. Si le bassin tombe, arrêtez.',
        'Poitrine au ras de la serviette, coudes serrés, corps droit', 40),
      hold('2 · Fente basse, jambe gauche devant',
        'Tenue 2, la fente basse, jambe gauche devant. Descendez et tenez en bas.',
        'Tenez en bas, buste droit', 30),
      hold('2 · Fente basse, jambe droite devant',
        'Fente basse, jambe droite devant.',
        'Tenez en bas, buste droit', 40),
      push('3 · Pousser l\'immobile : essais à moitié', 2, 'À MOITIÉ', 'Poussez à moitié',
        'Tenue 3, pousser ce qui ne bouge pas. Paumes l\'une contre l\'autre, ou mains contre un cadre de porte. D\'abord deux essais à moitié, pour vérifier que tout tient.'),
      push('3 · Pousser l\'immobile : série 1/2', 5, 'À FOND', 'Poussez à fond',
        'Maintenant cinq poussées à fond, de zéro à tout, d\'un coup. Soufflez en poussant.'),
      { kind: 'breathe', label: 'Repos', phaseLabel: 'REPOS', voiceIntro: 'Repos',
        instruction: 'Récupérez avant la deuxième série', durationSeconds: 45 },
      push('3 · Pousser l\'immobile : série 2/2', 5, 'À FOND', 'Poussez à fond',
        'Deuxième série, cinq poussées à fond.'),
      hold('4 · Le creux',
        'Tenue 4, le creux. Allongé sur le dos, le bas du dos plaqué au sol. S\'il décolle, pliez les genoux et croisez les bras sur la poitrine.',
        'Bas du dos plaqué au sol', 40),
      hold('5 · Équilibre au mur',
        'Tenue 5, l\'équilibre au mur. Ventre face au mur, aussi haut que vous contrôlez. Pas prêt ? Les pieds sur une chaise calée, les hanches au-dessus des mains.',
        'Ventre face au mur, aussi haut que vous contrôlez', 45),
      hold('6 · L-sit entre deux chaises',
        'Tenue 6, le L-sit, entre deux chaises solides. Poussez les chaises vers le bas, épaules basses.',
        'Poussez les chaises vers le bas, épaules basses', 45)
    ];
  }

  /**
   * Routine « Pectoraux - Isométrie » : uniquement les deux tenues de poitrine, sans répétitions de pompes
   */
  function buildChestIsometrySegments() {
    const push = (label, reps, holdLabel, holdVoice, voiceIntro) => ({
      kind: 'contract', label, reps, holdSeconds: 4, releaseSeconds: 6,
      holdLabel, holdVoice, releaseLabel: 'RELÂCHEZ', voiceIntro,
      holdInstruction: 'Montez en force progressivement, soufflez', releaseInstruction: 'Respirez'
    });
    return [
      {
        kind: 'contract', label: '1 · Bas de la pompe', reps: 3, holdSeconds: 20, releaseSeconds: 60,
        holdLabel: 'TENEZ', releaseLabel: 'REPOS',
        holdInstruction: 'Poitrine au ras de la serviette, coudes serrés, corps droit, poussez le sol',
        voiceIntro: 'Le bas de la pompe. La poitrine juste au-dessus d\'une serviette roulée, coudes serrés, corps droit. Poussez le sol et respirez tout du long. Si le bassin tombe, arrêtez.',
        adjust: { holdSeconds: 'isoHold' }
      },
      push('2 · Paumes l\'une contre l\'autre : essais à moitié', 2, 'À MOITIÉ', 'Poussez à moitié',
        'Paumes l\'une contre l\'autre, devant la poitrine. D\'abord deux essais à moitié.'),
      push('2 · Paumes l\'une contre l\'autre : série 1/2', 5, 'POUSSEZ', 'Poussez fort',
        'Maintenant cinq poussées fortes de quatre secondes. Montez en force progressivement, et soufflez en poussant.'),
      { kind: 'breathe', label: 'Repos', phaseLabel: 'REPOS', voiceIntro: 'Repos',
        instruction: 'Récupérez avant la deuxième série', durationSeconds: 45 },
      push('2 · Paumes l\'une contre l\'autre : série 2/2', 5, 'POUSSEZ', 'Poussez fort',
        'Deuxième série, cinq poussées fortes.')
    ];
  }

  /**
   * Routine « Pectoraux - poitrine creuse » : pull-over respiré, développé au sol avec pause, montée en diagonale
   */
  function buildChestSegments() {
    const rest = (instruction, seconds) => ({
      kind: 'breathe', label: 'Repos', phaseLabel: 'REPOS', voiceIntro: 'Repos', instruction, durationSeconds: seconds
    });
    const segments = [];
    buildSeries(3, (i, n) => ({
      kind: 'contract', label: `Pull-over respiré · série ${i}/${n}`, reps: 10, holdSeconds: 4, releaseSeconds: 3,
      holdLabel: 'INSPIREZ', releaseLabel: 'SOUFFLEZ',
      holdInstruction: 'Par le nez, le bidon descend derrière la tête', releaseInstruction: 'Ventre serré, remontez',
      voiceIntro: i === 1
        ? 'Pull-over respiré. Allongé, genoux pliés, un bidon à moitié plein à deux mains, bras presque tendus. Le bidon passe derrière la tête jusqu\'à frôler le sol pendant que vous inspirez quatre secondes par le nez. Soufflez, ventre serré, et remontez. Dix répétitions.'
        : undefined
    }), 45).forEach(s => segments.push(s));
    segments.push(rest('Préparez le sac à dos chargé pour le développé au sol', 60));
    buildSeries(3, (i, n) => ({
      kind: 'contract', label: `Développé au sol avec pause · série ${i}/${n}`, reps: 8, holdSeconds: 4, releaseSeconds: 2,
      holdLabel: 'DESCENDEZ', releaseLabel: 'POUSSEZ',
      holdInstruction: 'Coudes au sol, deux secondes de pause', releaseInstruction: 'Poitrine haute, poussez',
      voiceIntro: i === 1
        ? 'Développé au sol avec pause. Allongé, le sac à dos à bout de bras, ventre serré, poitrine haute. Descendez coudes au sol, deux secondes de pause, puis poussez. Huit répétitions, léger. Ne cambrez pas le bas du dos.'
        : undefined
    }), 60).forEach(s => segments.push(s));
    segments.push(rest('Prenez le bidon dans une main pour la montée en diagonale', 60));
    for (let i = 1; i <= 3; i++) {
      ['gauche', 'droite'].forEach((side, k) => {
        segments.push({
          kind: 'contract', label: `Montée en diagonale · main ${side} · série ${i}/3`, reps: 12, holdSeconds: 2, releaseSeconds: 3,
          holdLabel: 'MONTEZ', releaseLabel: 'REDESCENDEZ',
          holdInstruction: 'En travers, jusque devant l\'autre épaule, serrez une seconde', releaseInstruction: 'Lentement',
          voiceIntro: (i === 1 && k === 0)
            ? 'Montée en diagonale, main gauche. Debout, ventre serré, le bidon près de la hanche. Montez-le en travers jusque devant l\'autre épaule, serrez une seconde, redescendez lentement. Douze répétitions par côté.'
            : undefined
        });
        if (!(i === 3 && k === 1)) segments.push(rest('Changez de main', 30));
      });
    }
    return segments;
  }

  // Programme prescrit : 5 jours d'exercice par semaine (lundi → vendredi), week-end de repos
  const PRESCRIPTION_DAYS = [1, 2, 3, 4, 5];
  const PRESCRIPTION_RHYTHM_TIP = 'Rythme : 5 jours par semaine (de 4 à 7 selon la prescription), 5 à 10 minutes par jour, pendant 6 à 8 semaines. Par défaut du lundi au vendredi ; les jours d\'exercice se règlent dans « Modifier »';

  /**
   * Construit les segments de la routine prescrite (Mains libres × 5 séries, puis Le gorille).
   * Les champs `adjust` renvoient à un réglage de l'objectif (voir `adjustables` du preset).
   */
  function buildPrescriptionSegments() {
    const segments = [];
    const series = 5;
    for (let i = 1; i <= series; i++) {
      segments.push({
        kind: 'contract',
        label: `Mains libres · série ${i}/${series}`,
        reps: 10,
        holdSeconds: 2,
        releaseSeconds: 2,
        releaseLabel: 'POUSSEZ',
        holdInstruction: 'Rentrez pénis et testicules, comme pour vous retenir d\'uriner',
        releaseInstruction: 'Poussez comme pour forcer à aller aux toilettes',
        // Consigne complète dictée avant la première série seulement
        voiceIntro: i === 1
          ? 'Mains libres, série 1 sur 5. Contractez deux secondes, comme pour faire rentrer le pénis et les testicules à l\'intérieur du corps, ou pour vous retenir d\'uriner. Puis poussez deux secondes, comme pour forcer à aller aux toilettes.'
          : undefined,
        adjust: { reps: 'mlReps' }
      });
      const last = i === series;
      segments.push({
        kind: 'contract',
        label: `Contraction prolongée · série ${i}/${series}`,
        reps: 1,
        holdSeconds: 5,
        releaseSeconds: 30,
        holdLabel: 'TENEZ',
        releaseLabel: last ? 'INSTALLEZ-VOUS' : 'REPOS',
        holdInstruction: 'Contraction prolongée',
        voiceIntro: '',
        holdVoice: 'Contraction prolongée, tenez',
        releaseInstruction: last
          ? 'Asseyez-vous, pieds à plat, genoux à angle droit, poings fermés entre les genoux'
          : 'Reposez-vous avant la série suivante'
      });
    }
    segments.push({
      kind: 'contract',
      label: 'Le gorille',
      reps: 5,
      holdSeconds: 10,
      releaseSeconds: 10,
      holdLabel: 'SERREZ',
      holdInstruction: 'Serrez les genoux sur vos poings, contractez jusqu\'au pubis sans dépasser le nombril',
      releaseInstruction: 'Relâchez complètement',
      adjust: { holdSeconds: 'gorilleHold' }
    });
    return segments;
  }

  const PRESETS = [
    {
      id: 'perinee-base',
      name: 'Périnée - Exercice de base',
      description: 'Contraction 3-5s, relâchement 5s, 10 répétitions × 3 séries/jour',
      icon: '🎯',
      type: 'timed',
      holdSeconds: 3,
      releaseSeconds: 5,
      repsPerSet: 10,
      setsPerDay: 3,
      restMinutes: 60,
      durationDays: 90,
      progressionRules: [
        { afterDays: 14, holdSeconds: 5, releaseSeconds: 5, note: 'Maintien augmenté à 5 secondes' },
        { afterDays: 28, holdSeconds: 7, releaseSeconds: 6, note: 'Maintien augmenté à 7 secondes' },
        { afterDays: 42, holdSeconds: 10, releaseSeconds: 7, note: 'Maintien augmenté à 10 secondes, essayez debout' }
      ],
      tips: [
        'Ne bloquez pas la respiration',
        'Ne contractez pas les fessiers ou les abdos',
        'Ressentez une légère remontée à la base',
        'Ne poussez pas vers le bas'
      ]
    },
    {
      id: 'perinee-rapide',
      name: 'Périnée - Variante rapide',
      description: 'Contractions courtes 1s/1s, 20 répétitions × 3 séries/jour',
      icon: '⚡',
      type: 'timed',
      holdSeconds: 1,
      releaseSeconds: 1,
      repsPerSet: 20,
      setsPerDay: 3,
      restMinutes: 60,
      durationDays: 90,
      progressionRules: [
        { afterDays: 28, repsPerSet: 25, note: 'Augmenté à 25 répétitions' },
        { afterDays: 56, repsPerSet: 30, note: 'Augmenté à 30 répétitions' }
      ],
      tips: [
        'Idéal au bureau, très discret',
        'Contractions rapides et nettes',
        'Relâchez complètement entre chaque'
      ]
    },
    {
      id: 'perinee-avance',
      name: 'Périnée - Programme avancé',
      description: 'Maintien 8-12s, 15 reps × 4 séries/jour + contractions rapides intégrées',
      icon: '💪',
      type: 'timed',
      holdSeconds: 8,
      releaseSeconds: 5,
      repsPerSet: 15,
      setsPerDay: 4,
      restMinutes: 45,
      durationDays: 90,
      progressionRules: [
        { afterDays: 14, holdSeconds: 10, releaseSeconds: 6, repsPerSet: 15, note: 'Maintien à 10s, essayez debout' },
        { afterDays: 28, holdSeconds: 10, releaseSeconds: 7, repsPerSet: 18, note: '18 répétitions, alternez assis/debout' },
        { afterDays: 42, holdSeconds: 12, releaseSeconds: 8, repsPerSet: 18, setsPerDay: 5, note: '12s de maintien, 5 séries/jour' },
        { afterDays: 60, holdSeconds: 12, releaseSeconds: 8, repsPerSet: 20, setsPerDay: 5, note: '20 reps × 5 séries, essayez en marchant' }
      ],
      tips: [
        'Vous maîtrisez déjà les bases - focus sur l\'intensité',
        'Contractez comme si vous vouliez interrompre le flux urinaire ET retenir un gaz simultanément',
        'Essayez debout puis en marchant pour plus de difficulté',
        'Respirez normalement tout au long de l\'exercice',
        'Ajoutez une contraction maximale de 2s en fin de maintien'
      ]
    },
    {
      id: 'kegel-complet-homme',
      name: 'Kegel complet homme',
      description: 'Routine complète guidée : respiration, contractions longues puis rapides, reverse Kegel. 12 semaines.',
      icon: '🧘',
      type: 'routine',
      setsPerDay: 1,
      restMinutes: 0,
      durationDays: 84,
      // Séquence jouée dans l'ordre lors d'une séance
      segments: [
        { kind: 'breathe', label: 'Respiration calme', instruction: 'Respirez calmement', durationSeconds: 30 },
        { kind: 'contract', label: 'Contractions longues', reps: 10, holdSeconds: 5, releaseSeconds: 5 },
        { kind: 'contract', label: 'Contractions rapides', reps: 10, holdSeconds: 1, releaseSeconds: 1 },
        { kind: 'breathe', label: 'Reverse Kegel', instruction: 'Inspirez par le ventre, laissez le périnée se détendre vers le bas', durationSeconds: 90 }
      ],
      // La progression ajuste le maintien des contractions LONGUES (longHoldSeconds)
      progressionRules: [
        { afterDays: 0, longHoldSeconds: 4, note: 'Semaine 1-2 : contractions longues de 3 à 5 s' },
        { afterDays: 14, longHoldSeconds: 6, note: 'Semaine 3-6 : contractions longues de 5 à 8 s' },
        { afterDays: 42, longHoldSeconds: 9, note: 'Semaine 7-12 : contractions longues de 8 à 10 s' }
      ],
      tips: [
        'Ne contractez pas les fesses, les abdos ou les cuisses',
        'Ne bloquez pas la respiration',
        'Ne forcez pas',
        'Relâchez complètement après chaque contraction',
        'Arrêtez ou réduisez si douleur, tension pelvienne, gêne urinaire ou gêne à l\'éjaculation',
        'N\'augmentez pas le maintien si le relâchement devient difficile',
        'Résultats réalistes : 2-3 sem. → meilleure conscience du muscle ; 6-8 sem. → premiers effets sur le contrôle ; 8-12 sem. → période où juger sérieusement ; 3-6 mois → vrai gain de force et de stabilité'
      ]
    },
    {
      id: 'perinee-prescription',
      name: 'Périnée - Prescription',
      description: 'Séance prescrite : Mains libres (5 séries de contractions-poussées) puis Le gorille (5 × 10 s). 5 jours/semaine pendant 6 à 8 semaines.',
      icon: '🩺',
      type: 'routine',
      setsPerDay: 1,
      restMinutes: 0,
      durationDays: 56,
      activeDays: PRESCRIPTION_DAYS,
      // Réglages modifiables par l'utilisateur (paliers « si c'est facile » de la prescription)
      adjustables: [
        { key: 'mlReps', label: 'Mains libres : contractions-poussées par série', options: [10, 15, 20], unit: '', default: 10 },
        { key: 'gorilleHold', label: 'Le gorille : durée de la tension', options: [10, 15, 20, 30], unit: ' s', default: 10 }
      ],
      segments: buildPrescriptionSegments(),
      progressionRules: [],
      tips: [
        PRESCRIPTION_RHYTHM_TIP,
        'Préparation : prenez un quart d\'heure au calme, sans être pressé ni stressé, sûr de ne pas être dérangé, en tenue souple',
        'Mains libres : debout, assis ou allongé sur le dos — changez de position d\'un jour à l\'autre',
        'Mains libres : contractez comme pour faire rentrer le pénis et les testicules à l\'intérieur du corps, pour faire bouger le pénis sans les mains, ou pour vous retenir d\'uriner ; puis poussez comme pour forcer à aller aux toilettes',
        'Mains libres : si vous y arrivez facilement, passez à des séries de 15 ou 20 contractions-poussées (réglage dans « Modifier »)',
        'Le gorille : assis, pieds à plat, genoux à angle droit, les deux poings fermés entre les genoux. Serrez progressivement : la contraction part de la face interne des cuisses, gagne toute la zone génitale jusqu\'au pubis, sans aller au-dessus du nombril',
        'Le gorille : l\'important est de sentir toute la zone du sexe contractée, tendue',
        'Le gorille : si c\'est facile, passez à des tensions de 15 s, puis 20 s, puis 30 s (réglage dans « Modifier »). Le but : sentir qu\'on est allé au bout, sans que ce soit ni trop facile ni impossible à finir',
        'Contrôle périnée (uniquement en urinant, 2 fois par jour maximum) — 1) assis, dos plutôt droit, commencez par une petite poussée puis laissez couler en étant le plus relâché possible',
        'Contrôle périnée — 2) après quelques secondes, contractez pour arrêter ou ralentir le jet : 2 à 3 secondes suffisent, ne prolongez pas',
        'Contrôle périnée — 3) poussez de nouveau pour finir d\'uriner ; vous pouvez contracter et pousser autant que nécessaire pour vider le reste'
      ]
    },
    {
      id: 'isometrie-6-tenues',
      name: 'Force - Isométrie 6 tenues',
      description: 'Devenir plus fort sans bouger : 6 tenues au poids du corps (bas de la pompe, fente, poussées, creux, mur, L-sit). Lundi, mercredi, vendredi, environ 15 à 20 min.',
      icon: '🧱',
      type: 'routine',
      setsPerDay: 1,
      restMinutes: 0,
      durationDays: null,
      activeDays: [1, 3, 5],
      adjustables: [
        { key: 'isoHold', label: 'Durée des tenues longues', options: [10, 15, 20, 25, 30], unit: ' s', default: 20 }
      ],
      segments: buildIsometrySegments(),
      progressionRules: [],
      tips: [
        'Source : vidéo « Plus fort sans bouger ? 6 tenues, zéro poids » (chaîne lwfit). Matériel : le sol, deux chaises solides (ni pliantes, ni à roulettes), une serviette roulée',
        'La règle des deux boutons — long : 20 à 30 secondes à 7 sur 10, les cinq dernières secondes vous vous battez ; court : 3 à 5 secondes à fond',
        'Le test : chronométrez la tenue 1 (bas de la pompe) jusqu\'à ce que le bassin tombe. Refaites-le dans 4 semaines, avant la séance',
        'Si une tenue ne tient pas la durée réglée, tenez ce que vous pouvez proprement, ou réduisez la durée dans « Modifier »',
        'Fente basse : on devient fort surtout là où l\'on tient ; tenue en bas, muscle étiré, le gain s\'étale sur presque tout le mouvement',
        'Gardez vos pompes et vos squats à côté : l\'isométrie s\'ajoute, elle ne remplace pas',
        'Sécurité : une tenue dure fait monter la tension artérielle pendant l\'effort. Respirez tout du long, soufflez en poussant, ne bloquez jamais la respiration',
        'Souci de cœur, de tension artérielle, aux yeux (glaucome) ou articulation blessée : parlez-en d\'abord à un médecin. Tension haute : pas de poussées à fond sans son accord',
        'Une articulation fait mal : arrêtez. Vérifiez que les chaises, le cadre de porte et la serviette tiennent, et dégagez l\'espace autour de vous',
        'Ces durées sont des repères d\'entraîneur, pas un test médical'
      ]
    },
    {
      id: 'pectoraux-isometrie',
      name: 'Pectoraux - Isométrie',
      description: 'Les pectoraux sans bouger : tenue en bas de la pompe (3 maintiens) puis poussées paumes l\'une contre l\'autre. Lundi, mercredi, vendredi, environ 7 min.',
      icon: '🧱',
      type: 'routine',
      setsPerDay: 1,
      restMinutes: 0,
      durationDays: null,
      activeDays: [1, 3, 5],
      adjustables: [
        { key: 'isoHold', label: 'Durée de la tenue en bas de la pompe', options: [10, 15, 20, 25, 30], unit: ' s', default: 20 }
      ],
      segments: buildChestIsometrySegments(),
      progressionRules: [],
      tips: [
        'Source : vidéo « Plus fort sans bouger ? 6 tenues, zéro poids » (chaîne lwfit), tenues 1 et 3. Matériel : une serviette roulée',
        'Bas de la pompe : effort à 7 sur 10, les cinq dernières secondes vous vous battez. Trop dur pour tenir proprement ? Réduisez la durée dans « Modifier », ou posez les genoux au sol, ou les mains sur une table solide',
        'Progression : quand les trois maintiens passent proprement, ajoutez 5 secondes dans « Modifier », jusqu\'à 30 secondes',
        'Poussées paumes contre paumes : la vidéo les décrit « de zéro à tout, d\'un coup ». Ici la consigne est de monter en force progressivement, par prudence pour les tendons : c\'est une adaptation, pas la consigne d\'origine',
        'Tendons : une gêne musculaire est normale, une douleur dans une articulation ou un tendon ne l\'est pas. Si ça fait mal, arrêtez la tenue et baissez l\'intensité la fois suivante ; si la douleur revient, montrez-la à un médecin ou un kiné',
        'Respirez tout du long, soufflez en poussant, ne bloquez jamais la respiration : une tenue dure fait monter la tension artérielle pendant l\'effort',
        'Le test : chronométrez une tenue en bas de la pompe jusqu\'à ce que le bassin tombe, et refaites-le dans 4 semaines avant la séance',
        'Au début, le plus gros changement se fait dans le système nerveux : la force monte avant que le muscle se voie',
        'Ces durées sont des repères d\'entraîneur, pas un avis médical'
      ]
    },
    {
      id: 'pectoraux-poitrine',
      name: 'Pectoraux - Haut de poitrine',
      description: 'Trois exercices au sol : pull-over respiré, développé au sol avec pause, montée en diagonale. Bidon d\'eau et sac à dos. Mardi, jeudi, samedi, environ 20 min.',
      icon: '🦍',
      type: 'routine',
      setsPerDay: 1,
      restMinutes: 0,
      durationDays: null,
      activeDays: [2, 4, 6],
      segments: buildChestSegments(),
      progressionRules: [],
      tips: [
        'Source : vidéo « Poitrine creuse ? Le développé couché ne suffit pas » (chaîne lwfit). Matériel : un bidon d\'eau à moitié plein, un sac à dos rempli de livres',
        'Doses de la vidéo : pull-over respiré 3 × 10, cinq jours par semaine ; développé au sol 3 × 8, quatre jours par semaine ; montée en diagonale 3 × 12 par côté, trois jours par semaine, jamais deux jours de suite',
        'Cette routine regroupe les trois exercices sur trois jours non consécutifs. Pour suivre les doses exactes, refaites le pull-over et le développé seuls les autres jours',
        'Pull-over : le bas du dos décolle ? Les bras vont trop loin, ou le bidon est trop lourd. Trop facile ? Même bidon, cinq secondes d\'inspiration',
        'Développé au sol : d\'abord le ventre serré, ensuite la poitrine haute (le logo du t-shirt regarde droit devant). Le piège : cambrer le bas du dos',
        'Montée en diagonale : les dernières répétitions doivent être dures. Ajoutez de l\'eau verre par verre',
        'Il n\'existe pas de muscle « intérieur des pecs » : ce qui se construit, c\'est le haut de la poitrine. Sans banc incliné : pompes pieds surélevés, en premier dans la séance',
        'Gardez vos pompes : elles construisent la poitrine. Chaque série finit en lutte : arrêtez quand il reste une ou deux répétitions propres',
        'Pour grossir : 5 à 10 séries dures par muscle et par semaine sont le plus rentable ; notez vos charges et battez la semaine d\'avant',
        'Ces doses sont des repères d\'entraîneur : aucune étude n\'a testé ce programme'
      ]
    },
    {
      id: 'marche-3-3-3',
      name: 'Ventre - Marche 3-3-3',
      description: 'Marche par intervalles : 3 minutes doucement, 3 minutes vite, cinq fois de suite. 30 minutes, 4 jours par semaine, aucun matériel.',
      icon: '🚶',
      type: 'routine',
      setsPerDay: 1,
      restMinutes: 0,
      durationDays: null,
      activeDays: [0, 2, 4, 6],
      segments: [
        {
          kind: 'contract', label: 'Marche 3-3-3', reps: 5, holdSeconds: 180, releaseSeconds: 180,
          holdLabel: 'DOUCEMENT', releaseLabel: 'VITE',
          holdVoice: 'Trois minutes doucement', releaseVoice: 'Trois minutes vite, comme pour attraper votre train',
          holdInstruction: 'Allure douce', releaseInstruction: 'Vite : parler par petits bouts de phrase, chanter impossible',
          voiceIntro: 'Marche trois, trois, trois. Trois minutes doucement, trois minutes vite, cinq fois de suite. Regard loin devant, côtes basses et ventre tenu, poussez le sol derrière vous avec le gros orteil.'
        }
      ],
      progressionRules: [],
      tips: [
        'Source : vidéo « Oublie les 10 000 pas : la marche 3-3-3 fait mieux en 30 min » (chaîne lwfit)',
        'Allure rapide : comme pour attraper un train. Vous pouvez encore parler par petits bouts de phrase ; chanter, impossible',
        'Trois points de posture tout du long : le regard loin devant (téléphone dans la poche), les côtes basses et le ventre tenu, la poussée du gros orteil derrière vous',
        'En forme et pas essoufflé ? Une côte ou des escaliers pendant les trois minutes rapides',
        'Le reste de la journée, continuez de bouger : au moins 7 000 à 8 000 pas',
        'La règle d\'or : la demi-heure brûle environ 150 calories, une canette de soda. Ce qui décide du ventre, c\'est un léger déficit sur des semaines (300 à 500 calories de moins par jour, environ un demi-kilo par semaine au maximum)',
        'On ne fait pas fondre le gras d\'une zone en l\'entraînant : le bas du ventre part en dernier. Suivez le tour de taille chaque semaine, au même endroit',
        'Gardez l\'écran allumé ou le téléphone à la main : si l\'écran se verrouille, le minuteur peut s\'arrêter',
        'Problème au cœur ou traitement en cours : voyez votre médecin avant de marcher vite. Douleur au genou, à la hanche ou au dos : ralentissez'
      ]
    }
  ];

  /**
   * Retourne la liste des presets disponibles
   */
  function getPresets() {
    return PRESETS;
  }

  /**
   * Retourne un preset par son ID
   */
  function getPreset(presetId) {
    return PRESETS.find(p => p.id === presetId) || null;
  }

  return {
    DEFAULT_SETS_PER_DAY,
    generateId,
    today,
    toDateStr,
    parseDateStr,
    isExerciseDay,
    getObjectives,
    getActiveObjectives,
    isChallengeExpired,
    getChallengeEndDate,
    getFinishedChallenges,
    getMissedDays,
    getChallengeInfo,
    getObjective,
    saveObjective,
    deleteObjective,
    getArchivedObjectives,
    archiveObjective,
    unarchiveObjective,
    getSessions,
    getSessionsForObjective,
    getTodaySession,
    getSessionForDate,
    saveSession,
    getRecentSessions,
    getStreak,
    getCounters,
    getActiveCounters,
    getCounter,
    saveCounter,
    deleteCounter,
    getCounterEntry,
    getCounterEntries,
    saveCounterEntry,
    incrementCounter,
    exportData,
    importData,
    clearAll,
    PRESETS,
    getPresets,
    getPreset
  };
})();
