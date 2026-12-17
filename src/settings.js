'use strict';
const fs = require('fs');
const path = require('path');
const defaults = require('./defaults');

const DATA_DIR = process.env.TTS_DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'settings.json');

const clone = (o) => JSON.parse(JSON.stringify(o));

// Ограничения для числовых настроек: [min, max]
const NUMBER_LIMITS = {
  volume: [0, 100], rate: [-50, 100], pitch: [-50, 50], minBits: [0, 1e6],
  maxLength: [10, 500], maxQueue: [1, 200], userCooldown: [0, 3600], globalCooldown: [0, 600],
  delaySeconds: [0, 120], raidMinViewers: [0, 1e6], maxDuration: [3, 120], maxRepeatChars: [0, 50], maxRepeatWords: [0, 50],
};

function sanitize(key, value) {
  const def = defaults[key];
  if (def === undefined) return undefined; // неизвестный ключ — игнорируем
  if (typeof def === 'number') {
    let n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    const lim = NUMBER_LIMITS[key];
    if (lim) n = Math.min(lim[1], Math.max(lim[0], n));
    return n;
  }
  if (typeof def === 'boolean') return value === true || value === 'true' || value === 1;
  if (typeof def === 'string') return String(value ?? '').trim();
  if (Array.isArray(def)) {
    if (!Array.isArray(value)) return undefined;
    if (key === 'voices') return value.map(sanitizeVoice).filter(Boolean);
    return value.map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  }
  if (typeof def === 'object') return value && typeof value === 'object' ? value : undefined;
  return undefined;
}

function sanitizeVoice(v) {
  if (!v || !v.id) return null;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, Number(n) || 0));
  return {
    id: String(v.id).trim().toLowerCase(),
    aliases: (Array.isArray(v.aliases) ? v.aliases : String(v.aliases || '').split(','))
      .map((a) => String(a).trim().toLowerCase()).filter(Boolean),
    engine: v.engine === 'browser' ? 'browser' : 'edge',
    voice: String(v.voice || '').trim(),
    rate: clamp(v.rate, -90, 200),
    pitch: clamp(v.pitch, -90, 90),
    enabled: v.enabled !== false,
  };
}

class Settings {
  constructor() {
    this.data = clone(defaults);
    this.listeners = [];
    this._saveTimer = null;
    this.load();
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      for (const [k, v] of Object.entries(saved)) {
        const s = sanitize(k, v);
        if (s !== undefined) this.data[k] = s;
      }
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('[settings] не удалось прочитать settings.json:', e.message);
    }
    // Канал можно задать через переменную окружения
    if (process.env.TWITCH_CHANNEL) this.data.channel = process.env.TWITCH_CHANNEL;
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, FILE);
    }, 300);
  }

  get(key) { return this.data[key]; }

  /** Обновить несколько настроек. Возвращает список реально изменённых ключей. */
  update(patch) {
    const changed = [];
    for (const [k, v] of Object.entries(patch || {})) {
      const s = sanitize(k, v);
      if (s === undefined) continue;
      if (JSON.stringify(this.data[k]) !== JSON.stringify(s)) {
        this.data[k] = s;
        changed.push(k);
      }
    }
    if (changed.length) {
      this.save();
      for (const fn of this.listeners) fn(changed);
    }
    return changed;
  }

  onChange(fn) { this.listeners.push(fn); }

  /** Настройки без секретов — для отправки в браузер */
  public() {
    const { botToken, ...rest } = this.data;
    return { ...rest, botTokenSet: Boolean(botToken) };
  }

  reset() {
    const keep = { channel: this.data.channel, botUsername: this.data.botUsername, botToken: this.data.botToken, userVoices: this.data.userVoices };
    this.data = { ...clone(defaults), ...keep };
    this.save();
    for (const fn of this.listeners) fn(Object.keys(this.data));
  }

  // --- Голоса ---
  findVoice(name) {
    if (!name) return null;
    const n = String(name).trim().toLowerCase();
    return this.data.voices.find((v) => v.enabled && (v.id === n || v.aliases.includes(n))) || null;
  }

  defaultVoice() {
    return this.findVoice(this.data.defaultVoice) || this.data.voices.find((v) => v.enabled) || null;
  }

  voiceForUser(login) {
    return this.findVoice(this.data.userVoices[login]) || this.defaultVoice();
  }

  setUserVoice(login, voiceId) {
    const uv = { ...this.data.userVoices };
    if (voiceId) uv[login] = voiceId; else delete uv[login];
    this.data.userVoices = uv;
    this.save();
  }
}

module.exports = { Settings, defaults };
