'use strict';
// Вход через Twitch, EventSub (фолловы, награды), смена названия/категории и медиатека —
// против поддельных серверов Twitch, без интернета.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-twitch-'));
process.env.TTS_DATA_DIR = dir;
process.env.PORT = String(34000 + Math.floor(Math.random() * 1000));
process.env.TWITCH_IRC_URL = 'ws://127.0.0.1:9/';

// ---- поддельный Twitch ----
const calls = [];
let channelInfo = { title: 'Старое название', game_id: '509658', game_name: 'Just Chatting' };
let eventsubSocket = null;
const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const url = new URL(req.url, 'http://x');
  calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, clientId: req.headers['client-id'], body: body ? JSON.parse(body) : null });
  const json = (code, d) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  if (url.pathname === '/id/oauth2/validate') {
    if (req.headers.authorization !== 'OAuth good-token') return json(401, { message: 'invalid' });
    return json(200, { login: 'streamer', user_id: '111', client_id: 'cid123', scopes: ['moderator:read:followers', 'channel:read:redemptions', 'channel:manage:broadcast'], expires_in: 3600 });
  }
  if (url.pathname === '/helix/users') return json(200, { data: [{ id: '111', login: 'streamer' }] });
  if (url.pathname === '/helix/eventsub/subscriptions') {
    json(202, { data: [{ id: 'sub' }] });
    // после обеих подписок — шлём события
    if (calls.filter((c) => c.path === '/helix/eventsub/subscriptions').length === 2) setTimeout(sendEvents, 50);
    return;
  }
  if (url.pathname === '/helix/channels' && req.method === 'GET') return json(200, { data: [channelInfo] });
  if (url.pathname === '/helix/channels' && req.method === 'PATCH') {
    const b = JSON.parse(body);
    channelInfo = { ...channelInfo, title: b.title ?? channelInfo.title, game_id: b.game_id ?? channelInfo.game_id };
    res.writeHead(204); return res.end();
  }
  if (url.pathname === '/helix/search/categories') return json(200, { data: [{ id: '29595', name: 'Dota 2', box_art_url: 'https://x/{width}x{height}.jpg' }] });
  if (url.pathname === '/helix/channel_points/custom_rewards') return json(200, { data: [{ id: 'rw-pat', title: 'Пат-пат', cost: 500, is_user_input_required: false, is_enabled: true, background_color: '#9147FF' }] });
  json(404, { message: 'not found' });
});
const wss = new WebSocket.Server({ server: fake, path: '/eventsub' });
wss.on('connection', (ws) => {
  eventsubSocket = ws;
  ws.send(JSON.stringify({ metadata: { message_id: 'w', message_type: 'session_welcome' }, payload: { session: { id: 'sess-1', keepalive_timeout_seconds: 10 } } }));
});
function notify(id, type, event) {
  eventsubSocket.send(JSON.stringify({ metadata: { message_id: id, message_type: 'notification' }, payload: { subscription: { type }, event } }));
}
function sendEvents() {
  notify('n1', 'channel.follow', { user_login: 'newfan', user_name: 'NewFan' });
  notify('n1', 'channel.follow', { user_login: 'newfan', user_name: 'NewFan' }); // повтор доставки
  notify('n2', 'channel.channel_points_custom_reward_redemption.add', { id: 'r1', user_login: 'viewer', user_name: 'Viewer', user_input: '', reward: { id: 'rw-pat', title: 'Пат-пат', cost: 500 } });
}

const waitFor = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('не дождались');
};

let srv; let base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const p = fake.address().port;
  process.env.TWITCH_ID_URL = `http://127.0.0.1:${p}/id`;
  process.env.TWITCH_HELIX_URL = `http://127.0.0.1:${p}/helix`;
  process.env.TWITCH_EVENTSUB_URL = `ws://127.0.0.1:${p}/eventsub`;
  srv = require('../src/server');
  srv.app.prepare = async () => false; // без синтеза речи
  srv.settings.update({ channel: 'streamer', twitchClientId: 'cid123' });
  await srv.start();
  base = `http://localhost:${srv.PORT}`;
});
test.after(() => { srv.stop(); wss.close(); fake.close(); });

const origin = { Origin: `http://localhost:${process.env.PORT}` };

test('вход через Twitch: state обязателен, токен проверяется, секреты не уходят в панель', async () => {
  const login = await fetch(base + '/api/twitch/login').then((r) => r.json());
  const u = new URL(login.url);
  assert.strictEqual(u.searchParams.get('client_id'), 'cid123');
  assert.strictEqual(u.searchParams.get('redirect_uri'), `http://localhost:${srv.PORT}/auth/twitch`);
  assert.match(u.searchParams.get('scope'), /channel:manage:broadcast/);
  const state = u.searchParams.get('state');

  const post = (b, headers = origin) => fetch(base + '/api/twitch/token', { method: 'POST', headers, body: JSON.stringify(b) });
  assert.strictEqual((await post({ token: 'good-token', state }, { Origin: 'https://evil.example' })).status, 403);
  assert.strictEqual((await post({ token: 'good-token', state: 'wrong' })).status, 400);
  assert.strictEqual((await post({ token: 'bad', state })).status, 400); // state одноразовый — второй раз не пройдёт
  const state2 = new URL((await fetch(base + '/api/twitch/login').then((r) => r.json())).url).searchParams.get('state');
  const ok = await post({ token: 'good-token', state: state2 }).then((r) => r.json());
  assert.strictEqual(ok.login, 'streamer');

  const pub = srv.settings.public();
  assert.strictEqual(pub.twitch.loggedIn, true);
  assert.strictEqual(pub.twitchAuth, undefined);
  assert.ok(!JSON.stringify(pub).includes('good-token'));
});

test('EventSub: подписки, фоллов (без дублей) и награда с видео', async () => {
  srv.settings.update({
    alerts: { ...srv.settings.get('alerts'), follow: { ...srv.settings.get('alerts').follow, enabled: true, media: 'abc123-follow.webm' } },
    rewards: [{ rewardId: 'rw-pat', title: 'Пат-пат', text: '{user} гладит стримера!', media: 'abc123-pat.webm', duration: 5 }],
  });
  await waitFor(() => srv.app.queue.filter((i) => i.alert).length >= 2);
  const subs = calls.filter((c) => c.path === '/helix/eventsub/subscriptions').map((c) => c.body);
  assert.deepStrictEqual(subs.map((s) => s.type).sort(), ['channel.channel_points_custom_reward_redemption.add', 'channel.follow']);
  assert.ok(subs.every((s) => s.transport.session_id === 'sess-1'));
  assert.strictEqual(subs.find((s) => s.type === 'channel.follow').condition.moderator_user_id, '111');
  assert.ok(calls.every((c) => !c.path.startsWith('/helix') || (c.auth === 'Bearer good-token' && c.clientId === 'cid123')));

  await new Promise((r) => setTimeout(r, 200));
  const alerts = srv.app.queue.filter((i) => i.alert);
  assert.strictEqual(alerts.length, 2, 'повторная доставка не должна дублировать фоллов');
  const follow = alerts.find((i) => i.source === 'follow');
  assert.strictEqual(follow.text, 'NewFan теперь фолловер! Спасибо!');
  assert.strictEqual(follow.alertCfg.media, 'abc123-follow.webm');
  const reward = alerts.find((i) => i.source === 'reward');
  assert.strictEqual(reward.text, 'Viewer гладит стримера!');
  assert.strictEqual(reward.alertCfg.duration, 5);
  assert.strictEqual(srv.app.rewardsViaEventSub, true);
});

test('название и категория трансляции', async () => {
  const ch = await fetch(base + '/api/twitch/channel').then((r) => r.json());
  assert.deepStrictEqual([ch.title, ch.gameName], ['Старое название', 'Just Chatting']);
  const cats = await fetch(base + '/api/twitch/categories?q=dota').then((r) => r.json());
  assert.deepStrictEqual(cats[0], { id: '29595', name: 'Dota 2', art: 'https://x/52x72.jpg' });
  assert.strictEqual(calls.find((c) => c.path === '/helix/search/categories').query.query, 'dota');
  const rewards = await fetch(base + '/api/twitch/rewards').then((r) => r.json());
  assert.strictEqual(rewards[0].title, 'Пат-пат');

  const ws = new WebSocket(`ws://localhost:${srv.PORT}/ws?role=panel`, { origin: `http://localhost:${srv.PORT}` });
  const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'streamUpdate', title: '  Новый стрим!  ', gameId: '29595', gameName: 'Dota 2' }));
  await waitFor(() => msgs.find((m) => m.type === 'streamUpdated' || m.type === 'toast'));
  assert.ok(msgs.find((m) => m.type === 'streamUpdated'), JSON.stringify(msgs.filter((m) => m.type === 'toast')));
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.strictEqual(patch.query.broadcaster_id, '111');
  assert.deepStrictEqual(patch.body, { title: 'Новый стрим!', game_id: '29595' });

  ws.send(JSON.stringify({ type: 'streamUpdate', title: '   ' }));
  const t = await waitFor(() => msgs.find((m) => m.type === 'toast'));
  assert.match(t.text, /пустым/);
  ws.close();
});

test('медиатека: загрузка, Range, защита от чужих сайтов', async () => {
  const data = Buffer.alloc(5000, 7);
  const bad = await fetch(base + '/api/media/upload?name=x.webm', { method: 'POST', body: data, headers: { Origin: 'https://evil.example' } });
  assert.strictEqual(bad.status, 403);
  const wrong = await fetch(base + '/api/media/upload?name=evil.exe', { method: 'POST', body: data, headers: origin }).then((r) => r.json());
  assert.ok(wrong.error);
  const up = await fetch(base + '/api/media/upload?name=' + encodeURIComponent('Пат пат.webm'), { method: 'POST', body: data, headers: origin }).then((r) => r.json());
  assert.match(up.name, /^[0-9a-f]{6}-Pat_pat\.webm$/);
  const list = await fetch(base + '/api/media').then((r) => r.json());
  assert.ok(list.some((f) => f.name === up.name && f.kind === 'video'));

  const full = await fetch(base + '/media/' + up.name);
  assert.strictEqual(full.headers.get('content-type'), 'video/webm');
  assert.strictEqual((await full.arrayBuffer()).byteLength, 5000);
  const part = await fetch(base + '/media/' + up.name, { headers: { Range: 'bytes=100-199' } });
  assert.strictEqual(part.status, 206);
  assert.strictEqual(part.headers.get('content-range'), 'bytes 100-199/5000');
  assert.strictEqual((await part.arrayBuffer()).byteLength, 100);
  assert.strictEqual((await fetch(base + '/media/..%2Fsettings.json')).status, 404);
});
