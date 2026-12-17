'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Settings } = require('./settings');
const { App } = require('./app');
const { listEdgeVoices, synthesize, plan } = require('./tts');
const { EFFECTS } = require('./effects');
const piper = require('./piper');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, '..', 'public');

const settings = new Settings();
const app = new App(settings);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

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

  let file = p === '/' ? 'panel.html' : p === '/player' || p === '/overlay' ? 'player.html' : p.slice(1);
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Не найдено'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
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
  send(ws, { type: 'init', settings: settings.public(), state: app.state(), logs: app.logs, effects: EFFECTS, browserVoices });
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
      case 'testAlert': {
        // имитация события Twitch — проходит тот же путь, что и настоящее
        const samples = {
          sub: { kind: 'sub', login: 'test', displayName: 'Тест', tier: '1' },
          resub: { kind: 'resub', login: 'test', displayName: 'Тест', months: 12, tier: '1', text: 'Год с вами, спасибо за стримы!' },
          subgift: { kind: 'subgift', login: 'test', displayName: 'Тест', recipient: 'Счастливчик' },
          submysterygift: { kind: 'submysterygift', login: 'test', displayName: 'Тест', giftCount: 5 },
          raid: { kind: 'raid', login: 'test', displayName: 'Тест', raider: 'Тест', viewers: 42 },
        };
        if (samples[m.kind]) app.onUserNotice({ emotes: '', text: '', ...samples[m.kind] });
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
      resolve({ port: PORT, panelUrl: `http://localhost:${PORT}/`, playerUrl: `http://localhost:${PORT}/player` });
    });
  });
}

function stop() {
  app.chat.disconnect();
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
