/**
 * catchup-ui.js - Affichage du rattrapage (choix après minuit, jours manqués, bilan du défi)
 */

const CatchUpUI = (() => {

  /**
   * Date lisible : « mercredi 24 décembre »
   */
  function longDate(dateStr) {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('fr-FR',
      { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function shortDate(dateStr) {
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('fr-FR',
      { day: 'numeric', month: 'short' });
  }

  function isYesterday(dateStr) {
    return dateStr === CatchUp.addDays(Store.today(), -1);
  }

  /**
   * Vrai pour la veille tant que la nuit n'est pas finie, ou si sa séance a été faite à temps :
   * ce n'est pas un rattrapage
   */
  function isLastNight(objectiveId, dateStr) {
    if (!isYesterday(dateStr)) return false;
    const session = Store.getSessionForDate(objectiveId, dateStr);
    return CatchUp.isNight(new Date()) || (!!session && CatchUp.isOnTime(session));
  }

  function days(n) {
    return `${n} jour${n > 1 ? 's' : ''}`;
  }

  /**
   * « aujourd'hui », « pour hier » ou « pour le mercredi 24 décembre »
   */
  function dayPhrase(dateStr) {
    if (dateStr === Store.today()) return 'aujourd\'hui';
    return isYesterday(dateStr) ? 'pour hier' : `pour le ${longDate(dateStr)}`;
  }

  /**
   * Titre de fin de séance : celui du jour, ou celui du jour visé
   */
  function doneTitle(objectiveId, dateStr, todayTitle) {
    if (dateStr === Store.today()) return todayTitle;
    return isLastNight(objectiveId, dateStr) ? 'Séance d\'hier terminée !' : 'Jour rattrapé !';
  }

  /**
   * Heure d'une série, précédée de sa vraie date si elle a été faite un autre jour
   */
  function setTime(set) {
    return set.completedOn ? `${shortDate(set.completedOn)}, ${set.completedAt}` : set.completedAt;
  }

  function header(title, backView = 'home', backParam = '') {
    return `
      <header class="header">
        <button class="btn-icon btn-icon-touch" onclick="App.navigate('${backView}'${backParam ? `, '${backParam}'` : ''})" aria-label="Retour">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M15 18l-6-6 6-6"/>
          </svg>
        </button>
        <h1>${UI.escHtml(title)}</h1>
        <div style="width:44px"></div>
      </header>
    `;
  }

  /**
   * Prépare l'écran de séance : renvoie le jour visé, ou null si un autre écran
   * (choix après minuit, bilan du défi terminé) a été affiché à la place
   */
  function prepareDay(objectiveId) {
    const { status, date } = SessionDay.resolve(objectiveId);
    if (status === 'choice') renderNightChoice(objectiveId);
    if (status === 'finished') renderCatchUp(objectiveId);
    return date;
  }

  /**
   * Choix en un toucher juste après minuit
   */
  function renderNightChoice(objectiveId) {
    const obj = Store.getObjective(objectiveId);
    const today = Store.today();
    const yesterday = CatchUp.addDays(today, -1);

    UI.render(`
      ${header(obj.name)}
      <div class="catchup-panel">
        <h2>Pour quel jour compte cette séance ?</h2>
        <p class="text-muted">Il est minuit passé et la séance d'hier n'est pas terminée.</p>
        <button class="btn btn-lg btn-primary btn-block catchup-choice" onclick="App.chooseSessionDay('${obj.id}', '${yesterday}')">
          Compter pour hier
          <small>${longDate(yesterday)}</small>
        </button>
        <button class="btn btn-block btn-outline catchup-choice" onclick="App.chooseSessionDay('${obj.id}', '${today}')">
          Compter pour aujourd'hui
          <small>${longDate(today)}</small>
        </button>
      </div>
    `);
  }

  function bannerHtml(text, button) {
    return `
      <div class="catchup-banner">
        <p>${text}</p>
        ${button}
      </div>
    `;
  }

  /**
   * Bandeau de la séance : jour visé s'il n'est pas aujourd'hui, ou rattrapage à reprendre
   */
  function dayBanner(objectiveId, dateStr) {
    const today = Store.today();
    const button = (day, label) => `<button class="btn btn-sm btn-outline btn-touch" onclick="App.chooseSessionDay('${objectiveId}', '${day}')">${label}</button>`;

    if (dateStr === today) {
      const unfinished = Store.getMissedDays(objectiveId).reverse()
        .find(d => CatchUp.isUnfinished(Store.getSessionForDate(objectiveId, d)));
      if (!unfinished) return '';
      const sets = Store.getSessionForDate(objectiveId, unfinished).sets;
      const done = sets.filter(s => s.actual !== null).length;
      return bannerHtml(`Séance commencée ${dayPhrase(unfinished)} : ${done} sur ${sets.length}.`, button(unfinished, 'Reprendre'));
    }

    const text = isLastNight(objectiveId, dateStr)
      ? `Cette séance compte pour <strong>hier</strong>, ${longDate(dateStr)}.`
      : `<strong>Rattrapage</strong> : cette séance compte ${dayPhrase(dateStr)}.`;
    const expired = Store.isChallengeExpired(Store.getObjective(objectiveId));
    return bannerHtml(text, expired ? '' : button(today, 'Passer à aujourd\'hui'));
  }

  /**
   * Bouton de rattrapage : direct s'il reste un seul jour, sinon vers la liste
   * @param {boolean} prominent - Mis en avant quand la séance affichée est terminée
   */
  function catchUpButton(objectiveId, prominent, currentDay = null) {
    if (Store.getObjective(objectiveId).archived) return '';
    const missed = Store.getMissedDays(objectiveId).filter(d => d !== currentDay);
    if (missed.length === 0) return '';

    const single = missed.length === 1 ? missed[0] : null;
    const label = !single ? `Rattraper un jour manqué (${missed.length})`
      : isYesterday(single) ? 'Rattraper hier'
      : `Rattraper le ${shortDate(single)}`;
    const action = single
      ? `App.chooseSessionDay('${objectiveId}', '${single}')`
      : `App.navigate('catchUp', '${objectiveId}')`;
    return `
      <button class="btn btn-block btn-touch catchup-button ${prominent ? 'btn-primary' : 'btn-outline'}" onclick="${action}">
        ${label}
      </button>
    `;
  }

  /**
   * « dont 2 jours rattrapés », ou rien
   */
  function caughtUpNote(challenge) {
    if (!challenge || challenge.daysCaughtUp === 0) return '';
    const n = challenge.daysCaughtUp;
    return `<p class="catchup-note">dont ${days(n)} rattrapé${n > 1 ? 's' : ''}</p>`;
  }

  /**
   * Bilan d'un défi terminé, ou rien s'il est en cours
   */
  function challengeResult(challenge) {
    if (!challenge || !challenge.isFinished) return '';
    if (challenge.plannedDays === 0) {
      return `
        <div class="catchup-result">
          <h2>Défi terminé</h2>
          <p class="text-muted">Aucun jour d'exercice n'était prévu sur cette période.</p>
        </div>`;
    }
    if (challenge.isSuccess) {
      return `
        <div class="catchup-result">
          <h2 class="text-success">Défi réussi !</h2>
          <p>${days(challenge.daysCompleted)} sur ${challenge.plannedDays}</p>
          ${caughtUpNote(challenge)}
        </div>`;
    }
    return `
      <div class="catchup-result">
        <h2>Défi pas encore réussi</h2>
        <p>${days(challenge.daysCompleted)} sur ${challenge.plannedDays}</p>
        ${caughtUpNote(challenge)}
        <p class="text-muted">Rattrape ${days(challenge.daysMissed)} pour le réussir.</p>
      </div>`;
  }

  /**
   * Écran « jours à rattraper » (et bilan quand le défi est terminé)
   */
  function renderCatchUp(objectiveId) {
    const obj = Store.getObjective(objectiveId);
    if (!obj) {
      UI.renderHome();
      return;
    }
    const challenge = Store.getChallengeInfo(objectiveId);
    const expired = Store.isChallengeExpired(obj);
    const missed = Store.getMissedDays(objectiveId).reverse();

    let html = expired ? header(obj.name) : header(obj.name, 'session', obj.id);
    html += challengeResult(challenge);

    if (missed.length > 0) {
      html += `
        <section class="section">
          <h2 class="catchup-title">Jours à rattraper</h2>
          <p class="text-muted text-sm">Choisis un jour, puis fais la séance. Elle comptera pour ce jour.</p>
          <div class="catchup-days">`;
      missed.forEach(d => {
        html += `
            <button class="catchup-day" onclick="App.chooseSessionDay('${obj.id}', '${d}')">
              <span>${longDate(d)}</span>
              ${isYesterday(d) ? '<span class="text-muted text-sm">hier</span>' : ''}
            </button>`;
      });
      html += `</div></section>`;
    } else if (!expired) {
      html += `<div class="empty-state"><p>Aucun jour à rattraper</p></div>`;
    }

    if (expired) {
      html += `
        <button class="btn btn-block btn-outline btn-touch catchup-button" onclick="App.navigate('statsObjective', '${obj.id}')">Voir les statistiques</button>
        <button class="btn btn-block btn-outline btn-touch catchup-button" onclick="App.archiveObjective('${obj.id}')">Archiver ce défi</button>`;
    }
    UI.render(html);
  }

  /**
   * État d'un défi terminé, en une ligne
   */
  function finishedStatus(challenge) {
    if (challenge.plannedDays === 0) return '<div class="text-sm text-muted">Aucun jour d\'exercice prévu</div>';
    if (challenge.isSuccess) return '<div class="text-sm text-success">Défi réussi !</div>';
    return `<div class="text-sm text-warning">${days(challenge.daysMissed)} à rattraper</div>`;
  }

  /**
   * Section repliable de l'accueil : défis arrivés à leur terme, ouverte si récent
   */
  function finishedSection() {
    const finished = Store.getFinishedChallenges();
    if (finished.length === 0) return '';
    const recentLimit = CatchUp.addDays(Store.today(), -14);
    const recent = finished.some(o => Store.getChallengeEndDate(o) >= recentLimit);

    let html = `
      <details class="section catchup-finished" ${recent ? 'open' : ''}>
        <summary>Défis terminés (${finished.length})</summary>`;
    finished.forEach(obj => {
      const challenge = Store.getChallengeInfo(obj.id);
      html += `
        <div class="card" onclick="App.navigate('catchUp', '${obj.id}')">
          <div class="card-content">
            <div class="card-title">${UI.escHtml(obj.name)}</div>
            ${finishedStatus(challenge)}
          </div>
          <div class="card-arrow">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path d="M7 4l6 6-6 6" stroke="currentColor" stroke-width="2"/>
            </svg>
          </div>
        </div>`;
    });
    return html + `</details>`;
  }

  /**
   * Historique des jours rattrapés, avec la vraie date et heure (vue statistiques)
   */
  function historySection(objectiveId) {
    const caughtUp = Store.getSessionsForObjective(objectiveId)
      .filter(CatchUp.isCaughtUp)
      .sort((a, b) => b.date.localeCompare(a.date));
    if (caughtUp.length === 0) return '';

    let html = `
      <section class="section">
        <h3>Jours rattrapés (${caughtUp.length})</h3>
        <div class="sets-list catchup-history">`;
    caughtUp.forEach(s => {
      const last = s.sets.filter(x => x.completedOn)
        .sort((a, b) => (a.completedOn + a.completedAt).localeCompare(b.completedOn + b.completedAt))
        .pop();
      html += `
          <div class="set-done">
            <span class="set-done-val">${longDate(s.date)}</span>
            <span class="text-muted text-sm">fait le ${setTime(last)}</span>
          </div>`;
    });
    return html + `
        </div>
        <p class="text-muted text-sm">Un jour rattrapé compte pour le défi, pas pour le streak. Une séance finie avant ${CatchUp.NIGHT_CUTOFF_HOUR} h du matin compte comme faite la veille.</p>
      </section>`;
  }

  return {
    dayPhrase,
    doneTitle,
    setTime,
    prepareDay,
    dayBanner,
    catchUpButton,
    caughtUpNote,
    challengeResult,
    renderCatchUp,
    finishedSection,
    historySection
  };
})();
