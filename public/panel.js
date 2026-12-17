'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const h = (tag, attrs = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  };

  let ws;
  let S = {};          // настройки
  let state = {};      // очередь/история/статусы
  let logs = [];
  let voicesDraft = null;
  let EFFECTS = {};
  let browserVoices = [];
  let previewCtx = null;

  // ---------------- Схема вкладки «Настройки» ----------------
  const SCHEMA = [
    { title: 'Подключение к Twitch', fields: [
      { key: 'channel', label: 'Канал', type: 'text', desc: 'Логин канала, чат которого озвучивать. Например: mychannel' },
      { key: 'botUsername', label: 'Логин бота', type: 'text', desc: 'Необязательно. Нужен, чтобы отвечать в чат на команды.' },
      { key: 'botToken', label: 'OAuth-токен бота', type: 'password', desc: 'Необязательно. Формат oauth:xxxx. Хранится только на этом компьютере.' },
      { key: 'replyInChat', label: 'Отвечать в чат', type: 'bool', desc: 'Ответы на !голос, !голоса и команды модераторов.' },
    ] },
    { title: 'Как запускается озвучка', fields: [
      { key: 'prefixEnabled', label: 'Озвучивать по префиксу', type: 'bool' },
      { key: 'prefix', label: 'Префикс', type: 'text', desc: 'Сообщение «!!! текст» будет озвучено.' },
      { key: 'rewardId', label: 'ID награды за баллы', type: 'text', desc: 'Сообщения с этой наградой (требующей текст) озвучиваются целиком. Активируйте награду в чате — её ID появится в журнале событий, скопируйте его сюда.' },
      { key: 'minBits', label: 'Озвучивать битсы от', type: 'number', desc: '0 — выключено. Сообщения с битсами от N озвучиваются без префикса.' },
      { key: 'paidBypassAccess', label: 'Платные — без ограничений', type: 'bool', desc: 'Награды и битсы игнорируют уровень доступа, кулдаун и лимит очереди.' },
    ] },
    { title: 'Доступ и лимиты', fields: [
      { key: 'accessLevel', label: 'Кто может озвучивать', type: 'select', options: [['everyone', 'Все'], ['subscribers', 'Подписчики и выше'], ['vip', 'VIP и выше'], ['moderators', 'Только модераторы']] },
      { key: 'userCooldown', label: 'Кулдаун зрителя, с', type: 'number' },
      { key: 'modsBypassCooldown', label: 'Модераторы без кулдауна', type: 'bool' },
      { key: 'globalCooldown', label: 'Пауза между сообщениями, с', type: 'number' },
      { key: 'maxQueue', label: 'Макс. длина очереди', type: 'number' },
      { key: 'maxLength', label: 'Макс. длина текста', type: 'number', desc: 'Длиннее — обрезается по слову.' },
      { key: 'maxDuration', label: 'Макс. длительность, с', type: 'number', desc: 'Слишком длинное сообщение будет оборвано.' },
      { key: 'delaySeconds', label: 'Задержка перед озвучкой, с', type: 'number', desc: 'Модераторы успеют удалить плохое сообщение — оно не прозвучит.' },
      { key: 'syncModeration', label: 'Синхронизация с модерацией', type: 'bool', desc: 'Удалённые сообщения, таймауты и баны убираются из очереди (и прерываются).' },
    ] },
    { title: 'Чтение', fields: [
      { key: 'defaultVoice', label: 'Голос по умолчанию', type: 'voice' },
      { key: 'detectLanguage', label: 'Русский + английский', type: 'bool', desc: 'Английские слова читаются английским голосом, русские — русским. Настраивается во вкладке «Голоса».' },
      { key: 'readUsername', label: 'Читать ник', type: 'bool' },
      { key: 'usernameTemplate', label: 'Шаблон', type: 'text', desc: '{user} — ник, {text} — сообщение.' },
      { key: 'chime', label: 'Звук перед сообщением', type: 'bool' },
      { key: 'showSubtitles', label: 'Субтитры в оверлее', type: 'bool' },
    ] },
    { title: 'Подписки и рейды', fields: [
      { key: 'announceSubs', label: 'Новые подписки', type: 'bool' },
      { key: 'subTemplate', label: 'Шаблон подписки', type: 'text', desc: '{user}, {tier} — уровень 1/2/3' },
      { key: 'primeTemplate', label: 'Шаблон Prime', type: 'text' },
      { key: 'announceResubs', label: 'Переподписки', type: 'bool' },
      { key: 'resubTemplate', label: 'Шаблон переподписки', type: 'text', desc: '{user}, {months} — месяцев, {message} — сообщение зрителя' },
      { key: 'readResubMessage', label: 'Читать сообщение зрителя', type: 'bool', desc: 'Проходит через те же фильтры, что и чат.' },
      { key: 'announceGifts', label: 'Подарочные подписки', type: 'bool' },
      { key: 'giftTemplate', label: 'Шаблон подарка', type: 'text', desc: '{user} — даритель, {recipient} — получатель' },
      { key: 'massGiftTemplate', label: 'Шаблон пачки подарков', type: 'text', desc: '{user}, {count} — сколько подписок' },
      { key: 'announceRaids', label: 'Рейды', type: 'bool' },
      { key: 'raidTemplate', label: 'Шаблон рейда', type: 'text', desc: '{user} — канал-рейдер, {viewers} — зрителей' },
      { key: 'raidMinViewers', label: 'Рейд от N зрителей', type: 'number' },
      { key: 'alertVoice', label: 'Голос объявлений', type: 'voice', withDefault: true },
      { key: 'alertsFirst', label: 'Объявления без очереди', type: 'bool', desc: 'Встают перед обычными сообщениями.' },
      { key: 'alertChime', label: 'Фанфара перед объявлением', type: 'bool' },
    ], tests: true },
    { title: 'Фильтры', fields: [
      { key: 'removeEmotes', label: 'Убирать смайлы Twitch', type: 'bool' },
      { key: 'removeLinks', label: 'Убирать ссылки', type: 'bool' },
      { key: 'linkReplacement', label: 'Ссылку заменить на', type: 'text' },
      { key: 'maxRepeatChars', label: 'Повтор символов, макс.', type: 'number', desc: '«аааааа» → «ааа». 0 — не ограничивать.' },
      { key: 'maxRepeatWords', label: 'Повтор слов подряд, макс.', type: 'number' },
      { key: 'bannedWords', label: 'Запрещённые слова', type: 'list', desc: 'По одному на строку. Срабатывает и на часть слова.' },
      { key: 'bannedWordsAction', label: 'Если найдено', type: 'select', options: [['replace', 'Заменить слово'], ['block', 'Не озвучивать сообщение']] },
      { key: 'bannedWordReplacement', label: 'Замена', type: 'text' },
      { key: 'bannedUsers', label: 'Заблокированные зрители', type: 'list', desc: 'Логины по одному на строку (боты уже добавлены).' },
    ] },
    { title: 'Команды', fields: [
      { key: 'allowViewerVoice', label: 'Зрители выбирают голос', type: 'bool' },
      { key: 'allowInlineVoice', label: 'Голос на одно сообщение', type: 'bool', desc: '«!!! [бурундук] текст»' },
      { key: 'allowEffects', label: 'Эффекты к голосам', type: 'bool', desc: '«!голос дмитрий+эхо», «!!! [эмма+рация] текст»' },
      { key: 'voiceCommand', label: 'Команда выбора голоса', type: 'text' },
      { key: 'voicesCommand', label: 'Команда списка голосов', type: 'text' },
      { key: 'modCommand', label: 'Команда модераторов', type: 'text' },
    ] },
  ];

  // ---------------- WebSocket ----------------
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=panel`);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'init') {
        S = m.settings; state = m.state; logs = m.logs; EFFECTS = m.effects || {}; setBrowserVoices(m.browserVoices || []);
        buildSettings(); renderAll(); renderLog(); voicesDraft = null; renderVoices();
      } else if (m.type === 'settings') {
        S = m.settings; syncControls(); renderVoiceSelects(); renderUserVoices(); renderHelp();
        if (!voicesDraft) renderVoices();
      } else if (m.type === 'state') { state = m.state; renderState(); }
      else if (m.type === 'log') { logs.push(m.entry); if (logs.length > 200) logs.shift(); appendLog(m.entry); }
      else if (m.type === 'toast') toast(m.text);
      else if (m.type === 'browserVoices') setBrowserVoices(m.voices);
    };
    ws.onclose = () => {
      $('#chatBadge').className = 'badge bad'; $('#chatBadge').textContent = 'Сервер недоступен';
      setTimeout(connect, 2000);
    };
  }
  const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
  const update = (patch) => send({ type: 'update', patch });

  function toast(text) {
    const t = $('#toast'); t.textContent = text; t.classList.add('show');
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 2500);
  }

  // ---------------- Вкладки ----------------
  $$('nav button').forEach((b) => b.addEventListener('click', () => {
    $$('nav button').forEach((x) => x.classList.toggle('active', x === b));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  }));

  // ---------------- Пульт ----------------
  $$('#tab-main [data-key]').forEach((el) => {
    const key = el.dataset.key;
    if (el.type === 'checkbox') el.addEventListener('change', () => update({ [key]: el.checked }));
    else {
      el.addEventListener('input', () => { S[key] = Number(el.value); syncSliderLabels(); });
      el.addEventListener('change', () => update({ [key]: Number(el.value) }));
      // громкость применяется сразу, без ожидания отпускания ползунка
      if (key === 'volume') el.addEventListener('input', throttle(() => update({ volume: Number(el.value) }), 120));
    }
  });
  $('#skipBtn').onclick = () => send({ type: 'skip' });
  $('#clearBtn').onclick = () => confirm('Очистить очередь?') && send({ type: 'clear' });
  const testVoiceId = () => {
    const v = $('#testVoice').value, fx = $('#testEffect').value;
    if (!fx) return v;
    return (v || S.defaultVoice) + '+' + EFFECTS[fx].names[0];
  };
  $('#testBtn').onclick = () => send({ type: 'test', text: $('#testText').value, voiceId: testVoiceId() });
  $('#testText').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#testBtn').click(); });
  $('#previewBtn').onclick = () => preview(testVoiceId(), $('#testText').value);
  $('#resetBtn').onclick = () => confirm('Сбросить все настройки (кроме канала и токена)?') && send({ type: 'reset' });

  function throttle(fn, ms) { let t = 0, timer; return () => { const now = Date.now(); clearTimeout(timer); if (now - t > ms) { t = now; fn(); } else timer = setTimeout(fn, ms); }; }

  async function preview(voice, text) {
    try {
      const r = await fetch(`/api/preview?voice=${encodeURIComponent(voice || '')}&text=${encodeURIComponent(text || '')}`).then((x) => x.json());
      if (r.error) return toast('Ошибка: ' + r.error);
      if (r.audioUrl) {
        const a = new Audio(r.audioUrl);
        let fx = null;
        if (r.effect && r.effect !== 'none') {
          previewCtx = previewCtx || new AudioContext();
          previewCtx.resume();
          fx = TTSEffects.attach(previewCtx, a, r.effect, S.volume / 100);
        }
        if (!fx) a.volume = S.volume / 100;
        a.onended = () => fx && setTimeout(fx.stop, fx.tail * 1000);
        a.play();
      }
      else if (r.browser) {
        TTSSpeech.speak(r.browser.segments, { rate: r.browser.rate, pitch: r.browser.pitch, volume: S.volume / 100 }, () => {}, (e) => toast(e));
      }
    } catch (e) { toast('Ошибка: ' + e.message); }
  }

  function syncSliderLabels() {
    $('#volumeVal').textContent = S.volume + '%';
    $('#rateVal').textContent = (S.rate > 0 ? '+' : '') + S.rate + '%';
    $('#pitchVal').textContent = (S.pitch > 0 ? '+' : '') + S.pitch + ' Гц';
  }

  function syncControls() {
    $$('#tab-main [data-key]').forEach((el) => {
      const v = S[el.dataset.key];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (document.activeElement !== el) el.value = v;
    });
    syncSliderLabels();
    $$('#settingsForm [data-key]').forEach((el) => {
      if (document.activeElement === el) return;
      const key = el.dataset.key; const v = S[key];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (el.tagName === 'TEXTAREA') el.value = (v || []).join('\n');
      else if (el.type === 'password') el.placeholder = S.botTokenSet ? '•••••••• (сохранён)' : 'oauth:...';
      else el.value = v ?? '';
    });
  }

  // ---------------- Настройки ----------------
  function buildSettings() {
    const form = $('#settingsForm');
    form.innerHTML = '';
    for (const group of SCHEMA) {
      const card = h('div', { class: 'card' }, h('h2', {}, group.title));
      for (const f of group.fields) {
        let input;
        const id = 'f_' + f.key;
        if (f.type === 'bool') {
          input = h('label', { class: 'switch' }, h('input', { type: 'checkbox', id, 'data-key': f.key, onchange: (e) => update({ [f.key]: e.target.checked }) }), h('span'));
        } else if (f.type === 'select' || f.type === 'voice') {
          input = h('select', { id, 'data-key': f.key, class: f.type === 'voice' ? 'voiceSelect' : '', 'data-with-default': f.withDefault ? '1' : null, onchange: (e) => update({ [f.key]: e.target.value }) },
            (f.options || []).map(([v, l]) => h('option', { value: v }, l)));
        } else if (f.type === 'list') {
          input = h('textarea', { id, rows: 4, 'data-key': f.key, onchange: (e) => update({ [f.key]: e.target.value.split(/[\n,]/).map((x) => x.trim()).filter(Boolean) }) });
        } else {
          input = h('input', { id, type: f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text', 'data-key': f.key,
            onchange: (e) => {
              if (f.type === 'password' && !e.target.value) return;
              update({ [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value });
              if (f.type === 'password') e.target.value = '';
            } });
        }
        card.append(h('div', { class: 'field' }, h('label', { for: id }, f.label), input, f.desc ? h('div', { class: 'desc' }, f.desc) : null));
      }
      if (group.tests) card.append(h('div', { class: 'row' }, h('span', { class: 'hint' }, 'Проверить:'),
        [['sub', 'Подписка'], ['resub', 'Переподписка'], ['subgift', 'Подарок'], ['submysterygift', 'Пачка подарков'], ['raid', 'Рейд']]
          .map(([kind, label]) => h('button', { class: 'small', onclick: () => send({ type: 'testAlert', kind }) }, label))));
      if (group.title === 'Подключение к Twitch') card.append(h('div', { class: 'row' }, h('button', { onclick: () => send({ type: 'reconnect' }) }, 'Переподключиться')));
      form.append(card);
    }
    renderVoiceSelects();
    syncControls();
  }

  function renderVoiceSelects() {
    const enabled = (S.voices || []).filter((v) => v.enabled);
    const fill = (sel, withDefault) => {
      const cur = sel.value;
      sel.innerHTML = '';
      if (withDefault) sel.append(h('option', { value: '' }, 'голос по умолчанию'));
      for (const v of enabled) sel.append(h('option', { value: v.id }, v.id));
      sel.value = sel.dataset.key ? (S[sel.dataset.key] || '') : cur;
    };
    fill($('#testVoice'), true);
    const te = $('#testEffect'); const cur = te.value; te.innerHTML = '';
    te.append(h('option', { value: '' }, 'эффект голоса'));
    for (const [k, e] of Object.entries(EFFECTS)) if (k !== 'none') te.append(h('option', { value: k }, e.title));
    te.value = cur;
    $$('.voiceSelect').forEach((s) => fill(s, s.dataset.withDefault === '1'));
  }

  // ---------------- Очередь/история ----------------
  function renderAll() { syncControls(); renderState(); renderUserVoices(); renderHelp(); }

  const srcTag = (src) => ({ reward: h('span', { class: 'tag reward' }, 'баллы'), bits: h('span', { class: 'tag bits' }, 'битсы'), test: h('span', { class: 'tag' }, 'тест'), sub: h('span', { class: 'tag reward' }, 'подписка'), raid: h('span', { class: 'tag bits' }, 'рейд'), replay: h('span', { class: 'tag' }, 'повтор') }[src] || null);
  const time = (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  function renderState() {
    const c = state.chat || {};
    const cb = $('#chatBadge');
    cb.className = 'badge ' + ({ connected: 'ok', connecting: 'mid', reconnecting: 'mid' }[c.status] || 'bad');
    cb.textContent = c.status === 'connected' ? `Twitch: #${c.channel}${c.canSend ? ' (бот)' : ''}` : c.status === 'disconnected' ? (S.channel ? 'Twitch: отключено' : 'Twitch: укажите канал') : 'Twitch: подключение…';
    const pb = $('#playerBadge');
    pb.className = 'badge ' + (state.players === 1 ? 'ok' : state.players > 1 ? 'mid' : 'bad');
    pb.textContent = state.players ? `Плеер: ${state.players === 1 ? 'подключён' : state.players + ' шт. — звук продублируется!'}` : 'Плеер не открыт — добавьте его в OBS';

    const cur = $('#current');
    cur.innerHTML = '';
    if (state.current) {
      cur.classList.remove('empty');
      cur.append(h('span', { class: 'who' }, state.current.displayName), srcTag(state.current.source), h('span', { class: 'tag' }, state.current.voiceId), h('div', {}, state.current.text));
    } else {
      cur.classList.add('empty');
      cur.textContent = S.paused ? 'Пауза' : state.players ? 'Тишина' : 'Плеер не подключён — очередь ждёт';
    }

    $('#queueCount').textContent = state.queue?.length ? `(${state.queue.length})` : '';
    const q = $('#queue'); q.innerHTML = '';
    if (!state.queue?.length) q.append(h('li', { class: 'empty' }, 'Пусто'));
    for (const it of state.queue || []) {
      const wait = it.readyAt > Date.now() ? ` · через ${Math.ceil((it.readyAt - Date.now()) / 1000)} с` : '';
      q.append(h('li', {},
        h('div', { class: 'body' }, h('span', { class: 'who' }, it.displayName), srcTag(it.source), h('span', { class: 'tag' }, it.voiceId), h('div', {}, it.text), h('div', { class: 'meta' }, time(it.createdAt) + wait)),
        h('div', { class: 'actions' },
          h('button', { class: 'small', title: 'Поднять в начало', onclick: () => send({ type: 'front', id: it.id }) }, '⬆'),
          h('button', { class: 'small', title: 'Удалить', onclick: () => send({ type: 'remove', id: it.id }) }, '✕'),
          it.login !== 'test' && !it.alert ? h('button', { class: 'small danger', title: 'Заблокировать зрителя', onclick: () => confirm(`Заблокировать ${it.login}?`) && send({ type: 'ban', login: it.login }) }, '⛔') : null)));
    }

    const hl = $('#history'); hl.innerHTML = '';
    if (!state.history?.length) hl.append(h('li', { class: 'empty' }, 'Пока ничего'));
    for (const it of state.history || []) {
      hl.append(h('li', {},
        h('div', { class: 'body' }, h('span', { class: 'who' }, it.displayName), srcTag(it.source), it.skipped ? h('span', { class: 'tag' }, 'пропущено') : null, h('div', {}, it.text), h('div', { class: 'meta' }, time(it.finishedAt))),
        h('div', { class: 'actions' },
          h('button', { class: 'small', title: 'Повторить', onclick: () => send({ type: 'replay', id: it.id }) }, '↻'),
          it.login !== 'test' && !it.alert ? h('button', { class: 'small danger', title: 'Заблокировать зрителя', onclick: () => confirm(`Заблокировать ${it.login}?`) && send({ type: 'ban', login: it.login }) }, '⛔') : null)));
    }
  }
  setInterval(() => { if (state.queue?.some((i) => i.readyAt > Date.now() - 1500)) renderState(); }, 1000);

  // ---------------- Журнал ----------------
  const logFilter = () => new Set($$('.logFilter').filter((c) => c.checked).map((c) => c.value));
  $$('.logFilter').forEach((c) => c.addEventListener('change', renderLog));
  function logItem(e) { return h('li', { class: e.type }, h('span', { class: 't' }, time(e.time)), e.text); }
  function renderLog() {
    const ul = $('#log'); ul.innerHTML = ''; const f = logFilter();
    for (const e of logs.slice().reverse()) if (f.has(e.type)) ul.append(logItem(e));
  }
  function appendLog(e) { if (logFilter().has(e.type)) $('#log').prepend(logItem(e)); const ul = $('#log'); while (ul.children.length > 200) ul.lastChild.remove(); }

  // ---------------- Голоса ----------------
  function renderVoices() {
    const body = $('#voicesBody'); body.innerHTML = '';
    const list = voicesDraft || S.voices || [];
    list.forEach((v, i) => {
      const set = (k) => (e) => { ensureDraft(); voicesDraft[i][k] = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? Number(e.target.value) : e.target.value; };
      body.append(h('tr', {},
        h('td', {}, h('input', { type: 'checkbox', checked: v.enabled, onchange: set('enabled') })),
        h('td', {}, h('input', { type: 'text', value: v.id, oninput: set('id') })),
        h('td', {}, h('input', { type: 'text', value: (v.aliases || []).join(', '), oninput: (e) => { ensureDraft(); voicesDraft[i].aliases = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); } })),
        h('td', {}, (() => { const s = h('select', { onchange: (e) => { set('engine')(e); renderVoices(); } }, ['edge', 'google', 'browser'].map((x) => h('option', { value: x }, x))); s.value = v.engine; return s; })()),
        h('td', {}, h('input', { type: 'text', value: v.voice,
          list: { edge: 'edgeVoices', google: 'googleLangs', browser: 'browserVoices' }[v.engine],
          placeholder: { edge: 'ru-RU-DmitryNeural', google: 'ru', browser: 'пусто = любой русский' }[v.engine], oninput: set('voice') })),
        h('td', {}, h('input', { type: 'text', value: v.voiceEn || '',
          list: { edge: 'edgeVoices', google: 'googleLangs', browser: 'browserVoices' }[v.engine],
          placeholder: v.engine === 'edge' && /Multilingual/i.test(v.voice) ? 'сам читает оба языка' : 'авто',
          title: 'Каким голосом читать английские слова. Пусто — подобрать автоматически', oninput: set('voiceEn') })),
        h('td', {}, h('input', { type: 'number', value: v.rate, step: 5, oninput: set('rate'), title: v.engine === 'google' ? 'Google: только «обычно» или «медленно» (≤ −30)' : '' })),
        h('td', {}, h('input', { type: 'number', value: v.pitch, step: 5, oninput: set('pitch'), disabled: v.engine === 'google', title: v.engine === 'google' ? 'Google не меняет высоту' : '' })),
        h('td', {}, (() => { const s = h('select', { onchange: set('effect') }, Object.entries(EFFECTS).map(([k, e]) => h('option', { value: k }, e.title))); s.value = v.effect || 'none'; return s; })()),
        h('td', {},
          h('button', { class: 'small', title: 'Прослушать (сначала сохраните изменения)', onclick: () => preview(v.id, `Привет! Я голос ${v.id}. And I can speak English too!`) }, '🎧'),
          ' ',
          h('button', { class: 'small danger', title: 'Удалить', onclick: () => { ensureDraft(); voicesDraft.splice(i, 1); renderVoices(); } }, '✕'))));
    });
    $('#voicesStatus').textContent = voicesDraft ? 'Есть несохранённые изменения' : '';
  }
  function ensureDraft() { if (!voicesDraft) voicesDraft = JSON.parse(JSON.stringify(S.voices)); $('#voicesStatus').textContent = 'Есть несохранённые изменения'; }
  $('#addVoiceBtn').onclick = () => { ensureDraft(); voicesDraft.push({ id: 'новый', aliases: [], engine: 'edge', voice: 'ru-RU-DmitryNeural', voiceEn: '', rate: 0, pitch: 0, effect: 'none', enabled: true }); renderVoices(); };
  $('#addDefaultsBtn').onclick = () => {
    if (voicesDraft) return toast('Сначала сохраните или отмените изменения в таблице');
    send({ type: 'addDefaultVoices' });
  };
  function setBrowserVoices(list) {
    browserVoices = list || [];
    const dl = $('#browserVoices'); dl.innerHTML = '';
    for (const v of browserVoices) dl.append(h('option', { value: v.name }, v.lang));
  }
  $('#saveVoicesBtn').onclick = () => {
    if (!voicesDraft) return toast('Нет изменений');
    const ids = voicesDraft.map((v) => String(v.id).trim().toLowerCase());
    if (ids.some((x) => !x)) return toast('У каждого голоса должно быть имя');
    if (ids.some((x) => /[+\s\[\]]/.test(x))) return toast('В имени голоса не должно быть пробелов, «+» и скобок');
    if (new Set(ids).size !== ids.length) return toast('Имена голосов должны быть уникальными');
    update({ voices: voicesDraft }); voicesDraft = null; toast('Голоса сохранены');
  };
  $('#loadEdgeBtn').onclick = async () => {
    $('#voicesStatus').textContent = 'Загрузка…';
    try {
      const list = await fetch('/api/edge-voices').then((r) => r.json());
      if (list.error) throw new Error(list.error);
      const dl = $('#edgeVoices'); dl.innerHTML = '';
      for (const v of list) dl.append(h('option', { value: v.name }, `${v.locale} · ${v.gender}`));
      $('#voicesStatus').textContent = `Загружено ${list.length} голосов — начните вводить в поле «Голос» (например, ru-RU)`;
    } catch (e) { $('#voicesStatus').textContent = 'Не удалось загрузить: ' + e.message; }
  };

  function renderUserVoices() {
    const ul = $('#userVoices'); ul.innerHTML = '';
    const entries = Object.entries(S.userVoices || {});
    if (!entries.length) ul.append(h('li', { class: 'empty' }, 'Никто ещё не выбирал голос'));
    for (const [login, vid] of entries.sort()) {
      const sel = h('select', { onchange: (e) => send({ type: 'setUserVoice', login, voiceId: e.target.value }) },
        (S.voices || []).map((v) => h('option', { value: v.id }, v.id)));
      sel.value = vid;
      ul.append(h('li', {}, h('div', { class: 'body' }, h('span', { class: 'who' }, login)), sel,
        h('button', { class: 'small', onclick: () => send({ type: 'setUserVoice', login, voiceId: null }) }, 'Сбросить')));
    }
  }

  // ---------------- Справка ----------------
  function renderHelp() {
    $('#playerUrl').textContent = `${location.origin}/player`;
    const row = (a, b) => h('tr', {}, h('td', {}, a), h('td', {}, b));
    const vc = $('#viewerCmds'); vc.innerHTML = '';
    const add = (el, ...rows) => el.append(...rows.filter(Boolean));
    add(vc,
      row(`${S.prefix} текст`, 'Озвучить сообщение'),
      row(`${S.prefix} [имя] текст`, 'Озвучить другим голосом (только это сообщение)'),
      S.allowEffects ? row(`${S.prefix} [имя+эхо] текст`, 'Голос с эффектом на одно сообщение') : null,
      row(`${S.voicesCommand}`, 'Список голосов'),
      row(`${S.voiceCommand} имя`, 'Выбрать свой голос'),
      S.allowEffects ? row(`${S.voiceCommand} имя+эффект`, 'Голос с эффектом. Эффекты: ' + Object.entries(EFFECTS).filter(([k]) => k !== 'none').map(([, e]) => e.names[0]).join(', ')) : null,
      row(`${S.voiceCommand} случайный`, 'Случайный голос'),
      row(`${S.voiceCommand} сброс`, 'Вернуть голос по умолчанию'),
      row(`${S.voiceCommand}`, 'Узнать свой голос'));
    const mc = $('#modCmds'); mc.innerHTML = ''; const m = S.modCommand;
    mc.append(
      row(`${m} on | off`, 'Включить/выключить приём сообщений'),
      row(`${m} pause | resume`, 'Пауза/продолжить воспроизведение'),
      row(`${m} skip`, 'Пропустить текущее сообщение'),
      row(`${m} clear`, 'Очистить очередь'),
      row(`${m} vol 50 | vol +10`, 'Громкость (0–100) или изменить на N'),
      row(`${m} speed 20`, 'Скорость речи, % (−50…100)'),
      row(`${m} cooldown 30`, 'Кулдаун зрителя, сек'),
      row(`${m} access vip`, 'Доступ: everyone, subscribers, vip, moderators'),
      row(`${m} ban ник | unban ник`, 'Запретить/разрешить зрителю озвучку'),
      row(`${m} voice ник голос`, 'Назначить голос зрителю'),
      row(`${m}`, 'Статус и список команд'));
  }

  connect();
})();
