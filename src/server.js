'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Settings } = require('./settings');
const { App, fillTemplate: fillTemplateSafe } = require('./app');
const { listEdgeVoices, synthesize, plan } = require('./tts');
const { EFFECTS } = require('./effects');
const piper = require('./piper');
const media = require('./media');
const twitch = require('./twitchapi');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, '..', 'public');

const settings = new Settings();
const app = new App(settings);

const MIME = { '.webm': 'video/webm', '.mp4': 'video/mp4', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const previewCache = new Map();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  // mp3 для плеера
  const audioMatch = p.match(/^\/audio\/([\w-]+)\.mp3$/);
  if (audioMatch) {
    const buf = app.audio.get(audioMatch[1]) || previewCache.get(audioMatch[1]);
    if (!buf) { res.writeHead(404); return res.end(); }
    const type = buf.toString('ascii', 0, 4) === 'RIFF' ? 'audio/wav' : 'audio/mpeg';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
    return res.end(buf);
  }

  // ---- Медиатека ----
  const mediaMatch = p.match(/^\/media\/([^/]+)$/);
  if (mediaMatch) return media.serve(req, res, decodeURIComponent(mediaMatch[1]));
  if (p === '/api/media') return sendJson(res, 200, media.list());
  if (p === '/api/media/upload' && req.method === 'POST') {
    if (!isLocalOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'запрещено' });
    try {
      const r = await media.saveStream(url.searchParams.get('name'), req);
      toPanels({ type: 'media', list: media.list() });
      return sendJson(res, 200, r);
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  // ---- Вход через Twitch ----
  if (p === '/auth/twitch') return serveStatic(res, 'auth.html');
  if (p === '/api/twitch/login') {
    const clientId = settings.get('twitchClientId');
    if (!clientId) return sendJson(res, 400, { error: 'сначала укажите Client ID' });
    return sendJson(res, 200, { url: twitch.loginUrl(clientId, redirectUri()), redirectUri: redirectUri() });
  }
  if (p === '/api/twitch/token' && req.method === 'POST') {
    if (!isLocalOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'запрещено' });
    let body = {};
    try { body = JSON.parse(await readBody(req, 10000)); } catch (_) {}
    if (!twitch.checkState(body.state)) return sendJson(res, 400, { error: 'ссылка для входа устарела — нажмите «Войти через Twitch» ещё раз' });
    try {
      const v = await twitch.validate(String(body.token || ''));
      if (!v) return sendJson(res, 400, { error: 'Twitch не подтвердил вход' });
      if (v.clientId !== settings.get('twitchClientId')) return sendJson(res, 400, { error: 'токен выдан другому приложению' });
      settings.update({ twitchAuth: { token: String(body.token), login: v.login, userId: v.userId, scopes: v.scopes, expiresAt: v.expiresAt } });
      app.log('system', `Вход через Twitch: ${v.login}`);
      return sendJson(res, 200, { login: v.login });
    } catch (e) { return sendJson(res, 502, { error: e.message }); }
  }
  if (p.startsWith('/api/twitch/')) {
    const auth = settings.get('twitchAuth');
    const clientId = settings.get('twitchClientId');
    if (!auth?.token || !clientId) return sendJson(res, 401, { error: 'войдите через Twitch (вкладка «Уведомления»)' });
    try {
      const bid = await broadcasterId();
      if (p === '/api/twitch/rewards') return sendJson(res, 200, await twitch.listRewards(auth, clientId, bid));
      if (p === '/api/twitch/channel') return sendJson(res, 200, await twitch.getChannel(auth, clientId, bid));
      if (p === '/api/twitch/categories') return sendJson(res, 200, await twitch.searchCategories(auth, clientId, url.searchParams.get('q') || ''));
    } catch (e) {
      const msg = e.status === 403 ? 'Twitch отказал: награды есть только у аффилиатов и партнёров, и нужен вход аккаунтом самого канала' : e.message;
      return sendJson(res, e.status === 401 ? 401 : 502, { error: msg });
    }
    return sendJson(res, 404, { error: 'нет такого адреса' });
  }

  // ---- Piper ----
  if (p === '/api/piper/status') return sendJson(res, 200, piper.status());
  if (p === '/api/piper/catalog') {
    try { return sendJson(res, 200, await piper.catalog()); } catch (e) { return sendJson(res, 502, { error: e.message }); }
  }
  if (p === '/api/piper/upload' && req.method === 'POST') {
    // загрузка своего файла голоса — только со страниц этой программы
    if (!isLocalOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'запрещено' });
    const fileName = url.searchParams.get('name') || '';
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 400 * 1048576) return sendJson(res, 413, { error: 'файл больше 400 МБ' });
      chunks.push(c);
    }
    try {
      const r = piper.saveUpload(fileName, Buffer.concat(chunks));
      broadcastPiper();
      return sendJson(res, 200, r);
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (p === '/api/edge-voices') {
    try { return sendJson(res, 200, await listEdgeVoices()); } catch (e) { return sendJson(res, 502, { error: e.message }); }
  }

  // предпрослушка голоса в панели (не попадает в очередь и на стрим)
  if (p === '/api/preview') {
    const v = settings.findVoice(url.searchParams.get('voice')) || settings.defaultVoice();
    const text = (url.searchParams.get('text') || 'Привет! Так звучит этот голос. And this is how it sounds in English.').slice(0, 300);
    if (!v) return sendJson(res, 400, { error: 'нет голоса' });
    const detect = settings.get('detectLanguage');
    if (v.engine === 'browser') return sendJson(res, 200, { browser: { rate: settings.get('rate') + v.rate, pitch: settings.get('pitch') + v.pitch, segments: plan(text, v, detect) }, effect: v.effect });
    try {
      const buf = await synthesize(text, v, { rate: settings.get('rate') + v.rate, pitch: settings.get('pitch') + v.pitch, detect });
      const id = 'preview-' + Date.now();
      previewCache.set(id, buf);
      setTimeout(() => previewCache.delete(id), 120000);
      return sendJson(res, 200, { audioUrl: `/audio/${id}.mp3`, effect: v.effect });
    } catch (e) {
      return sendJson(res, 502, { error: e.message });
    }
  }

  return serveStatic(res, p === '/' ? 'panel.html' : p === '/player' || p === '/overlay' ? 'player.html' : p.slice(1));
});

function serveStatic(res, file) {
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Не найдено'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

async function readBody(req, limit) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('слишком большой запрос'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

const redirectUri = () => `http://localhost:${PORT}/auth/twitch`;

let bidCache = null;
/** ID канала, который озвучиваем */
async function broadcasterId() {
  const auth = settings.get('twitchAuth');
  const channel = settings.get('channel').toLowerCase();
  if (!channel) throw new Error('не указан канал');
  if (auth.login === channel) return auth.userId;
  if (bidCache?.channel === channel) return bidCache.id;
  const id = await twitch.userId(auth, settings.get('twitchClientId'), channel);
  bidCache = { channel, id };
  return id;
}

// ---- EventSub: фолловы и награды ----
const eventsub = new twitch.EventSub();
eventsub.on('follow', (f) => app.onFollow(f));
eventsub.on('redemption', (r) => app.onRedemption(r));
eventsub.on('log', (t) => app.log('system', t));
eventsub.on('expired', () => {
  app.log('error', 'Вход через Twitch устарел — войдите заново на вкладке «Уведомления»');
  settings.update({ twitchAuth: {} });
});
eventsub.on('status', (st) => {
  app.rewardsViaEventSub = st.state === 'connected' && (st.topics || []).includes('rewards');
  if (st.state === 'connected') app.log('system', `Twitch EventSub: подключено (${(st.topics || []).join(', ')})${st.detail ? ' — ' + st.detail : ''}`);
  else if (st.state === 'error') app.log('error', `Twitch EventSub: ${st.detail}`);
  toPanels({ type: 'eventsub', status: st });
});
function startEventSub() {
  eventsub.start({ clientId: settings.get('twitchClientId'), auth: settings.get('twitchAuth'), channel: settings.get('channel') });
}
settings.onChange((keys) => {
  if (keys.some((k) => ['twitchClientId', 'twitchAuth', 'channel'].includes(k))) { bidCache = null; startEventSub(); }
});

// ---------------- WebSocket: панель и плееры ----------------
const wss = new WebSocketServer({ server, path: '/ws' });
const panels = new Set();
let browserVoices = [];
const players = new Set();

const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const toPanels = (msg) => panels.forEach((ws) => send(ws, msg));
const toPlayers = (msg) => players.forEach((ws) => send(ws, msg));

function playerSettings() {
  const s = settings.data;
  return { volume: s.volume, chime: s.chime, alertChime: s.alertChime, showSubtitles: s.showSubtitles, maxDuration: s.maxDuration };
}

app.on('state', () => toPanels({ type: 'state', state: app.state() }));
app.on('log', (entry) => toPanels({ type: 'log', entry }));
app.on('settings', () => {
  toPanels({ type: 'settings', settings: settings.public() });
  toPlayers({ type: 'settings', settings: playerSettings() });
});
app.on('player', (msg) => toPlayers(msg));

function isLocalOrigin(origin) {
  return !origin || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin) || process.env.ALLOW_REMOTE === '1';
}

// ---- фоновые задачи Piper (установка, скачивание голосов) с прогрессом в панели ----
let piperTask = null;
function broadcastPiper() { toPanels({ type: 'piper', status: piper.status(), task: piperTask }); }
async function runPiperTask(label, fn) {
  if (piperTask && !piperTask.done) return;
  piperTask = { label, progress: 0, done: false, error: null };
  broadcastPiper();
  let last = 0;
  try {
    await fn((frac) => {
      piperTask.progress = frac;
      if (Date.now() - last > 400) { last = Date.now(); broadcastPiper(); }
    });
    piperTask = { label, progress: 1, done: true, error: null };
    app.log('system', `Piper: ${label} — готово`);
  } catch (e) {
    piperTask = { label, progress: 0, done: true, error: e.message };
    app.log('error', `Piper: ${label} — ошибка: ${e.message}`);
  }
  broadcastPiper();
}

wss.on('connection', (ws, req) => {
  // принимаем подключения только со своего компьютера/страниц этого сервера
  const origin = req.headers.origin;
  if (!isLocalOrigin(origin)) {
    ws.close(1008, 'forbidden origin');
    return;
  }
  const role = new URL(req.url, 'http://localhost').searchParams.get('role');
  if (role === 'player') {
    players.add(ws);
    send(ws, { type: 'settings', settings: playerSettings() });
    app.setPlayers(players.size);
    // если сейчас что-то играет (например, плеер перезагрузили) — ничего не делаем, setPlayers вернёт его в очередь
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'ended') app.finish(m.id);
      if (m.type === 'error') app.log('error', `Плеер: ${m.message}`);
      // плеер сообщает, какие голоса есть в его браузере (для движка browser)
      if (m.type === 'browserVoices' && Array.isArray(m.voices)) {
        browserVoices = m.voices.slice(0, 500).map((v) => ({ name: String(v.name).slice(0, 200), lang: String(v.lang).slice(0, 20) }));
        toPanels({ type: 'browserVoices', voices: browserVoices });
      }
    });
    ws.on('close', () => { players.delete(ws); app.setPlayers(players.size); });
    return;
  }

  panels.add(ws);
  send(ws, { type: 'init', settings: settings.public(), state: app.state(), logs: app.logs, effects: EFFECTS, browserVoices,
    media: media.list(), eventsub: eventsub.status, redirectUri: redirectUri() });
  ws.on('close', () => panels.delete(ws));
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    switch (m.type) {
      case 'update': settings.update(m.patch); break;
      case 'reset': settings.reset(); break;
      case 'piperInstall': runPiperTask('установка Piper', (pr) => piper.installBinary(pr)); break;
      case 'piperDownload': {
        const key = piper.safeName(m.key);
        if (key) runPiperTask(`скачивание голоса ${key}`, (pr) => piper.downloadVoice(key, pr));
        break;
      }
      case 'piperDelete': piper.deleteVoice(m.name); broadcastPiper(); break;
      case 'piperStatus': send(ws, { type: 'piper', status: piper.status(), task: piperTask }); break;
      case 'addDefaultVoices': {
        const n = settings.addMissingDefaultVoices();
        send(ws, { type: 'toast', text: n ? `Добавлено голосов: ${n}` : 'Все стандартные голоса уже есть' });
        break;
      }
      case 'skip': app.skip(); break;
      case 'clear': app.clearQueue(); break;
      case 'remove': app.removeItem(m.id); break;
      case 'front': app.moveToFront(m.id); break;
      case 'replay': app.replay(m.id); break;
      case 'ban': app.banUser(String(m.login || '').toLowerCase()); break;
      case 'reconnect': app.connectChat(); break;
      case 'setUserVoice': {
        const voiceId = m.voiceId ? settings.findVoice(m.voiceId, { allowEffect: true })?.id : null;
        if (m.voiceId && !voiceId) { send(ws, { type: 'toast', text: 'Нет такого голоса' }); break; }
        const lock = typeof m.lock === 'boolean' ? m.lock : undefined;
        if (!settings.setUserVoice(m.login, voiceId, { lock })) send(ws, { type: 'toast', text: 'Неверный ник: только латиница, цифры и «_»' });
        app.emit('settings');
        break;
      }
      case 'test': {
        const r = app.enqueue({
          text: String(m.text || ''), login: 'test', displayName: m.displayName || 'Тест',
          voiceId: m.voiceId || null, source: 'test', bypassLimit: true,
        });
        if (!r.ok) send(ws, { type: 'toast', text: `Не добавлено: ${r.reason}` });
        break;
      }
      case 'mediaDelete': media.remove(m.name); toPanels({ type: 'media', list: media.list() }); break;
      case 'twitchLogout': settings.update({ twitchAuth: {} }); app.log('system', 'Выход из Twitch'); break;
      case 'eventsubRestart': startEventSub(); break;
      case 'streamUpdate': {
        const auth = settings.get('twitchAuth');
        if (!auth?.token) { send(ws, { type: 'toast', text: 'Сначала войдите через Twitch' }); break; }
        if (!(auth.scopes || []).includes('channel:manage:broadcast')) { send(ws, { type: 'toast', text: 'Нет права менять трансляцию — войдите через Twitch заново' }); break; }
        broadcasterId()
          .then((bid) => twitch.updateChannel(auth, settings.get('twitchClientId'), bid, { title: m.title, gameId: m.gameId }))
          .then(() => {
            app.log('system', `Трансляция обновлена${typeof m.title === 'string' ? `: «${m.title.trim()}»` : ''}${m.gameName ? `, категория «${m.gameName}»` : ''}`);
            send(ws, { type: 'streamUpdated' });
          })
          .catch((e) => send(ws, { type: 'toast', text: 'Не удалось обновить: ' + (e.status === 401 ? 'вход устарел' : e.status === 403 ? 'нет прав на этот канал' : e.message) }));
        break;
      }
      case 'testReward': {
        const r = settings.get('rewards').find((x) => x.id === m.id);
        if (r) app.enqueueAlert({ kind: 'reward', conf: r, title: r.title,
          text: fillTemplateSafe(r.text, { user: 'Тест', reward: r.title || 'Награда', input: r.readInput ? 'Привет, это проверка награды!' : '', cost: 100 }), displayName: 'Тест', login: 'test' });
        break;
      }
      case 'testAlert': {
        // имитация события Twitch — проходит тот же путь, что и настоящее
        const samples = {
          sub: { kind: 'sub', login: 'test', displayName: 'Тест', tier: '1' },
          resub: { kind: 'resub', login: 'test', displayName: 'Тест', months: 12, tier: '1', text: 'Год с вами, спасибо за стримы!' },
          subgift: { kind: 'subgift', login: 'test', displayName: 'Тест', recipient: 'Счастливчик' },
          submysterygift: { kind: 'submysterygift', login: 'test', displayName: 'Тест', giftCount: 5 },
          raid: { kind: 'raid', login: 'test', displayName: 'Тест', raider: 'Тест', viewers: Number(m.viewers) || 42 },
        };
        if (m.kind === 'follow') { app.followed?.delete('test'); app.onFollow({ login: 'test', displayName: 'Тест' }); }
        else if (samples[m.kind]) app.onUserNotice({ emotes: '', text: '', ...samples[m.kind] });
        break;
      }
      default: break;
    }
  });
});

/** Запустить сервер. Используется и из консоли (npm start), и из приложения для Windows. */
function start() {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => {
      server.off('error', reject);
      app.connectChat();
      startEventSub();
      resolve({ port: PORT, panelUrl: `http://localhost:${PORT}/`, playerUrl: `http://localhost:${PORT}/player` });
    });
  });
}

function stop() {
  app.chat.disconnect();
  eventsub.stop();
  clearInterval(app.tickTimer);
  for (const ws of wss.clients) ws.terminate();
  return new Promise((r) => server.close(() => r()));
}

process.on('unhandledRejection', (e) => console.error('[unhandled]', e));

if (require.main === module) {
  start().then(({ panelUrl, playerUrl }) => {
    console.log('');
    console.log('  Twitch TTS запущен');
    console.log(`  Панель управления:   ${panelUrl}`);
    console.log(`  Источник для OBS:    ${playerUrl}`);
    console.log('');
  }).catch((e) => {
    console.error(e.code === 'EADDRINUSE' ? `Порт ${PORT} занят — возможно, программа уже запущена.` : e.message);
    process.exit(1);
  });
}

module.exports = { start, stop, app, settings, PORT };
