'use strict';
// Доступ с телефона: пароль, вход, cookie, запрет без входа, переключатель.
// «Телефон» — это запрос на сетевой адрес компьютера (не 127.0.0.1).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

process.env.TTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-remote-'));
process.env.PORT = String(35000 + Math.floor(Math.random() * 1000));
process.env.TWITCH_IRC_URL = 'ws://127.0.0.1:9/';
const remote = require('../src/remote');
const lanIp = remote.addresses(Number(process.env.PORT))[0]?.ip;

const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 30)); }
  throw new Error('не дождались');
};

let srv; let local; let lan; let localPanel; const msgs = [];
test.before(async () => {
  srv = require('../src/server');
  srv.app.prepare = async () => false;
  await srv.start();
  local = `http://localhost:${srv.PORT}`;
  lan = `http://${lanIp}:${srv.PORT}`;
  localPanel = new WebSocket(`ws://localhost:${srv.PORT}/ws?role=panel`, { origin: local });
  localPanel.on('message', (d) => msgs.push(JSON.parse(d)));
  await new Promise((r) => localPanel.on('open', r));
});
test.after(() => { localPanel.close(); srv.stop(); });

const lanUp = () => fetch(lan + '/login', { redirect: 'manual' }).then(() => true, () => false);

test('пароль: хранится только хэш, проверка и ограничения', () => {
  const rec = remote.hashPassword('секрет123');
  assert.ok(remote.checkPassword('секрет123', rec));
  assert.ok(!remote.checkPassword('секрет124', rec));
  assert.ok(!JSON.stringify(rec).includes('секрет'));
  assert.match(remote.passwordProblem('123'), /минимум 6/);
  assert.strictEqual(remote.passwordProblem('123456'), null);
});

test('доступ без пароля (по желанию): панель открыта в сети, выключение закрывает', { skip: !lanIp && 'нет сетевого адреса' }, async () => {
  assert.strictEqual(await lanUp(), false); // по умолчанию выключено
  localPanel.send(JSON.stringify({ type: 'update', patch: { remoteAccess: true } }));
  await waitFor(lanUp);
  const r = await fetch(lan + '/', { redirect: 'manual' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await fetch(lan + '/login', { redirect: 'manual' })).status, 302);
  const phone = new WebSocket(`ws://${lanIp}:${srv.PORT}/ws?role=panel`, { origin: lan });
  await new Promise((res, rej) => { phone.on('open', res); phone.on('error', rej); });
  // чужой сайт всё равно не подключится
  await assert.rejects(new Promise((res, rej) => { const w = new WebSocket(`ws://${lanIp}:${srv.PORT}/ws?role=panel`, { origin: 'http://evil.example' }); w.on('open', res); w.on('error', rej); }));
  phone.close();
  localPanel.send(JSON.stringify({ type: 'update', patch: { remoteAccess: false } }));
  await waitFor(async () => !(await lanUp()));
});

test('вход с телефона по паролю', { skip: !lanIp && 'нет сетевого адреса' }, async () => {
  localPanel.send(JSON.stringify({ type: 'setRemotePassword', password: 'stream-2024' }));
  await waitFor(() => srv.settings.public().remotePasswordSet);
  assert.strictEqual(srv.settings.public().remotePassword, undefined);
  localPanel.send(JSON.stringify({ type: 'update', patch: { remoteAccess: true } }));
  await waitFor(lanUp);
  const st = await waitFor(() => msgs.find((m) => m.type === 'remote' && m.enabled && m.listening.includes(lanIp)));
  assert.ok(st.addresses.some((a) => a.url === `${lan}/`));

  // без входа — на страницу входа, API закрыт
  const r1 = await fetch(lan + '/', { redirect: 'manual' });
  assert.strictEqual(r1.status, 302);
  assert.strictEqual(r1.headers.get('location'), '/login');
  assert.strictEqual((await fetch(lan + '/api/media')).status, 401);
  assert.strictEqual((await fetch(lan + '/panel.js', { redirect: 'manual' })).status, 302);
  assert.match(await fetch(lan + '/login').then((r) => r.text()), /Введите пароль/);
  await assert.rejects(new Promise((res, rej) => { const w = new WebSocket(`ws://${lanIp}:${srv.PORT}/ws?role=panel`, { origin: lan }); w.on('open', res); w.on('error', rej); }));

  const login = (password, origin = lan) => fetch(lan + '/api/remote/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (iPhone)' }, body: JSON.stringify({ password }) });
  assert.strictEqual((await login('wrong-pass')).status, 401);
  assert.strictEqual((await login('stream-2024', 'https://evil.example')).status, 403);
  const ok = await login('stream-2024');
  assert.strictEqual(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const c = cookie.split(';')[0];
  assert.strictEqual(srv.settings.public().remoteDevices, 1);

  // с cookie — панель и WebSocket открываются
  const panel = await fetch(lan + '/', { headers: { Cookie: c } });
  assert.strictEqual(panel.status, 200);
  assert.match(await panel.text(), /Kr4v3r TTS/);
  const phone = new WebSocket(`ws://${lanIp}:${srv.PORT}/ws?role=panel`, { origin: lan, headers: { Cookie: c } });
  const phoneMsgs = [];
  phone.on('message', (d) => phoneMsgs.push(JSON.parse(d)));
  await new Promise((r, j) => { phone.on('open', r); phone.on('error', j); });
  const init = await waitFor(() => phoneMsgs.find((m) => m.type === 'init'));
  assert.strictEqual(init.isLocal, false);
  assert.ok(!JSON.stringify(init).includes(srv.settings.get('remotePassword').hash));

  // с телефона можно управлять, но не менять пароль
  phone.send(JSON.stringify({ type: 'update', patch: { volume: 33 } }));
  await waitFor(() => srv.settings.get('volume') === 33);
  phone.send(JSON.stringify({ type: 'setRemotePassword', password: 'hacked-pass' }));
  await waitFor(() => phoneMsgs.find((m) => m.type === 'toast' && /только на компьютере/.test(m.text)));
  assert.ok(remote.checkPassword('stream-2024', srv.settings.get('remotePassword')));

  // смена пароля на компьютере выкидывает телефон
  const closed = new Promise((r) => phone.on('close', r));
  localPanel.send(JSON.stringify({ type: 'setRemotePassword', password: 'new-pass-777' }));
  await closed;
  assert.strictEqual((await fetch(lan + '/api/media', { headers: { Cookie: c } })).status, 401);

  // пароль можно убрать — панель снова открыта без входа
  localPanel.send(JSON.stringify({ type: 'clearRemotePassword' }));
  await waitFor(() => !srv.settings.public().remotePasswordSet);
  assert.strictEqual((await fetch(lan + '/api/media')).status, 200);
  localPanel.send(JSON.stringify({ type: 'setRemotePassword', password: 'new-pass-777' }));
  await waitFor(() => srv.settings.public().remotePasswordSet);
  assert.strictEqual((await fetch(lan + '/api/media')).status, 401);
});

test('защита от подбора и выключение доступа', { skip: !lanIp && 'нет сетевого адреса' }, async () => {
  const attempt = () => fetch(lan + '/api/remote/login', { method: 'POST', headers: { Origin: lan }, body: JSON.stringify({ password: 'nope-nope' }) });
  let last;
  for (let i = 0; i < 9; i++) last = await attempt();
  assert.strictEqual(last.status, 429);

  localPanel.send(JSON.stringify({ type: 'update', patch: { remoteAccess: false } }));
  await waitFor(async () => !(await lanUp()));
  // QR-код — только для адресов этого компьютера
  assert.strictEqual((await fetch(`${local}/api/remote/qr?url=${encodeURIComponent('http://evil.example/')}`)).status, 400);
  const qr = await fetch(`${local}/api/remote/qr?url=${encodeURIComponent(lan + '/')}`);
  assert.strictEqual(qr.headers.get('content-type'), 'image/svg+xml');
  assert.match(await qr.text(), /<svg/);
});
