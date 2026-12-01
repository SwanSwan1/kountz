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
    const d = new Date(obj.startDate);
    d.setDate(d.getDate() + obj.durationDays - 1);
    return d.toISOString().slice(0, 10);
  }

  /**
   * Retourne les infos du défi pour un objectif
   * { currentDay, totalDays, daysCompleted, daysRemaining, endDate, isActive, completionRate }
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

    return {
      currentDay: Math.min(currentDay, obj.durationDays),
      totalDays: obj.durationDays,
      daysCompleted: completedSessions.length,
      daysMissed: missedCount,
      daysRemaining: Math.max(0, obj.durationDays - currentDay),
      endDate,
      isActive: currentDay >= 1 && currentDay <= obj.durationDays,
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
    const t = today();
    return loadAll().sessions.find(
      s => s.objectiveId === objectiveId && s.date === t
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
   */
  function getStreak(objectiveId) {
    const obj = getObjective(objectiveId);
    if (!obj) return { current: 0, best: 0 };

    const sessions = getSessionsForObjective(objectiveId)
      .filter(s => s.completed)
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
