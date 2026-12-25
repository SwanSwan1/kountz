/**
 * catchup.js - Règles de dates du rattrapage (logique pure, sans stockage ni DOM)
 *
 * Une session garde dans `date` le jour POUR lequel elle compte. Quand une série est faite
 * un autre jour, on ajoute `completedOn` (vrai jour, YYYY-MM-DD) sur cette série. Les
 * anciennes sessions n'ont pas ce champ : elles sont considérées comme faites le jour même.
 * `startedAt` (YYYY-MM-DDTHH:MM) n'existe que sur une série lancée avant l'heure limite et
 * finie après : c'est alors le lancement qui compte.
 */

const CatchUp = (() => {
  // Avant cette heure, la nuit appartient encore à la veille
  const NIGHT_CUTOFF_HOUR = 4;

  /**
   * Ajoute n jours à une date YYYY-MM-DD (calcul en UTC, insensible au changement d'heure)
   */
  function addDays(dateStr, n) {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  /**
   * Vrai entre minuit et l'heure limite
   */
  function isNight(now) {
    return now.getHours() < NIGHT_CUTOFF_HOUR;
  }

  function hasStarted(session) {
    return !!session && (session.sets || []).some(s => s.actual !== null);
  }

  /**
   * Vrai si un instant (YYYY-MM-DDTHH:MM) appartient encore au jour donné, nuit comprise
   */
  function belongsToDay(dateStr, stamp) {
    return stamp < `${addDays(dateStr, 1)}T${String(NIGHT_CUTOFF_HOUR).padStart(2, '0')}:00`;
  }

  /**
   * Vrai si la séance est terminée le jour même, ou dans la nuit qui suit
   */
  function isOnTime(session) {
    if (!session.completed) return false;
    return (session.sets || []).every(s => !s.completedOn ||
      belongsToDay(session.date, s.startedAt || `${s.completedOn}T${s.completedAt}`));
  }

  /**
   * Vrai si le jour a été rattrapé plus tard : il compte pour le défi, pas pour le streak
   */
  function isCaughtUp(session) {
    return !!session && !!session.completed && !isOnTime(session);
  }

  /**
   * Vrai si une séance commencée pour un autre jour attend d'être finie
   */
  function isUnfinished(session) {
    return !!session && !session.completed && (session.sets || []).some(s => s.completedOn);
  }

  return { NIGHT_CUTOFF_HOUR, addDays, isNight, hasStarted, belongsToDay, isOnTime, isCaughtUp, isUnfinished };
})();
