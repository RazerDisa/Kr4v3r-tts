'use strict';
// Kr4v3r TTS — приложение для Windows (Electron).
// Запускает тот же сервер, что и `npm start`, показывает панель в своём окне и живёт в трее.
const { app, BrowserWindow, Tray, Menu, shell, dialog, clipboard, nativeImage, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_NAME = 'Kr4v3r TTS';
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.kr4v3r.tts');

// Только один экземпляр: повторный запуск просто показывает окно
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(main);
}

// Настройки храним в %APPDATA%\Kr4v3r TTS — папка программы может быть недоступна для записи
const USER_DIR = app.getPath('userData');
process.env.TTS_DATA_DIR = path.join(USER_DIR, 'data');
const PREFS_FILE = path.join(USER_DIR, 'app.json');

let prefs = { playInApp: false, trayHintShown: false };
try { prefs = { ...prefs, ...JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')) }; } catch (_) {}
const savePrefs = () => { fs.mkdirSync(USER_DIR, { recursive: true }); fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 2)); };

const ICON = path.join(__dirname, '..', 'build', 'icon.png');
let win = null;
let playerWin = null;
let tray = null;
let quitting = false;
let srv = null;   // модуль сервера
let urls = null;

async function main() {
  srv = require('../src/server');
  try {
    urls = await srv.start();
  } catch (e) {
    dialog.showErrorBox(APP_NAME, e.code === 'EADDRINUSE'
      ? `Порт ${srv.PORT} уже занят.\n\nВозможно, озвучка уже запущена (в трее или через start.bat). Закройте её и запустите снова.`
      : `Не удалось запустить сервер:\n${e.message}`);
    app.exit(1);
    return;
  }

  createTray();
  srv.settings.onChange(() => updateTrayMenu());
  if (prefs.playInApp) createPlayerWindow();

  const hidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAsHidden;
  createWindow(!hidden);
}

function createWindow(show = true) {
  win = new BrowserWindow({
    width: 1320, height: 880, minWidth: 900, minHeight: 600,
    title: APP_NAME, icon: ICON, show: false, backgroundColor: '#0e0e10',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadURL(urls.panelUrl);
  win.once('ready-to-show', () => { if (show) win.show(); });
  win.on('page-title-updated', (e) => e.preventDefault());

  // ссылки из панели открываем в обычном браузере
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(urls.panelUrl)) { e.preventDefault(); shell.openExternal(url); }
  });

  // крестик сворачивает в трей — озвучка продолжает работать
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!prefs.trayHintShown) {
      prefs.trayHintShown = true; savePrefs();
      notify('Озвучка продолжает работать в трее. Чтобы выйти — правый клик по значку → «Выход».');
    }
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Невидимое окно-плеер: звук идёт прямо из приложения (OBS захватывает его как звук рабочего стола)
function createPlayerWindow() {
  if (playerWin) return;
  playerWin = new BrowserWindow({
    show: false, width: 800, height: 450, skipTaskbar: true,
    webPreferences: { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', contextIsolation: true, sandbox: true },
  });
  playerWin.loadURL(urls.playerUrl + '?clean');
  playerWin.on('closed', () => { playerWin = null; });
}

function destroyPlayerWindow() {
  if (playerWin) { playerWin.destroy(); playerWin = null; }
}

function notify(body) {
  if (Notification.isSupported()) new Notification({ title: APP_NAME, body, icon: ICON }).show();
  else if (tray && tray.displayBalloon) tray.displayBalloon({ title: APP_NAME, content: body });
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
  img.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(path.join(__dirname, 'tray@2x.png')) });
  tray = new Tray(img);
  tray.setToolTip(APP_NAME);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const s = srv.settings.data;
  const set = (patch) => srv.settings.update(patch);
  const volumes = [10, 25, 50, 75, 100];
  const login = app.getLoginItemSettings();
  tray.setToolTip(`${APP_NAME} — ${!s.enabled ? 'выключено' : s.paused ? 'пауза' : 'работает'}, громкость ${s.volume}%`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть панель', click: showWindow },
    { type: 'separator' },
    { label: 'Приём сообщений', type: 'checkbox', checked: s.enabled, click: (i) => set({ enabled: i.checked }) },
    { label: 'Пауза', type: 'checkbox', checked: s.paused, click: (i) => set({ paused: i.checked }) },
    { label: 'Пропустить сообщение', click: () => srv.app.skip() },
    { label: 'Очистить очередь', click: () => srv.app.clearQueue() },
    { label: `Громкость: ${s.volume}%`, submenu: volumes.map((v) => ({
      label: `${v}%`, type: 'radio', checked: s.volume === v, click: () => set({ volume: v }),
    })) },
    { type: 'separator' },
    { label: 'Звук прямо из приложения (без OBS-источника)', type: 'checkbox', checked: prefs.playInApp, click: (i) => {
      prefs.playInApp = i.checked; savePrefs();
      if (i.checked) {
        createPlayerWindow();
        notify('Звук озвучки теперь идёт из приложения. Не добавляйте плеер ещё и в OBS — иначе сообщения прозвучат дважды.');
      } else destroyPlayerWindow();
    } },
    { label: 'Скопировать адрес для OBS', click: () => { clipboard.writeText(urls.playerUrl); notify(`Скопировано: ${urls.playerUrl}`); } },
    { label: 'Открыть папку с настройками', click: () => shell.openPath(process.env.TTS_DATA_DIR) },
    { label: 'Запускать вместе с Windows', type: 'checkbox', checked: login.openAtLogin, click: (i) => {
      app.setLoginItemSettings({ openAtLogin: i.checked, args: ['--hidden'] });
      updateTrayMenu();
    } },
    { type: 'separator' },
    { label: 'Выход', click: quit },
  ]));
}

async function quit() {
  quitting = true;
  destroyPlayerWindow();
  try { await Promise.race([srv.stop(), new Promise((r) => setTimeout(r, 1500))]); } catch (_) {}
  app.quit();
}

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { /* остаёмся в трее */ });
