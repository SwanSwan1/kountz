/**
 * voice.js - Voix de guidage (synthèse vocale du navigateur)
 * Dicte les consignes des exercices minutés et des routines.
 */

const Voice = (() => {
  const PREF_KEY = 'kountz_voice';

  // Jeton de l'énoncé en cours : invalide les rappels des énoncés annulés
  let token = 0;

  /**
   * Indique si la synthèse vocale est disponible sur cet appareil
   */
  function isSupported() {
    return typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof SpeechSynthesisUtterance !== 'undefined';
  }

  /**
   * Préférence utilisateur (activée par défaut)
   */
  function isEnabled() {
    try {
      return localStorage.getItem(PREF_KEY) !== '0';
    } catch (e) {
      console.error('Lecture de la préférence voix impossible', e);
      return true;
    }
  }

  /**
   * Enregistre la préférence utilisateur ; coupe la voix si désactivée
   */
  function setEnabled(enabled) {
    try {
      localStorage.setItem(PREF_KEY, enabled ? '1' : '0');
    } catch (e) {
      console.error('Enregistrement de la préférence voix impossible', e);
    }
    if (!enabled) cancel();
  }

  /**
   * Choisit une voix française si l'appareil en propose une
   */
  function pickFrenchVoice() {
    const voices = window.speechSynthesis.getVoices() || [];
    return voices.find(v => v.lang === 'fr-FR') ||
      voices.find(v => v.lang && v.lang.toLowerCase().indexOf('fr') === 0) ||
      null;
  }

  /**
   * Prononce un texte en interrompant l'énoncé précédent.
   * @param {string} text - texte à dire
   * @param {function} [onDone] - appelé une seule fois à la fin (ou si la voix est indisponible)
   */
  function speak(text, onDone) {
    const myToken = ++token;
    let finished = false;
    let guard = null;
    const done = () => {
      if (finished) return;
      finished = true;
      if (guard) clearTimeout(guard);
      if (onDone && myToken === token) onDone();
    };

    if (!text || !isSupported() || !isEnabled()) {
      done();
      return;
    }

    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'fr-FR';
      const voice = pickFrenchVoice();
      if (voice) utter.voice = voice;
      utter.onend = done;
      utter.onerror = done;
      // Garde-fou : certains navigateurs ne signalent jamais la fin de l'énoncé
      guard = setTimeout(done, 2500 + text.length * 110);
      synth.speak(utter);
    } catch (e) {
      console.error('Synthèse vocale impossible', e);
      done();
    }
  }

  /**
   * Coupe la voix ; les rappels des énoncés en cours ne seront pas appelés
   */
  function cancel() {
    token++;
    if (!isSupported()) return;
    try {
      window.speechSynthesis.cancel();
    } catch (e) {
      console.error('Arrêt de la voix impossible', e);
    }
  }

  /**
   * Transforme un libellé d'écran en texte prononçable
   * (« Mains libres · série 1/5 » → « Mains libres, série 1 sur 5 », « POUSSEZ » → « Poussez »)
   */
  function toSpoken(label) {
    if (!label) return '';
    let text = String(label).replace(/\s*·\s*/g, ', ').replace(/(\d+)\s*\/\s*(\d+)/g, '$1 sur $2');
    if (text === text.toUpperCase()) {
      text = text.charAt(0) + text.slice(1).toLowerCase();
    }
    return text;
  }

  return { isSupported, isEnabled, setEnabled, speak, cancel, toSpoken };
})();
