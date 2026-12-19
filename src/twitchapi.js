'use strict';
// Вход через Twitch (OAuth, implicit grant) и EventSub по WebSocket:
// фолловы (channel.follow) и активации наград за баллы (channel.channel_points_custom_reward_redemption.add).
// Подписки и рейды по-прежнему приходят через чат (IRC) — там есть всё нужное, включая сообщение к переподписке.
const crypto = require('crypto');
const WebSocket = require('ws');
const { EventEmitter } = require('events');

const ID_URL = () => process.env.TWITCH_ID_URL || 'https://id.twitch.tv';
const HELIX_URL = () => process.env.TWITCH_HELIX_URL || 'https://api.twitch.tv/helix';
const EVENTSUB_URL = () => process.env.TWITCH_EVENTSUB_URL || 'wss://eventsub.wss.twitch.tv/ws';

// фолловы, награды, смена названия и категории трансляции
const SCOPES = ['moderator:read:followers', 'channel:read:redemptions', 'channel:manage:broadcast'];

// ---------------- Вход ----------------
const pendingStates = new Map(); // state -> срок действия

function loginUrl(clientId, redirectUri) {
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, Date.now() + 10 * 60 * 1000);
  for (const [k, exp] of pendingStates) if (exp < Date.now()) pendingStates.delete(k);
  const q = new URLSearchParams({
    response_type: 'token', client_id: clientId, redirect_uri: redirectUri,
    scope: SCOPES.join(' '), state, force_verify: 'true',
  });
  return `${ID_URL()}/oauth2/authorize?${q}`;
}

function checkState(state) {
  const exp = pendingStates.get(state);
  pendingStates.delete(state);
  return Boolean(exp && exp > Date.now());
}

/** Проверка токена: кто вошёл, какие права, сколько ещё действует */
async function validate(token) {
  const res = await fetch(`${ID_URL()}/oauth2/validate`, { headers: { Authorization: `OAuth ${token}` } });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Twitch: проверка токена — ${res.status}`);
  const d = await res.json();
  return { login: d.login, userId: d.user_id, clientId: d.client_id, scopes: d.scopes || [], expiresAt: d.expires_in ? Date.now() + d.expires_in * 1000 : 0 };
}

async function helix(auth, clientId, pathAndQuery, { method = 'GET', body } = {}) {
  const res = await fetch(`${HELIX_URL()}${pathAndQuery}`, {
    method,
    headers: { Authorization: `Bearer ${auth.token}`, 'Client-Id': clientId, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) {}
  if (!res.ok) {
    const err = new Error(data.message || `Twitch API ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function userId(auth, clientId, login) {
  const d = await helix(auth, clientId, `/users?login=${encodeURIComponent(login)}`);
  if (!d.data?.length) throw new Error(`канал «${login}» не найден на Twitch`);
  return d.data[0].id;
}

/** Награды канала (только для аффилиатов и партнёров; токен — самого стримера) */
async function listRewards(auth, clientId, broadcasterId) {
  const d = await helix(auth, clientId, `/channel_points/custom_rewards?broadcaster_id=${broadcasterId}`);
  return (d.data || []).map((r) => ({
    id: r.id, title: r.title, cost: r.cost, prompt: r.prompt || '', inputRequired: r.is_user_input_required,
    enabled: r.is_enabled, color: r.background_color, image: r.image?.url_2x || r.default_image?.url_2x || '',
  })).sort((a, b) => a.cost - b.cost);
}

// ---------------- Название и категория трансляции ----------------
async function getChannel(auth, clientId, broadcasterId) {
  const d = await helix(auth, clientId, `/channels?broadcaster_id=${broadcasterId}`);
  const c = d.data?.[0] || {};
  return { title: c.title || '', gameId: c.game_id || '', gameName: c.game_name || '', tags: c.tags || [] };
}

async function searchCategories(auth, clientId, query) {
  const d = await helix(auth, clientId, `/search/categories?first=12&query=${encodeURIComponent(query)}`);
  return (d.data || []).map((g) => ({ id: g.id, name: g.name, art: (g.box_art_url || '').replace('{width}', '52').replace('{height}', '72') }));
}

/** Сменить название и/или категорию (нужно право channel:manage:broadcast, токен самого канала или редактора) */
async function updateChannel(auth, clientId, broadcasterId, { title, gameId }) {
  const body = {};
  if (typeof title === 'string') {
    const t = title.trim();
    if (!t) throw new Error('название не может быть пустым');
    if (Array.from(t).length > 140) throw new Error('название длиннее 140 символов');
    body.title = t;
  }
  if (typeof gameId === 'string') body.game_id = gameId; // '' — снять категорию
  if (!Object.keys(body).length) throw new Error('нечего менять');
  await helix(auth, clientId, `/channels?broadcaster_id=${broadcasterId}`, { method: 'PATCH', body });
}

// ---------------- EventSub ----------------
class EventSub extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.stopped = true;
    this.status = { state: 'off', detail: '', topics: [] };
    this.seen = [];
    this.backoff = 1000;
  }

  setStatus(state, detail = '', extra = {}) {
    this.status = { ...this.status, state, detail, ...extra };
    this.emit('status', this.status);
  }

  /** Запустить: проверить токен, найти канал, подключиться и подписаться на события */
  async start({ clientId, auth, channel }) {
    this.stop();
    this.stopped = false;
    this.cfg = { clientId, auth, channel: String(channel || '').toLowerCase() };
    if (!clientId || !auth?.token) return this.setStatus('off', 'не выполнен вход через Twitch');
    if (!this.cfg.channel) return this.setStatus('off', 'не указан канал');
    this.setStatus('connecting', 'проверка входа…', { topics: [] });
    try {
      const v = await validate(auth.token);
      if (!v) { this.emit('expired'); return this.setStatus('error', 'вход устарел — войдите через Twitch заново'); }
      if (v.clientId !== clientId) return this.setStatus('error', 'токен выдан другому приложению — войдите заново');
      this.user = v;
      this.broadcasterId = v.login === this.cfg.channel ? v.userId : await userId(auth, clientId, this.cfg.channel);
    } catch (e) {
      this.setStatus('error', e.message);
      return this.retry();
    }
    if (this.stopped) return;
    this.connect(EVENTSUB_URL());
    // Twitch требует проверять токен раз в час
    clearInterval(this.validateTimer);
    this.validateTimer = setInterval(async () => {
      try {
        if (!(await validate(this.cfg.auth.token))) { this.emit('expired'); this.stop(); this.setStatus('error', 'вход устарел — войдите через Twitch заново'); }
      } catch (_) {}
    }, 60 * 60 * 1000);
    this.validateTimer.unref?.();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.keepaliveTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.validateTimer);
    for (const ws of [this.ws, this.oldWs]) if (ws) { ws.removeAllListeners(); try { ws.terminate(); } catch (_) {} }
    this.ws = this.oldWs = null;
    if (this.status.state !== 'off') this.setStatus('off', '', { topics: [] });
  }

  retry() {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.start(this.cfg), this.backoff);
    this.retryTimer.unref?.();
    this.backoff = Math.min(this.backoff * 2, 120000);
  }

  connect(url, reconnecting = false) {
    const ws = new WebSocket(url);
    if (reconnecting) this.oldWs = this.ws;
    this.ws = ws;
    ws.on('message', (raw) => this.onMessage(ws, raw, reconnecting));
    ws.on('close', (code) => {
      if (this.ws !== ws || this.stopped) return;
      clearTimeout(this.keepaliveTimer);
      this.setStatus('connecting', `соединение закрыто (${code}), переподключение…`);
      this.retry();
    });
    ws.on('error', (e) => this.emit('log', `EventSub: ${e.message}`));
  }

  resetKeepalive(ws) {
    clearTimeout(this.keepaliveTimer);
    const sec = (this.keepaliveSec || 10) + 10;
    this.keepaliveTimer = setTimeout(() => { if (this.ws === ws) ws.terminate(); }, sec * 1000);
    this.keepaliveTimer.unref?.();
  }

  async onMessage(ws, raw, reconnecting) {
    let m;
    try { m = JSON.parse(raw); } catch (_) { return; }
    const type = m.metadata?.message_type;
    this.resetKeepalive(ws);
    if (type === 'session_welcome') {
      this.keepaliveSec = m.payload.session.keepalive_timeout_seconds || 10;
      this.backoff = 1000;
      if (reconnecting) {
        // переподключение по просьбе Twitch: подписки переезжают сами
        if (this.oldWs) { this.oldWs.removeAllListeners(); this.oldWs.close(); this.oldWs = null; }
        return this.setStatus('connected', '', {});
      }
      return this.subscribe(m.payload.session.id);
    }
    if (type === 'session_reconnect') return this.connect(m.payload.session.reconnect_url, true);
    if (type === 'revocation') {
      this.emit('log', `EventSub: подписка ${m.payload.subscription.type} отозвана (${m.payload.subscription.status})`);
      return;
    }
    if (type !== 'notification') return;
    // защита от повторной доставки
    const id = m.metadata.message_id;
    if (this.seen.includes(id)) return;
    this.seen.push(id); if (this.seen.length > 200) this.seen.shift();
    const e = m.payload.event;
    switch (m.payload.subscription.type) {
      case 'channel.follow':
        this.emit('follow', { login: e.user_login, displayName: e.user_name || e.user_login, id: id });
        break;
      case 'channel.channel_points_custom_reward_redemption.add':
        this.emit('redemption', {
          id: e.id, login: e.user_login, displayName: e.user_name || e.user_login,
          rewardId: e.reward?.id, rewardTitle: e.reward?.title || '', cost: e.reward?.cost || 0, input: e.user_input || '',
        });
        break;
      default: break;
    }
  }

  async subscribe(sessionId) {
    const { clientId, auth } = this.cfg;
    const scopes = this.user.scopes;
    const topics = [];
    const problems = [];
    const sub = async (name, type, version, condition) => {
      try {
        await helix(auth, clientId, '/eventsub/subscriptions', { method: 'POST', body: { type, version, condition, transport: { method: 'websocket', session_id: sessionId } } });
        topics.push(name);
      } catch (e) {
        problems.push(`${name}: ${e.status === 403 ? 'нет прав' : e.message}`);
      }
    };
    if (scopes.includes('moderator:read:followers')) {
      await sub('follow', 'channel.follow', '2', { broadcaster_user_id: this.broadcasterId, moderator_user_id: this.user.userId });
    } else problems.push('follow: нет разрешения на фолловеров');
    if (this.user.userId !== this.broadcasterId) problems.push('награды: войдите аккаунтом самого канала');
    else if (scopes.includes('channel:read:redemptions')) {
      await sub('rewards', 'channel.channel_points_custom_reward_redemption.add', '1', { broadcaster_user_id: this.broadcasterId });
    } else problems.push('награды: нет разрешения на награды');
    if (!topics.length) {
      // без подписок Twitch закроет соединение — не переподключаемся впустую
      this.stop();
      this.setStatus('error', problems.join('; ') || 'не удалось подписаться на события');
      return;
    }
    this.setStatus('connected', problems.join('; '), { topics, login: this.user.login });
  }
}

module.exports = { EventSub, loginUrl, checkState, validate, listRewards, userId, getChannel, searchCategories, updateChannel, SCOPES };
