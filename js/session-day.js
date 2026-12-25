/**
 * session-day.js - Jour pour lequel compte la séance affichée
 *
 * - par défaut, aujourd'hui ;
 * - avant 4 h, si la séance de la veille est entamée, on la continue ; si elle est
 *   manquée sans être entamée, on demande ;
 * - un exercice lancé compte pour le jour affiché à son départ, même fini après 4 h ;
 * - un jour choisi (hier ou un jour manqué) s'oublie dès que sa séance est terminée,
 *   et au plus tard à 4 h du matin.
 */

const SessionDay = (() => {
  // { objectiveId, date, pickedOn, pickedAtNight, showDone, startedAt } ; en mémoire seulement
  let target = null;

  function targetFor(objectiveId) {
    return target && target.objectiveId === objectiveId ? target : null;
  }

  /**
   * Fixe le jour visé pour un objectif
   */
  function pick(objectiveId, date) {
    target = {
      objectiveId,
      date,
      pickedOn: Store.today(),
      pickedAtNight: CatchUp.isNight(new Date()),
      showDone: false,
      startedAt: null
    };
  }

  /**
   * Oublie le jour visé, sauf s'il concerne l'objectif donné
   */
  function clearUnless(objectiveId) {
    if (target && target.objectiveId !== objectiveId) target = null;
  }

  /**
   * Vrai si le jour visé vaut encore
   */
  function isStillValid(current, today, night) {
    if (current.showDone || current.date === today) return true;
    const session = Store.getSessionForDate(current.objectiveId, current.date);
    if (session && session.completed) return false;
    // Séance ouverte normalement la veille : ce n'était pas un choix, on réévalue
    if (current.date === current.pickedOn) return false;
    if (current.pickedOn === today) return night || !current.pickedAtNight;
    // Rattrapage commencé dans la soirée : il se poursuit jusqu'à la fin de la nuit
    return night && !current.pickedAtNight && current.pickedOn === CatchUp.addDays(today, -1);
  }

  /**
   * Ce que l'écran de séance doit afficher maintenant
   * @returns {{ status: 'ready'|'choice'|'finished', date: string|null }}
   */
  function decide(objectiveId) {
    const today = Store.today();
    const night = CatchUp.isNight(new Date());
    const current = targetFor(objectiveId);
    if (current && isStillValid(current, today, night)) return { status: 'ready', date: current.date };

    const expired = Store.isChallengeExpired(Store.getObjective(objectiveId));
    const todayStarted = CatchUp.hasStarted(Store.getSessionForDate(objectiveId, today));
    const yesterday = CatchUp.addDays(today, -1);
    if (night && !todayStarted) {
      // Séance entamée la veille, jour de repos compris : elle continue
      const lastSession = Store.getSessionForDate(objectiveId, yesterday);
      if (CatchUp.hasStarted(lastSession) && !lastSession.completed) {
        return { status: 'ready', date: yesterday };
      }
      if (!expired && Store.getMissedDays(objectiveId).includes(yesterday)) {
        return { status: 'choice', date: null };
      }
    }
    return expired ? { status: 'finished', date: null } : { status: 'ready', date: today };
  }

  /**
   * Décide du jour et le retient : la série lancée depuis cet écran comptera pour lui
   */
  function resolve(objectiveId) {
    const decision = decide(objectiveId);
    const current = targetFor(objectiveId);
    if (decision.status !== 'ready') target = null;
    else if (!current || current.date !== decision.date) pick(objectiveId, decision.date);
    // L'écran « terminé » d'un jour rattrapé ne s'affiche qu'une fois
    else current.showDone = false;
    if (target) target.startedAt = null;
    return decision;
  }

  /**
   * Vrai si l'écran affiché ne correspond plus au bon jour (application restée ouverte)
   */
  function isStale(objectiveId) {
    const current = targetFor(objectiveId);
    if (!current) return false;
    const decision = decide(objectiveId);
    return decision.status !== 'ready' || decision.date !== current.date;
  }

  /**
   * Session du jour visé. Pour un autre jour qu'aujourd'hui, elle n'est enregistrée
   * qu'à la première série : ouvrir un jour manqué ne laisse pas de trace.
   */
  function getSession(objectiveId) {
    const current = targetFor(objectiveId);
    return Objectives.getOrCreateSession(objectiveId, current ? current.date : Store.today());
  }

  /**
   * Note l'heure de lancement d'un exercice guidé
   */
  function markStart(objectiveId) {
    const current = targetFor(objectiveId);
    if (!current) return;
    const now = new Date();
    current.startedAt = `${Store.toDateStr(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  /**
   * Enregistre une série pour le jour visé
   */
  function recordSet(objectiveId, setIndex, count) {
    const session = getSession(objectiveId);
    if (!session) return null;
    if (!session.id) Store.saveSession(session);
    const current = targetFor(objectiveId);
    const saved = Objectives.completeSet(session.id, setIndex, count, current ? current.startedAt : null);
    if (current) current.startedAt = null;
    if (current && saved && saved.completed) current.showDone = true;
    return saved;
  }

  return { pick, clearUnless, resolve, isStale, getSession, markStart, recordSet };
})();
