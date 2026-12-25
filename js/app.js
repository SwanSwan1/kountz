/**
 * app.js - Point d'entrée de l'application Kountz
 * Gère la navigation (SPA), les événements et la logique principale
 */

const APP_VERSION = '2.11';
const PUSH_SERVER = 'https://kountz-push.swanny-l.workers.dev';
const VAPID_PUBLIC_KEY = 'BLAl55h_79ERizIMq14zWxhuZCu3Iw3hyISKGkX9sWeSU7uSzWAJ40qNFFgXyIsiOnIv7xZfy0d53LkdDZJQJTQ';

const App = (() => {
  // État local de l'application
  let currentView = 'home';
  let currentParam = null;
  let activeObjectiveId = null;

  // État de l'exercice minuté en cours
  let timedState = null;  // { phase, rep, setIndex, countdown, holdTotal, releaseTotal, totalReps, intervalId }
  let timedObjectiveId = null;
  let timedVibrationEnabled = true;

  // État de la routine multi-segments en cours
  let routineState = null;  // { segments, segIndex, setIndex, phase, rep, countdown, total, paused, intervalId }
  let routineObjectiveId = null;
  let routineVibrationEnabled = true;

  // Verrou qui garde l'écran allumé pendant un exercice guidé (le minuteur s'arrête si l'écran se verrouille)
  let wakeLock = null;

  /**
   * Demande à garder l'écran allumé (sans effet si le navigateur ne le permet pas)
   */
  function keepScreenOn() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    navigator.wakeLock.request('screen').then((lock) => {
      wakeLock = lock;
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      // L'exercice s'est terminé pendant la demande : on relâche aussitôt
      if (!timedState && !routineState) releaseScreen();
    }).catch(() => {});
  }

  /**
   * Laisse l'écran se rééteindre normalement
   */
  function releaseScreen() {
    if (!wakeLock) return;
    const lock = wakeLock;
    wakeLock = null;
    lock.release().catch(() => {});
  }

  /**
   * Arrête l'exercice minuté en cours (clear interval + reset état)
   */
  function stopTimedExercise() {
    if (timedState && timedState.intervalId) {
      clearInterval(timedState.intervalId);
    }
    if (timedState) Voice.cancel();
    timedState = null;
    releaseScreen();
  }

  /**
   * Arrête la routine en cours (clear interval + reset état)
   */
  function stopRoutine() {
    if (routineState && routineState.intervalId) {
      clearInterval(routineState.intervalId);
    }
    if (routineState) Voice.cancel();
    routineState = null;
    releaseScreen();
  }

  /**
   * Initialise l'application
   */
  function init() {
    // Enregistre le Service Worker
    registerServiceWorker();

    // Demande les permissions de notification
    Timer.requestPermission();

    // Enregistre l'abonnement push et programme les rappels
    registerPushAndSchedule();

    // Quand la page redevient visible, recalcule le timer et rafraîchit la vue session
    document.addEventListener('visibilitychange', () => {
      // Le verrou d'écran est perdu quand l'app passe en arrière-plan : on le reprend au retour
      if (document.visibilityState === 'visible' && (timedState || routineState)) keepScreenOn();
      if (document.visibilityState === 'visible' && currentView === 'session' && activeObjectiveId) {
        // Si un exercice minuté ou une routine est en cours, ne pas re-render (le tick continue)
        if (timedState && timedState.intervalId && !timedState.paused) return;
        if (routineState && routineState.intervalId && !routineState.paused) return;
        UI.renderSession(activeObjectiveId);
      }
    });

    // Gère le bouton retour du navigateur
    window.addEventListener('popstate', (e) => {
      if (e.state) {
        navigateInternal(e.state.view, e.state.param, false);
      } else {
        navigateInternal('home', null, false);
      }
    });

    // Charge la vue depuis l'URL ou affiche l'accueil
    const hash = window.location.hash.slice(1);
    if (hash) {
      const [view, param] = hash.split('/');
      navigateInternal(view, param || null, false);
    } else {
      navigateInternal('home', null, true);
    }
  }

  /**
   * Enregistre le Service Worker pour le mode hors-ligne
   */
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').then((reg) => {
        // Force la mise à jour du SW si une nouvelle version est disponible
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'activated') {
              // Nouvelle version activée - recharge pour avoir les derniers fichiers
              window.location.reload();
            }
          });
        });
        // Vérifie les mises à jour
        reg.update();
      }, (err) => console.log('Service Worker non enregistré:', err));
    }
  }

  /**
   * Navigation publique - ajoute à l'historique
   */
  function navigate(view, param = null) {
    navigateInternal(view, param, true);
  }

  /**
   * Navigation interne
   */
  function navigateInternal(view, param, pushState) {
    // Le timer de pause continue en arrière-plan même si on change de vue
    // Mais on arrête l'exercice minuté / la routine si on quitte la session
    if (timedState && timedState.intervalId && (view !== 'session' || param !== timedObjectiveId)) {
      stopTimedExercise();
    }
    if (routineState && routineState.intervalId && (view !== 'session' || param !== routineObjectiveId)) {
      stopRoutine();
    }

    // Le jour visé (rattrapage) ne vaut que tant qu'on reste sur la séance
    SessionDay.clearUnless(view === 'session' ? param : null);

    currentView = view;
    currentParam = param;

    // Met à jour l'URL
    const hash = param ? `${view}/${param}` : view;
    if (pushState) {
      history.pushState({ view, param }, '', '#' + hash);
    }

    // Rend la vue correspondante
    switch (view) {
      case 'home':
        UI.renderHome();
        break;
      case 'newObjective':
        UI.renderObjectiveForm();
        break;
      case 'editObjective':
        // Route vers le bon formulaire selon le type d'objectif
        const editObj = Store.getObjective(param);
        if (editObj && editObj.type === 'timed') {
          UI.renderTimedObjectiveForm(null, param);
        } else if (editObj && editObj.type === 'routine') {
          UI.renderRoutineObjectiveForm(param);
        } else {
          UI.renderObjectiveForm(param);
        }
        break;
      case 'session':
        activeObjectiveId = param;
        UI.renderSession(param);
        break;
      case 'catchUp':
        CatchUpUI.renderCatchUp(param);
        break;
      case 'newCounter':
        UI.renderCounterForm();
        break;
      case 'counterView':
        UI.renderCounterView(param);
        break;
      case 'statsOverview':
        UI.renderStatsOverview();
        break;
      case 'statsObjective':
        UI.renderStatsObjective(param);
        break;
      case 'presets':
        UI.renderPresetSelection();
        break;
      case 'newTimedObjective':
        UI.renderTimedObjectiveForm(param);
        break;
      case 'settings':
        UI.renderSettings();
        break;
      default:
        UI.renderHome();
    }

    // Scroll en haut
    window.scrollTo(0, 0);
  }

  // --- Actions objectifs ---

  /**
   * Sauvegarde un objectif depuis le formulaire
   */
  function saveObjective(event) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);

    const obj = {
      name: data.get('name').trim(),
      dailyTarget: parseInt(data.get('dailyTarget')),
      maxPerSet: parseInt(data.get('maxPerSet')),
      restMinutes: parseInt(data.get('restMinutes')),
      startTime: data.get('startTime'),
      endTime: data.get('endTime') || null,
      distribution: data.get('distribution'),
      durationDays: data.get('durationDays') ? parseInt(data.get('durationDays')) : null,
      activeDays: Objectives.normalizeActiveDays(data.getAll('activeDays')),
      startDate: data.get('startDate') || Store.today(),
      active: true
    };

    // Validation
    if (!obj.name || !obj.dailyTarget || !obj.maxPerSet || !obj.startTime) {
      alert('Remplis tous les champs obligatoires');
      return;
    }

    // Mode édition
    const id = data.get('id');
    if (id) {
      obj.id = id;
      const existing = Store.getObjective(id);
      if (existing) {
        obj.createdAt = existing.createdAt;
      }
    }

    Store.saveObjective(obj);
    navigate('home');
  }

  /**
   * Supprime un objectif
   */
  function deleteObjective(id) {
    if (confirm('Supprimer cet objectif et tout son historique ?')) {
      Store.deleteObjective(id);
      navigate('home');
    }
  }

  /**
   * Met à jour la preview dans le formulaire d'objectif
   */
  function updatePreview() {
    UI.updatePreview();
  }

  // --- Actions session ---

  /**
   * Ouvre la séance pour un jour choisi (aujourd'hui, hier ou un jour manqué)
   */
  function chooseSessionDay(objectiveId, date) {
    stopTimedExercise();
    stopRoutine();
    SessionDay.pick(objectiveId, date);
    // Déjà sur la séance : on réaffiche sans empiler l'historique
    if (currentView === 'session' && currentParam === objectiveId) {
      refreshCurrentView();
    } else {
      navigate('session', objectiveId);
    }
  }

  /**
   * Valide la série en cours
   */
  function completeCurrentSet() {
    if (!activeObjectiveId) return;

    // Écran resté ouvert alors que le jour a changé : on le réaffiche avant d'enregistrer
    if (SessionDay.isStale(activeObjectiveId)) {
      UI.renderSession(activeObjectiveId);
      return;
    }

    // Arrête le timer de pause s'il tourne (l'utilisateur n'a pas attendu)
    if (Timer.isRunning()) {
      Timer.stop();
      UI.updateTimerDisplay(null);
    }

    const session = SessionDay.getSession(activeObjectiveId);
    if (!session) return;

    const nextIdx = Objectives.getNextSetIndex(session);
    if (nextIdx === -1) return;

    // Récupère la valeur réelle saisie
    const input = document.getElementById('setActual');
    const actual = input ? parseInt(input.value) : session.sets[nextIdx].planned;

    SessionDay.recordSet(activeObjectiveId, nextIdx, actual);

    // Lance le timer de pause si pas la dernière série
    const obj = Store.getObjective(activeObjectiveId);
    const updatedSession = SessionDay.getSession(activeObjectiveId);
    const newNextIdx = Objectives.getNextSetIndex(updatedSession);

    if (newNextIdx !== -1 && obj) {
      Timer.start(
        obj.restMinutes,
        (data) => UI.updateTimerDisplay(data),
        () => {
          UI.updateTimerDisplay(null);
          // Re-render pour montrer la prochaine série
          if (currentView === 'session' && currentParam === activeObjectiveId) {
            UI.renderSession(activeObjectiveId);
          }
        }
      );
    }

    // Re-render la session
    UI.renderSession(activeObjectiveId);
  }

  /**
   * Ajuste le nombre de la série en cours
   */
  function adjustSet(delta) {
    const input = document.getElementById('setActual');
    const display = document.getElementById('actualCount');
    if (!input) return;

    let val = parseInt(input.value) + delta;
    if (val < 0) val = 0;
    input.value = val;
    if (display) display.textContent = val;
  }

  /**
   * Quand l'input de série change manuellement
   */
  function onSetInputChange() {
    const input = document.getElementById('setActual');
    const display = document.getElementById('actualCount');
    if (input && display) {
      display.textContent = input.value;
    }
  }

  /**
   * Pause/reprend le timer
   */
  function toggleTimer() {
    Timer.togglePause();
  }

  /**
   * Passe le timer (fin anticipée)
   */
  function skipTimer() {
    Timer.stop();
    UI.updateTimerDisplay(null);
  }

  // --- Actions exercice minuté ---

  /**
   * Crée un objectif depuis un preset
   */
  function createFromPreset(presetId) {
    const preset = Store.getPreset(presetId);
    if (!preset) return;

    let obj;
    if (preset.type === 'routine') {
      obj = {
        name: preset.name,
        type: 'routine',
        segments: (preset.segments || []).map(s => ({ ...s })),
        adjustables: (preset.adjustables || []).map(a => ({ ...a })),
        settings: {},
        setsPerDay: preset.setsPerDay || 1,
        restMinutes: preset.restMinutes || 0,
        durationDays: preset.durationDays || null,
        activeDays: preset.activeDays ? preset.activeDays.slice() : null,
        startDate: Store.today(),
        progressionRules: preset.progressionRules || [],
        tips: preset.tips || [],
        active: true
      };
    } else {
      obj = {
        name: preset.name,
        type: 'timed',
        holdSeconds: preset.holdSeconds,
        releaseSeconds: preset.releaseSeconds,
        repsPerSet: preset.repsPerSet,
        setsPerDay: preset.setsPerDay,
        restMinutes: preset.restMinutes,
        durationDays: preset.durationDays || null,
        activeDays: preset.activeDays ? preset.activeDays.slice() : null,
        startDate: Store.today(),
        progressionRules: preset.progressionRules || [],
        tips: preset.tips || [],
        active: true
      };
    }

    Store.saveObjective(obj);
    navigate('home');
  }

  /**
   * Sauvegarde un exercice minuté depuis le formulaire
   */
  function saveTimedObjective(event) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);

    const id = data.get('id');
    const presetId = data.get('presetId');
    const preset = presetId ? Store.getPreset(presetId) : null;

    // En édition, on récupère l'existant pour garder les progression rules et tips
    const existing = id ? Store.getObjective(id) : null;

    const obj = {
      name: data.get('name').trim(),
      type: 'timed',
      holdSeconds: parseInt(data.get('holdSeconds')),
      releaseSeconds: parseInt(data.get('releaseSeconds')),
      repsPerSet: parseInt(data.get('repsPerSet')),
      setsPerDay: parseInt(data.get('setsPerDay')),
      restMinutes: parseInt(data.get('restMinutes')),
      durationDays: data.get('durationDays') ? parseInt(data.get('durationDays')) : null,
      activeDays: Objectives.normalizeActiveDays(data.getAll('activeDays')),
      startDate: data.get('startDate') || Store.today(),
      startTime: data.get('startTime') || null,
      endTime: data.get('endTime') || null,
      progressionRules: collectProgressionRules(data),
      tips: existing ? existing.tips : (preset ? preset.tips || [] : []),
      active: true
    };

    // Mode édition : conserver l'ID et la date de création
    if (id) {
      obj.id = id;
      if (existing) {
        obj.createdAt = existing.createdAt;
      }
    }

    // Validation
    if (!obj.name || !obj.holdSeconds || !obj.releaseSeconds || !obj.repsPerSet || !obj.setsPerDay) {
      alert('Remplis tous les champs obligatoires');
      return;
    }

    Store.saveObjective(obj);
    navigate('home');
  }

  /**
   * Collecte les règles de progression depuis le formulaire
   */
  function collectProgressionRules(data) {
    const rules = [];
    let i = 0;
    while (data.has(`rule_afterDays_${i}`)) {
      const afterDays = parseInt(data.get(`rule_afterDays_${i}`));
      if (!afterDays || afterDays <= 0) { i++; continue; }

      const rule = { afterDays };

      const hold = data.get(`rule_hold_${i}`);
      if (hold && parseInt(hold) > 0) rule.holdSeconds = parseInt(hold);

      const release = data.get(`rule_release_${i}`);
      if (release && parseInt(release) > 0) rule.releaseSeconds = parseInt(release);

      const reps = data.get(`rule_reps_${i}`);
      if (reps && parseInt(reps) > 0) rule.repsPerSet = parseInt(reps);

      const sets = data.get(`rule_sets_${i}`);
      if (sets && parseInt(sets) > 0) rule.setsPerDay = parseInt(sets);

      const note = data.get(`rule_note_${i}`);
      if (note && note.trim()) rule.note = note.trim();

      rules.push(rule);
      i++;
    }

    // Trie par afterDays croissant
    rules.sort((a, b) => a.afterDays - b.afterDays);
    return rules;
  }

  /**
   * Ajoute un nouveau palier de progression dans le formulaire
   */
  function addProgressionRule() {
    const container = document.getElementById('progressionRules');
    if (!container) return;

    // Supprime le message "aucune progression" s'il existe
    const noMsg = document.getElementById('noRulesMsg');
    if (noMsg) noMsg.remove();

    // Compte les règles existantes
    const existingRules = container.querySelectorAll('.progression-rule');
    const newIndex = existingRules.length;

    // Crée le HTML de la nouvelle règle
    const temp = document.createElement('div');
    temp.innerHTML = UI.renderProgressionRuleRow({ afterDays: '', holdSeconds: '', releaseSeconds: '', repsPerSet: '', setsPerDay: '', note: '' }, newIndex);
    container.appendChild(temp.firstElementChild);
  }

  /**
   * Supprime un palier de progression du formulaire
   */
  function removeProgressionRule(index) {
    const container = document.getElementById('progressionRules');
    if (!container) return;

    const rule = container.querySelector(`[data-rule-index="${index}"]`);
    if (rule) rule.remove();

    // Ré-indexe les règles restantes pour éviter les trous
    const remaining = container.querySelectorAll('.progression-rule');
    remaining.forEach((el, i) => {
      el.dataset.ruleIndex = i;
      el.querySelector('.progression-rule-title').textContent = `Palier ${i + 1}`;
      // Renomme les champs
      el.querySelectorAll('input').forEach(input => {
        input.name = input.name.replace(/_\d+$/, `_${i}`);
      });
      // Met à jour le onclick du bouton supprimer
      const delBtn = el.querySelector('[onclick*="removeProgressionRule"]');
      if (delBtn) delBtn.setAttribute('onclick', `App.removeProgressionRule(${i})`);
    });

    // Si plus de règles, affiche le message
    if (remaining.length === 0) {
      container.innerHTML = '<p class="text-muted text-sm" id="noRulesMsg">Aucune progression configurée. L\'exercice restera identique.</p>';
    }
  }

  /**
   * Démarre une série d'exercice minuté
   */
  function startTimedSet(objectiveId) {
    // Écran resté ouvert alors que le jour a changé : on le réaffiche avant d'enregistrer
    if (SessionDay.isStale(objectiveId)) {
      UI.renderSession(objectiveId);
      return;
    }

    // Arrête le timer de pause s'il tourne encore
    if (Timer.isRunning()) {
      Timer.stop();
      UI.updateTimerDisplay(null);
    }

    const obj = Store.getObjective(objectiveId);
    if (!obj) return;

    const session = SessionDay.getSession(objectiveId);
    if (!session) return;

    const nextIdx = Objectives.getNextSetIndex(session);
    if (nextIdx === -1) return;

    const params = Objectives.getTimedParams(obj);
    timedObjectiveId = objectiveId;
    SessionDay.markStart(objectiveId);

    // Initialise l'état de la machine
    timedState = {
      phase: 'hold',
      rep: 0,
      setIndex: nextIdx,
      countdown: params.holdSeconds * 10, // en dixièmes de seconde
      holdTotal: params.holdSeconds * 10,
      releaseTotal: params.releaseSeconds * 10,
      totalReps: params.repsPerSet,
      paused: false,
      intervalId: null
    };

    // Lire l'état du toggle vibration
    const vibCheckbox = document.getElementById('timedVibration');
    timedVibrationEnabled = vibCheckbox ? vibCheckbox.checked : true;

    // Masque le bouton démarrer, affiche les boutons de contrôle
    const startBtn = document.getElementById('timedStartBtn');
    const runningActions = document.getElementById('timedRunningActions');
    if (startBtn) startBtn.style.display = 'none';
    if (runningActions) runningActions.style.display = 'block';

    // Vibration initiale = contractez
    if (timedVibrationEnabled && 'vibrate' in navigator) {
      navigator.vibrate(150);
    }

    const voiceCheckbox = document.getElementById('timedVoice');
    if (voiceCheckbox) Voice.setEnabled(voiceCheckbox.checked);
    speakTimedPhase();

    // Premier affichage immédiat
    UI.updateTimedExerciseDisplay(timedState);

    // Démarre le tick à 100ms
    timedState.intervalId = setInterval(() => timedTick(), 100);
    keepScreenOn();
  }

  /**
   * Dicte la phase courante de l'exercice minuté (phases de 2 s ou plus uniquement)
   */
  function speakTimedPhase() {
    const hold = timedState.phase === 'hold';
    const total = hold ? timedState.holdTotal : timedState.releaseTotal;
    if (total < 20) return;
    Voice.speak(hold ? 'Contractez' : 'Relâchez');
  }

  /**
   * Tick de l'exercice minuté (appelé toutes les 100ms)
   */
  function timedTick() {
    if (!timedState || timedState.paused) return;

    timedState.countdown--;

    if (timedState.countdown <= 0) {
      if (timedState.phase === 'hold') {
        timedState.phase = 'release';
        timedState.countdown = timedState.releaseTotal;
        speakTimedPhase();
        // Double vibration = relâchez
        if (timedVibrationEnabled && 'vibrate' in navigator) {
          navigator.vibrate([80, 60, 80]);
        }
      } else if (timedState.phase === 'release') {
        timedState.rep++;
        if (timedState.rep >= timedState.totalReps) {
          timedState.phase = 'done';
          if (timedVibrationEnabled && 'vibrate' in navigator) {
            navigator.vibrate([200, 100, 200, 100, 200]);
          }
          completeTimedSet(timedObjectiveId);
          Voice.speak('Série terminée.');
          return;
        }
        timedState.phase = 'hold';
        timedState.countdown = timedState.holdTotal;
        speakTimedPhase();
        // Simple vibration = contractez
        if (timedVibrationEnabled && 'vibrate' in navigator) {
          navigator.vibrate(150);
        }
      }
    }

    UI.updateTimedExerciseDisplay(timedState);
  }

  /**
   * Met en pause / reprend l'exercice minuté
   */
  /**
   * Active/désactive les vibrations haptiques pendant l'exercice
   */
  function toggleTimedVibration() {
    const checkbox = document.getElementById('timedVibration');
    timedVibrationEnabled = checkbox ? checkbox.checked : !timedVibrationEnabled;
  }

  function pauseTimedExercise() {
    if (!timedState) return;

    timedState.paused = !timedState.paused;
    if (timedState.paused) Voice.cancel();

    const phaseEl = document.getElementById('timedPhase');
    const pauseBtn = document.getElementById('timedPauseBtn');

    if (timedState.paused) {
      if (phaseEl) phaseEl.textContent = 'EN PAUSE';
      if (pauseBtn) {
        pauseBtn.textContent = 'Reprendre';
        pauseBtn.classList.remove('btn-warning');
        pauseBtn.classList.add('btn-success');
      }
    } else {
      if (pauseBtn) {
        pauseBtn.textContent = 'Pause';
        pauseBtn.classList.remove('btn-success');
        pauseBtn.classList.add('btn-warning');
      }
    }
  }

  /**
   * Passe la série en cours (sans la compléter normalement)
   */
  function skipTimedSet() {
    stopTimedExercise();

    if (timedObjectiveId) {
      // Marque la série comme faite avec 0 reps
      const session = SessionDay.getSession(timedObjectiveId);
      if (session) {
        const nextIdx = Objectives.getNextSetIndex(session);
        if (nextIdx !== -1) {
          SessionDay.recordSet(timedObjectiveId, nextIdx, 0);
        }
      }
    }

    if (timedObjectiveId) {
      UI.renderTimedSession(timedObjectiveId);
    }
  }

  /**
   * Termine la série minutée en cours et lance le timer de pause
   */
  function completeTimedSet(objectiveId) {
    // Arrête le tick (sauvegarde l'état avant reset)
    const savedTimedState = timedState;
    stopTimedExercise();

    const session = SessionDay.getSession(objectiveId);
    if (!session) return;

    const setIndex = savedTimedState ? savedTimedState.setIndex : Objectives.getNextSetIndex(session);
    const reps = savedTimedState ? savedTimedState.rep : 0;

    // Valide la série avec le nombre de reps effectuées
    SessionDay.recordSet(objectiveId, setIndex, reps);

    // Vibration de confirmation
    if ('vibrate' in navigator) {
      navigator.vibrate([100, 50, 100]);
    }

    // Lance le timer de pause si pas la dernière série
    const obj = Store.getObjective(objectiveId);
    const updatedSession = SessionDay.getSession(objectiveId);
    const newNextIdx = Objectives.getNextSetIndex(updatedSession);

    if (newNextIdx !== -1 && obj) {
      Timer.start(
        obj.restMinutes,
        (data) => UI.updateTimerDisplay(data),
        () => {
          UI.updateTimerDisplay(null);
          if (currentView === 'session' && currentParam === objectiveId) {
            UI.renderTimedSession(objectiveId);
          }
        }
      );
    }

    // Re-render
    UI.renderTimedSession(objectiveId);
  }

  // --- Actions routine multi-segments ---

  /**
   * Initialise l'état pour le segment courant de la routine
   */
  function initRoutineSegment() {
    const seg = routineState.segments[routineState.segIndex];
    routineState.rep = 0;
    if (seg.kind === 'breathe') {
      routineState.phase = 'breathe';
      routineState.countdown = seg.durationSeconds * 10;
      routineState.total = seg.durationSeconds * 10;
    } else {
      // contract : commence par une contraction
      routineState.phase = 'hold';
      routineState.countdown = seg.holdSeconds * 10;
      routineState.total = seg.holdSeconds * 10;
    }
  }

  /**
   * Texte dicté à l'entrée d'un segment (consigne complète, ou simple nom de l'étape)
   */
  function routineIntroText(seg) {
    if (seg.voiceIntro !== undefined) return seg.voiceIntro;
    const label = Voice.toSpoken(seg.label);
    if (seg.kind === 'breathe' && seg.instruction) return `${label}. ${seg.instruction}.`;
    return label;
  }

  /**
   * Texte dicté au début d'une phase (contraction ou relâchement).
   * Les phases de moins de 2 s ne sont pas dictées : la voix ne suivrait pas le rythme.
   */
  function routinePhaseText(seg, phase, rep) {
    const seconds = phase === 'hold' ? seg.holdSeconds : seg.releaseSeconds;
    if (seconds < 2) return '';
    if (phase === 'hold') {
      return seg.holdVoice || Voice.toSpoken(seg.holdLabel || 'Contractez');
    }
    let text = seg.releaseVoice || Voice.toSpoken(seg.releaseLabel || 'Relâchez');
    // Les longues pauses laissent le temps de dicter la consigne (une seule fois)
    if (rep === 0 && seconds >= 20 && seg.releaseInstruction) {
      text += `. ${seg.releaseInstruction}.`;
    }
    return text;
  }

  /**
   * Dicte le début de la phase courante de la routine
   */
  function speakRoutinePhase() {
    const seg = routineState.segments[routineState.segIndex];
    if (seg.kind !== 'contract') return;
    Voice.speak(routinePhaseText(seg, routineState.phase, routineState.rep));
  }

  /**
   * Annonce le segment courant : le chrono attend la fin de la consigne avant de démarrer
   */
  function announceRoutineSegment() {
    const state = routineState;
    const text = routineIntroText(state.segments[state.segIndex]);
    if (!text || !Voice.isSupported() || !Voice.isEnabled()) {
      speakRoutinePhase();
      return;
    }
    state.introPending = true;
    Voice.speak(text, () => {
      if (routineState !== state) return;
      state.introPending = false;
      speakRoutinePhase();
      UI.updateRoutineDisplay(state);
    });
  }

  /**
   * Démarre une séance de routine (la prochaine séance non faite du jour)
   */
  function startRoutineSet(objectiveId) {
    // Écran resté ouvert alors que le jour a changé : on le réaffiche avant d'enregistrer
    if (SessionDay.isStale(objectiveId)) {
      UI.renderSession(objectiveId);
      return;
    }

    // Arrête le timer de pause s'il tourne encore
    if (Timer.isRunning()) {
      Timer.stop();
      UI.updateTimerDisplay(null);
    }

    const obj = Store.getObjective(objectiveId);
    if (!obj) return;

    const session = SessionDay.getSession(objectiveId);
    if (!session) return;

    const nextIdx = Objectives.getNextSetIndex(session);
    if (nextIdx === -1) return;

    const params = Objectives.getRoutineParams(obj);
    routineObjectiveId = objectiveId;
    SessionDay.markStart(objectiveId);

    routineState = {
      segments: params.segments,
      segIndex: 0,
      setIndex: nextIdx,
      paused: false,
      intervalId: null
    };
    initRoutineSegment();

    const vibCheckbox = document.getElementById('routineVibration');
    routineVibrationEnabled = vibCheckbox ? vibCheckbox.checked : true;

    const startBtn = document.getElementById('routineStartBtn');
    const runningActions = document.getElementById('routineRunningActions');
    if (startBtn) startBtn.style.display = 'none';
    if (runningActions) runningActions.style.display = 'block';

    // Vibration de démarrage
    if (routineVibrationEnabled && 'vibrate' in navigator) {
      navigator.vibrate(120);
    }

    const voiceCheckbox = document.getElementById('routineVoice');
    if (voiceCheckbox) Voice.setEnabled(voiceCheckbox.checked);
    announceRoutineSegment();

    UI.updateRoutineDisplay(routineState);
    routineState.intervalId = setInterval(() => routineTick(), 100);
    keepScreenOn();
  }

  /**
   * Passe au segment suivant de la routine (ou termine la séance)
   */
  function advanceRoutineSegment() {
    routineState.segIndex++;
    if (routineState.segIndex >= routineState.segments.length) {
      // Séance terminée
      if (routineVibrationEnabled && 'vibrate' in navigator) {
        navigator.vibrate([200, 100, 200, 100, 200]);
      }
      completeRoutineSet(routineObjectiveId);
      Voice.speak('Séance terminée, bravo.');
      return;
    }
    initRoutineSegment();
    announceRoutineSegment();
    // Vibration de transition selon le type du nouveau segment
    if (routineVibrationEnabled && 'vibrate' in navigator) {
      const seg = routineState.segments[routineState.segIndex];
      navigator.vibrate(seg.kind === 'contract' ? 150 : [60, 40, 60]);
    }
  }

  /**
   * Tick de la routine (appelé toutes les 100ms)
   */
  function routineTick() {
    if (!routineState || routineState.paused || routineState.introPending) return;

    routineState.countdown--;

    if (routineState.countdown <= 0) {
      const seg = routineState.segments[routineState.segIndex];

      if (seg.kind === 'breathe') {
        advanceRoutineSegment();
        if (!routineState) return;
      } else if (routineState.phase === 'hold') {
        routineState.phase = 'release';
        routineState.countdown = seg.releaseSeconds * 10;
        routineState.total = seg.releaseSeconds * 10;
        speakRoutinePhase();
        if (routineVibrationEnabled && 'vibrate' in navigator) {
          navigator.vibrate([80, 60, 80]);
        }
      } else {
        // fin d'un relâchement
        routineState.rep++;
        if (routineState.rep >= seg.reps) {
          advanceRoutineSegment();
          if (!routineState) return;
        } else {
          routineState.phase = 'hold';
          routineState.countdown = seg.holdSeconds * 10;
          routineState.total = seg.holdSeconds * 10;
          speakRoutinePhase();
          if (routineVibrationEnabled && 'vibrate' in navigator) {
            navigator.vibrate(150);
          }
        }
      }
    }

    UI.updateRoutineDisplay(routineState);
  }

  /**
   * Active/désactive les vibrations de la routine
   */
  function toggleRoutineVibration() {
    const checkbox = document.getElementById('routineVibration');
    routineVibrationEnabled = checkbox ? checkbox.checked : !routineVibrationEnabled;
  }

  /**
   * Active/désactive la voix de guidage (préférence commune à tous les exercices)
   */
  function toggleVoice(checkbox) {
    Voice.setEnabled(checkbox.checked);
    // Une consigne coupée ne doit pas laisser le chrono en attente
    if (!checkbox.checked && routineState && routineState.introPending) {
      routineState.introPending = false;
    }
  }

  /**
   * Met en pause / reprend la routine
   */
  function pauseRoutine() {
    if (!routineState) return;

    routineState.paused = !routineState.paused;

    if (routineState.paused) {
      Voice.cancel();
    } else if (routineState.introPending) {
      // La consigne a été coupée par la pause : on la redit avant de lancer le chrono
      announceRoutineSegment();
      UI.updateRoutineDisplay(routineState);
    }

    const phaseEl = document.getElementById('routinePhase');
    const pauseBtn = document.getElementById('routinePauseBtn');

    if (routineState.paused) {
      if (phaseEl) phaseEl.textContent = 'EN PAUSE';
      if (pauseBtn) {
        pauseBtn.textContent = 'Reprendre';
        pauseBtn.classList.remove('btn-warning');
        pauseBtn.classList.add('btn-success');
      }
    } else {
      if (pauseBtn) {
        pauseBtn.textContent = 'Pause';
        pauseBtn.classList.remove('btn-success');
        pauseBtn.classList.add('btn-warning');
      }
    }
  }

  /**
   * Passe la séance de routine en cours (marquée comme faite sans la terminer)
   */
  function skipRoutineSet() {
    stopRoutine();

    if (routineObjectiveId) {
      const session = SessionDay.getSession(routineObjectiveId);
      if (session) {
        const nextIdx = Objectives.getNextSetIndex(session);
        if (nextIdx !== -1) {
          SessionDay.recordSet(routineObjectiveId, nextIdx, 0);
        }
      }
      UI.renderRoutineSession(routineObjectiveId);
    }
  }

  /**
   * Termine la séance de routine en cours et lance le timer de pause si besoin
   */
  function completeRoutineSet(objectiveId) {
    const savedState = routineState;
    stopRoutine();

    const session = SessionDay.getSession(objectiveId);
    if (!session) return;

    const setIndex = savedState ? savedState.setIndex : Objectives.getNextSetIndex(session);
    SessionDay.recordSet(objectiveId, setIndex, 1);

    if ('vibrate' in navigator) {
      navigator.vibrate([100, 50, 100]);
    }

    // Lance le timer de pause si d'autres séances restent et qu'une pause est configurée
    const obj = Store.getObjective(objectiveId);
    const updatedSession = SessionDay.getSession(objectiveId);
    const newNextIdx = Objectives.getNextSetIndex(updatedSession);

    if (newNextIdx !== -1 && obj && obj.restMinutes > 0) {
      Timer.start(
        obj.restMinutes,
        (data) => UI.updateTimerDisplay(data),
        () => {
          UI.updateTimerDisplay(null);
          if (currentView === 'session' && currentParam === objectiveId) {
            UI.renderRoutineSession(objectiveId);
          }
        }
      );
    }

    UI.renderRoutineSession(objectiveId);
  }

  /**
   * Sauvegarde les modifications d'une routine (formulaire d'édition minimal)
   */
  function saveRoutineObjective(event) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);

    const id = data.get('id');
    const existing = id ? Store.getObjective(id) : null;
    if (!existing) { navigate('home'); return; }

    const name = data.get('name').trim();
    if (name) existing.name = name;
    existing.setsPerDay = data.get('setsPerDay') ? parseInt(data.get('setsPerDay')) : (existing.setsPerDay || 1);
    existing.restMinutes = data.get('restMinutes') ? parseInt(data.get('restMinutes')) : 0;
    existing.startTime = data.get('startTime') || null;
    existing.durationDays = data.get('durationDays') ? parseInt(data.get('durationDays')) : null;
    existing.activeDays = Objectives.normalizeActiveDays(data.getAll('activeDays'));

    // Réglages de la routine (paliers de difficulté)
    const settings = { ...(existing.settings || {}) };
    (existing.adjustables || []).forEach(adj => {
      const raw = data.get('adj_' + adj.key);
      if (raw) settings[adj.key] = parseInt(raw);
    });
    existing.settings = settings;

    Store.saveObjective(existing);
    navigate('home');
  }

  // --- Actions archivage ---

  /**
   * Archive un objectif (le retire de l'accueil sans perdre ses stats)
   */
  function archiveObjective(id) {
    Store.archiveObjective(id);
    navigate('home');
  }

  /**
   * Réactive un objectif archivé
   */
  function unarchiveObjective(id) {
    Store.unarchiveObjective(id);
    navigate('home');
  }

  /**
   * Affiche / masque la liste des objectifs archivés sur l'accueil
   */
  function toggleArchived() {
    const list = document.getElementById('archivedList');
    const chevron = document.getElementById('archivedChevron');
    if (!list) return;
    const isHidden = list.style.display === 'none';
    list.style.display = isHidden ? 'block' : 'none';
    if (chevron) chevron.textContent = isHidden ? '▾' : '▸';
  }

  // --- Actions compteurs ---

  /**
   * Sauvegarde un nouveau compteur
   */
  function saveCounter(event) {
    event.preventDefault();
    const form = event.target;
    const name = form.elements.name.value.trim();
    if (!name) return;

    Counters.create(name);
    navigate('home');
  }

  /**
   * Incrémente un compteur
   */
  function counterIncrement(counterId) {
    Counters.increment(counterId);
    refreshCurrentView();
  }

  /**
   * Décrémente un compteur
   */
  function counterDecrement(counterId) {
    Counters.decrement(counterId);
    refreshCurrentView();
  }

  /**
   * Supprime un compteur
   */
  function deleteCounter(id) {
    if (confirm('Supprimer ce compteur et son historique ?')) {
      Store.deleteCounter(id);
      navigate('home');
    }
  }

  // --- Actions paramètres ---

  /**
   * Exporte les données en JSON
   */
  function exportData() {
    const json = Store.exportData();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kountz-backup-${Store.today()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Importe des données depuis un fichier JSON
   */
  function importData(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      if (confirm('Cela remplacera toutes les données actuelles. Continuer ?')) {
        if (Store.importData(e.target.result)) {
          alert('Données importées avec succès !');
          navigate('home');
        } else {
          alert('Erreur lors de l\'import. Vérifie le fichier.');
        }
      }
    };
    reader.readAsText(file);
  }

  /**
   * Efface toutes les données
   */
  function clearAllData() {
    if (confirm('ATTENTION : Cela supprimera définitivement toutes les données. Continuer ?')) {
      if (confirm('Vraiment tout effacer ?')) {
        Store.clearAll();
        navigate('home');
      }
    }
  }

  /**
   * Demande les permissions de notification
   */
  function requestNotifications() {
    Timer.requestPermission().then(() => {
      navigate('settings');
    });
  }

  /**
   * Génère un deviceId unique et persistant
   */
  function getDeviceId() {
    let id = localStorage.getItem('kountz_device_id');
    if (!id) {
      id = 'dev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      localStorage.setItem('kountz_device_id', id);
    }
    return id;
  }

  /**
   * Enregistre l'abonnement push auprès du serveur et programme les rappels
   */
  async function registerPushAndSchedule() {
    if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) {
      return;
    }

    if (Notification.permission !== 'granted') return;

    try {
      const reg = await navigator.serviceWorker.ready;
      const deviceId = getDeviceId();

      // Vérifie si on a déjà un abonnement push
      let subscription = await reg.pushManager.getSubscription();

      if (!subscription) {
        // Convertit la clé VAPID en Uint8Array
        const vapidKey = base64UrlToUint8Array(VAPID_PUBLIC_KEY);
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidKey
        });
      }

      // Envoie l'abonnement au serveur
      await fetch(`${PUSH_SERVER}/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription, deviceId })
      });

      // Programme les rappels sur le serveur
      await scheduleReminders(deviceId);
    } catch (e) {
      console.log('Push registration failed:', e);
      // Fallback : rappels locaux via SW (même si moins fiable)
      scheduleLocalReminders();
    }
  }

  /**
   * Programme les rappels quotidiens sur le serveur push
   */
  async function scheduleReminders(deviceId) {
    const objectives = Store.getActiveObjectives();
    const reminders = [];
    const now = new Date();

    objectives.forEach((obj) => {
      const session = Store.getTodaySession(obj.id);
      if (session && session.completed) return;
      // Pas de rappel un jour de repos
      if (Objectives.isRestToday(obj, session)) return;

      const startTime = obj.startTime;
      if (!startTime) return;

      const [h, m] = startTime.split(':').map(Number);
      const reminderDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0);

      if (reminderDate <= now) {
        const { done: setsDone, target: setsTotal } = Objectives.getProgress(obj, session);
        if (setsDone < setsTotal) {
          const inOneHour = new Date(now.getTime() + 60 * 60 * 1000);
          reminders.push({
            id: obj.id,
            time: inOneHour.toISOString(),
            title: `Kountz - ${obj.name}`,
            body: `Il te reste des séries à faire ! (${setsDone}/${setsTotal})`
          });
        }
        return;
      }

      const reminderTarget = Objectives.getProgress(obj, null).target;
      const target = obj.type === 'timed' ? `${reminderTarget} séries`
        : obj.type === 'routine' ? `${reminderTarget} séance${reminderTarget > 1 ? 's' : ''}`
        : `${reminderTarget} ${obj.name.toLowerCase()}`;
      reminders.push({
        id: obj.id,
        time: reminderDate.toISOString(),
        title: `Kountz - ${obj.name}`,
        body: `C'est l'heure ! Objectif : ${target}`
      });
    });

    if (reminders.length > 0) {
      await fetch(`${PUSH_SERVER}/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, reminders })
      });
    }
  }

  /**
   * Fallback : rappels locaux via le Service Worker (moins fiable sur Android)
   */
  function scheduleLocalReminders() {
    if (!('serviceWorker' in navigator) || Notification.permission !== 'granted') return;

    navigator.serviceWorker.ready.then((reg) => {
      const objectives = Store.getActiveObjectives();
      const reminders = [];
      const now = new Date();

      objectives.forEach((obj) => {
        const session = Store.getTodaySession(obj.id);
        if (session && session.completed) return;
        if (Objectives.isRestToday(obj, session)) return;
        if (!obj.startTime) return;

        const [h, m] = obj.startTime.split(':').map(Number);
        const reminderDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0);

        if (reminderDate > now) {
          const reminderTarget = Objectives.getProgress(obj, null).target;
          const target = obj.type === 'timed' ? `${reminderTarget} séries`
            : obj.type === 'routine' ? `${reminderTarget} séance${reminderTarget > 1 ? 's' : ''}`
            : `${reminderTarget} ${obj.name.toLowerCase()}`;
          reminders.push({
            id: obj.id,
            time: reminderDate.getTime(),
            title: `Kountz - ${obj.name}`,
            body: `C'est l'heure ! Objectif : ${target}`
          });
        }
      });

      if (reminders.length > 0 && reg.active) {
        reg.active.postMessage({ type: 'SCHEDULE_REMINDERS', reminders });
      }
    });
  }

  /**
   * Force la mise à jour du Service Worker et recharge l'app
   */
  async function forceUpdate() {
    // URL propre sans hash ni query
    const baseUrl = window.location.origin + window.location.pathname.replace(/\/+$/, '/');
    const bustUrl = baseUrl + '?_=' + Date.now();

    // Rafraîchit d'abord le cache du navigateur, pour ne pas mélanger anciens et nouveaux fichiers
    const files = [baseUrl, ...Array.from(document.querySelectorAll('script[src], link[rel="stylesheet"]'))
      .map(el => el.src || el.href)];
    await Promise.all(files.map(f => fetch(f, { cache: 'reload' }).catch(() => {})));

    try {
      // 1. Désinscrit tous les SW
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      }
      // 2. Vide tous les caches
      if ('caches' in window) {
        const names = await caches.keys();
        await Promise.all(names.map(name => caches.delete(name)));
      }
    } catch (e) {
      // Continue même si ça échoue
    }

    // 3. Redirige avec cache-bust (le ? force le navigateur à re-fetch)
    window.location.href = bustUrl;
  }

  /**
   * Convertit une clé base64url en Uint8Array (pour applicationServerKey)
   */
  function base64UrlToUint8Array(base64Url) {
    const padding = '='.repeat((4 - base64Url.length % 4) % 4);
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/') + padding;
    const raw = atob(base64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  // --- Utilitaires ---

  /**
   * Rafraîchit la vue actuelle
   */
  function refreshCurrentView() {
    navigateInternal(currentView, currentParam, false);
  }

  // API publique
  return {
    init,
    navigate,
    saveObjective,
    deleteObjective,
    updatePreview,
    chooseSessionDay,
    completeCurrentSet,
    adjustSet,
    onSetInputChange,
    toggleTimer,
    skipTimer,
    createFromPreset,
    saveTimedObjective,
    addProgressionRule,
    removeProgressionRule,
    startTimedSet,
    toggleTimedVibration,
    pauseTimedExercise,
    skipTimedSet,
    completeTimedSet,
    startRoutineSet,
    toggleRoutineVibration,
    toggleVoice,
    pauseRoutine,
    skipRoutineSet,
    saveRoutineObjective,
    archiveObjective,
    unarchiveObjective,
    toggleArchived,
    saveCounter,
    counterIncrement,
    counterDecrement,
    deleteCounter,
    exportData,
    importData,
    clearAllData,
    requestNotifications,
    forceUpdate
  };
})();

/**
 * Démarre l'application. Si une mise à jour n'est arrivée qu'en partie (ancien index.html avec
 * les nouveaux scripts), recharge tout une fois au lieu d'afficher une page vide.
 */
function startApp() {
  const complete = typeof CatchUp !== 'undefined' && typeof SessionDay !== 'undefined' &&
    typeof CatchUpUI !== 'undefined' && !!Store.getMissedDays && !!Objectives.getOrCreateSession;
  if (!complete && navigator.onLine && !sessionStorage.getItem('kountz_repair')) {
    sessionStorage.setItem('kountz_repair', '1');
    App.forceUpdate();
    return;
  }
  if (complete) sessionStorage.removeItem('kountz_repair');
  App.init();
}

// Démarre l'application quand le DOM est prêt
document.addEventListener('DOMContentLoaded', startApp);
