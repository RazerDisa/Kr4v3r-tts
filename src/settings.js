'use strict';
const fs = require('fs');
const path = require('path');
const defaults = require('./defaults');
const { EFFECTS, findEffect } = require('./effects');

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
    id: String(v.id).replace(/[+\s\[\]]/g, '').toLowerCase(),
    aliases: (Array.isArray(v.aliases) ? v.aliases : String(v.aliases || '').split(','))
      .map((a) => String(a).trim().toLowerCase()).filter(Boolean),
    engine: ['edge', 'google', 'piper', 'browser'].includes(v.engine) ? v.engine : 'edge',
    voice: String(v.voice || '').trim(),
    voiceEn: String(v.voiceEn || '').trim(), // голос для английского (пусто = подобрать автоматически)
    rate: clamp(v.rate, -90, 200),
    pitch: clamp(v.pitch, -90, 90),
    effect: v.effect in EFFECTS ? v.effect : 'none',
    speaker: clamp(v.speaker, 0, 10000) | 0,   // номер диктора в многоголосых моделях Piper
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
    const keep = { channel: this.data.channel, botUsername: this.data.botUsername, botToken: this.data.botToken, userVoices: this.data.userVoices, lockedUsers: this.data.lockedUsers };
    this.data = { ...clone(defaults), ...keep };
    this.save();
    for (const fn of this.listeners) fn(Object.keys(this.data));
  }

  // --- Голоса ---
  /**
   * Найти голос по имени или синониму. Поддерживает «голос+эффект» (например «дмитрий+эхо»):
   * тогда возвращается копия голоса с другим эффектом и составным id.
   */
  findVoice(name, { allowEffect = this.data.allowEffects } = {}) {
    if (!name) return null;
    const [base, fx] = String(name).trim().toLowerCase().split('+').map((x) => x.trim());
    const v = this.data.voices.find((x) => x.enabled && (x.id === base || x.aliases.includes(base)));
    if (!v) return null;
    if (fx === undefined) return v;
    const effect = findEffect(fx);
    if (!effect || !allowEffect) return null;
    return effect === v.effect ? v : { ...v, id: `${v.id}+${EFFECTS[effect].names[0]}`, effect };
  }

  /** Добавить стандартные голоса, которых нет в списке (после обновления программы) */
  addMissingDefaultVoices() {
    const have = new Set(this.data.voices.map((v) => v.id));
    const add = defaults.voices.filter((v) => !have.has(v.id));
    if (add.length) this.update({ voices: [...this.data.voices, ...add] });
    return add.length;
  }

  defaultVoice() {
    return this.findVoice(this.data.defaultVoice) || this.data.voices.find((v) => v.enabled) || null;
  }

  voiceForUser(login) {
    return this.findVoice(this.data.userVoices[login]) || this.defaultVoice();
  }

  /**
   * Задать голос зрителю. lock: true — закрепить (зритель не сможет сменить), false — открепить,
   * undefined — не менять закрепление. voiceId = null — сбросить на голос по умолчанию.
   */
  setUserVoice(login, voiceId, { lock } = {}) {
    login = String(login || '').replace(/^@/, '').trim().toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(login)) return false;
    const uv = { ...this.data.userVoices };
    if (voiceId) uv[login] = voiceId; else delete uv[login];
    this.data.userVoices = uv;
    let locked = this.data.lockedUsers.filter((x) => x !== login);
    if (lock === true || (lock === undefined && this.isLocked(login))) locked.push(login);
    if (!voiceId && lock !== true) locked = locked.filter((x) => x !== login);
    this.data.lockedUsers = locked;
    this.save();
    return true;
  }

  isLocked(login) { return this.data.lockedUsers.includes(String(login).toLowerCase()); }
}

module.exports = { Settings, defaults };
