'use strict';
// Доступ к панели с телефона/планшета по локальной сети: пароль, сессии (cookie), адреса компьютера.
// Сервер на 127.0.0.1 работает всегда; при включённом доступе добавляются серверы на адресах
// сетевых карт (192.168.x.x и т.п.) — тот же порт, тот же обработчик. Всё, что пришло не с самого
// компьютера, требует входа по паролю.
const crypto = require('crypto');
const http = require('http');
const os = require('os');

const SESSION_DAYS = 30;
const COOKIE = 'kr_session';

// ---------- пароль ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { salt, hash };
}
function checkPassword(password, rec) {
  if (!rec || !rec.salt || !rec.hash) return false;
  const got = crypto.scryptSync(String(password || ''), rec.salt, 32);
  const want = Buffer.from(rec.hash, 'hex');
  return want.length === got.length && crypto.timingSafeEqual(got, want);
}
function passwordProblem(pw) {
  pw = String(pw || '');
  if (pw.length < 6) return 'пароль — минимум 6 символов';
  if (pw.length > 128) return 'слишком длинный пароль';
  return null;
}

// ---------- сессии ----------
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
/** Новая сессия: возвращает токен для cookie; в настройках хранится только его хэш */
function newSession(settings, device) {
  const token = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  const list = (settings.get('remoteSessions') || []).filter((s) => s.exp > now).slice(-19);
  list.push({ h: sha(token), exp: now + SESSION_DAYS * 864e5, device: String(device || '').slice(0, 80), created: now });
  settings.update({ remoteSessions: list });
  return token;
}
function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}
function hasSession(settings, req) {
  const t = readCookie(req.headers.cookie, COOKIE);
  if (!t) return false;
  const h = sha(t);
  return (settings.get('remoteSessions') || []).some((s) => s.h === h && s.exp > Date.now());
}
function dropSession(settings, req) {
  const h = sha(readCookie(req.headers.cookie, COOKIE));
  settings.update({ remoteSessions: (settings.get('remoteSessions') || []).filter((s) => s.h !== h) });
}
const sessionCookie = (token) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;

// ---------- защита от подбора пароля ----------
const fails = new Map(); // ip -> [время ошибок]
function loginBlocked(ip) {
  const now = Date.now();
  const list = (fails.get(ip) || []).filter((t) => now - t < 10 * 60e3);
  fails.set(ip, list);
  return list.length >= 8 ? Math.ceil((list[0] + 10 * 60e3 - now) / 60e3) : 0;
}
function loginFailed(ip) { const l = fails.get(ip) || []; l.push(Date.now()); fails.set(ip, l); }
function loginOk(ip) { fails.delete(ip); }

// ---------- кто подключился ----------
function isLoopback(addr) {
  return /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(String(addr || ''));
}
const isLocalReq = (req) => isLoopback(req.socket.remoteAddress);

// ---------- адреса компьютера ----------
const VIRTUAL = /(vEthernet|VirtualBox|VMware|Hyper-V|WSL|docker|br-|veth|vboxnet|Loopback|tailscale|ZeroTier|Hamachi)/i;
function addresses(port) {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      out.push({ name, ip: a.address, url: `http://${a.address}:${port}/`, main: home && !VIRTUAL.test(name) });
    }
  }
  // сначала домашняя сеть (Wi-Fi/Ethernet), потом виртуальные адаптеры
  return out.sort((a, b) => Number(b.main) - Number(a.main));
}

/** Серверы на адресах сетевых карт. sync() приводит их в соответствие с текущими адресами. */
class LanListeners {
  constructor(port, handler, onUpgrade, log) {
    this.port = port; this.handler = handler; this.onUpgrade = onUpgrade; this.log = log;
    this.servers = new Map(); // ip -> server
    this.errors = {};
    this.enabled = false;
    this.timer = null;
  }
  setEnabled(on) {
    this.enabled = Boolean(on);
    clearInterval(this.timer);
    if (this.enabled) {
      // Wi-Fi может переподключиться и получить новый адрес — проверяем раз в 20 секунд
      this.timer = setInterval(() => this.sync(), 20000);
      this.timer.unref?.();
    }
    return this.sync();
  }
  async sync() {
    const want = this.enabled ? new Set(addresses(this.port).map((a) => a.ip)) : new Set();
    const tasks = [];
    for (const [ip, srv] of this.servers) {
      if (!want.has(ip)) { this.servers.delete(ip); tasks.push(new Promise((r) => { srv.close(() => r()); srv.closeAllConnections?.(); })); }
    }
    for (const ip of want) {
      if (this.servers.has(ip)) continue;
      const srv = http.createServer(this.handler);
      srv.on('upgrade', this.onUpgrade);
      this.servers.set(ip, srv);
      tasks.push(new Promise((r) => {
        srv.once('error', (e) => {
          this.errors[ip] = e.code === 'EADDRINUSE' ? 'порт занят' : e.code === 'EACCES' ? 'нет разрешения' : e.message;
          this.servers.delete(ip);
          this.log(`Доступ с телефона: не удалось открыть ${ip}:${this.port} — ${this.errors[ip]}`);
          r();
        });
        srv.listen(this.port, ip, () => { delete this.errors[ip]; r(); });
      }));
    }
    await Promise.all(tasks);
    if (!this.enabled) this.errors = {};
  }
  listening() { return [...this.servers.keys()]; }
  async close() { this.enabled = false; await this.sync(); clearInterval(this.timer); }
}

module.exports = {
  hashPassword, checkPassword, passwordProblem, newSession, hasSession, dropSession, sessionCookie, clearCookie,
  loginBlocked, loginFailed, loginOk, isLoopback, isLocalReq, addresses, LanListeners, readCookie, COOKIE,
};
