'use strict';
// Плеер: добавьте эту страницу в OBS как «Браузер» (Browser Source).
// Включите «Управлять аудио через OBS», чтобы звук шёл отдельной дорожкой.
(() => {
  const params = new URLSearchParams(location.search);
  const hideStatus = params.has('clean'); // ?clean — не показывать служебную плашку
  const subEl = document.getElementById('sub');
  const statusEl = document.getElementById('status');
  const unlockEl = document.getElementById('unlock');

  let settings = { volume: 80, chime: true, alertChime: true, showSubtitles: true, maxDuration: 30 };
  let ws = null;
  let current = null; // { id, stop() }
  let audioCtx = null;

  function setStatus(text, ok) {
    statusEl.textContent = 'TTS: ' + text;
    statusEl.style.display = hideStatus || ok ? 'none' : 'block';
  }

  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=player`);
    ws.onopen = () => { setStatus('подключено', true); reportVoices(); };
    ws.onclose = () => { setStatus('нет связи с сервером, переподключение…', false); stopCurrent(); setTimeout(connect, 2000); };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'settings') applySettings(m.settings);
      else if (m.type === 'play') play(m);
      else if (m.type === 'stop') { if (current && current.id === m.id) stopCurrent(); }
    };
  }

  const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

  function applySettings(s) {
    settings = { ...settings, ...s };
    if (current && current.setVolume) current.setVolume(settings.volume / 100);
    if (!settings.showSubtitles) subEl.classList.remove('show');
  }

  function showSub(name, text, alert) {
    if (!settings.showSubtitles) return;
    subEl.innerHTML = '';
    subEl.classList.toggle('alert', Boolean(alert));
    if (alert) { subEl.append(document.createTextNode((alert === 'raid' ? '🚀 ' : '💜 ') + text)); subEl.classList.add('show'); return; }
    const b = document.createElement('b'); b.textContent = name + ': ';
    subEl.append(b, document.createTextNode(text));
    subEl.classList.add('show');
  }
  const hideSub = () => subEl.classList.remove('show');

  // короткий «дзынь» перед сообщением; для подписок/рейдов — фанфара
  function chime(alert) {
    if (alert && settings.alertChime) return fanfare();
    if (!settings.chime) return Promise.resolve();
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const t = audioCtx.currentTime;
      const vol = Math.max(0.0001, 0.25 * settings.volume / 100);
      [[880, 0], [1320, 0.12]].forEach(([f, d]) => {
        const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + d);
        g.gain.exponentialRampToValueAtTime(vol, t + d + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.25);
        o.connect(g).connect(audioCtx.destination);
        o.start(t + d); o.stop(t + d + 0.3);
      });
    } catch (_) {}
    return new Promise((r) => setTimeout(r, 450));
  }

  function fanfare() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const t = audioCtx.currentTime;
      const vol = Math.max(0.0001, 0.22 * settings.volume / 100);
      // до-ми-соль-до
      [[523.25, 0], [659.25, 0.13], [783.99, 0.26], [1046.5, 0.39]].forEach(([f, d], i, arr) => {
        const len = i === arr.length - 1 ? 0.6 : 0.16;
        const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
        o.type = 'triangle'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + d);
        g.gain.exponentialRampToValueAtTime(vol, t + d + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d + len);
        o.connect(g).connect(audioCtx.destination);
        o.start(t + d); o.stop(t + d + len + 0.05);
      });
    } catch (_) {}
    return new Promise((r) => setTimeout(r, 1100));
  }

  function stopCurrent() {
    if (current) { const c = current; current = null; c.stop(); }
    hideSub();
  }

  async function play(m) {
    stopCurrent();
    let done = false;
    const finish = (err) => {
      if (done) return; done = true;
      clearTimeout(limitTimer);
      if (err) send({ type: 'error', message: err });
      if (current && current.id === m.id) current = null;
      hideSub();
      send({ type: 'ended', id: m.id });
    };
    const limitTimer = setTimeout(() => { if (current && current.id === m.id) current.stop(); finish(); }, (m.maxDuration || settings.maxDuration) * 1000 + 1000);
    current = { id: m.id, stop: () => finish() };

    await chime(m.alert);
    if (done) return;
    showSub(m.displayName, m.text, m.alert);

    if (m.audioUrl) {
      const audio = new Audio(m.audioUrl);
      let fx = null;
      if (m.effect && m.effect !== 'none') {
        try {
          audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
          fx = TTSEffects.attach(audioCtx, audio, m.effect, settings.volume / 100);
          if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
        } catch (e) { fx = null; send({ type: 'error', message: 'эффект не применился: ' + e.message }); }
      }
      if (!fx) audio.volume = settings.volume / 100;
      current.setVolume = (v) => { if (fx) fx.setVolume(v); else audio.volume = v; };
      const cleanup = () => { audio.pause(); audio.removeAttribute('src'); if (fx) fx.stop(); };
      current.stop = () => { cleanup(); finish(); };
      // эхо и реверберация «звенят» после конца речи — даём им дозвучать
      audio.onended = () => setTimeout(() => { if (fx) fx.stop(); finish(); }, fx ? fx.tail * 1000 : 0);
      audio.onerror = () => { cleanup(); finish('не удалось воспроизвести аудио'); };
      try {
        await audio.play();
        if (fx && audioCtx.state !== 'running') askUnlock(() => audioCtx.resume());
      } catch (e) {
        if (e.name === 'NotAllowedError') askUnlock(() => { audioCtx && audioCtx.resume(); audio.play().catch(() => finish('браузер блокирует звук')); });
        else finish(e.message);
      }
    } else {
      speakBrowser(m, finish);
    }
  }

  function speakBrowser(m, finish) {
    if (!('speechSynthesis' in window)) return finish('Web Speech API недоступен в этом браузере');
    const u = new SpeechSynthesisUtterance(m.speech);
    const b = m.browser || {};
    const voices = speechSynthesis.getVoices();
    const v = (b.voice && voices.find((x) => x.name === b.voice))
      || voices.find((x) => /^ru/i.test(x.lang)) || null;
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'ru-RU';
    u.volume = settings.volume / 100;
    u.rate = Math.min(3, Math.max(0.3, 1 + (b.rate || 0) / 100));
    u.pitch = Math.min(2, Math.max(0, 1 + (b.pitch || 0) / 60));
    u.onend = () => finish();
    u.onerror = (e) => finish(e.error === 'interrupted' || e.error === 'canceled' ? null : 'ошибка синтеза браузера: ' + e.error);
    current.stop = () => { speechSynthesis.cancel(); finish(); };
    // громкость Web Speech нельзя поменять на лету — применится к следующему сообщению
    speechSynthesis.speak(u);
  }

  function askUnlock(cb) {
    unlockEl.style.display = 'flex';
    unlockEl.onclick = () => { unlockEl.style.display = 'none'; audioCtx && audioCtx.resume(); cb(); };
  }

  function reportVoices() {
    if (!('speechSynthesis' in window)) return;
    const list = speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang }));
    if (list.length) send({ type: 'browserVoices', voices: list });
  }
  if ('speechSynthesis' in window) {
    speechSynthesis.getVoices();
    speechSynthesis.addEventListener('voiceschanged', reportVoices);
  }
  connect();
})();
