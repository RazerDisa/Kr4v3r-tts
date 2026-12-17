'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TTS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-test-'));
const { Settings } = require('../src/settings');
const { App } = require('../src/app');

function makeApp(patch = {}) {
  const s = new Settings();
  s.update({ userCooldown: 0, ...patch });
  const app = new App(s);
  clearInterval(app.tickTimer);
  app.chat.say = () => true;
  // без сети: синтез на сервере «не удался» → плеер читает голосом браузера
  app.prepare = (item) => (item._prep = item._prep || Promise.resolve(false));
  return app;
}
const msg = (text, extra = {}) => ({ id: Math.random().toString(36), login: 'viewer', displayName: 'Viewer', text, emotes: '', bits: 0, rewardId: '', badges: {}, isMod: false, isVip: false, isSub: false, isBroadcaster: false, ...extra });

test('сообщение с префиксом попадает в очередь, без префикса — нет', () => {
  const app = makeApp();
  app.onChatMessage(msg('просто сообщение'));
  app.onChatMessage(msg('!!! привет чат'));
  assert.strictEqual(app.queue.length, 1);
  assert.strictEqual(app.queue[0].text, 'привет чат');
});

test('зритель выбирает голос, и он применяется', () => {
  const app = makeApp();
  app.onChatMessage(msg('!голос бурундук'));
  app.onChatMessage(msg('!!! пи-пи'));
  assert.strictEqual(app.queue[0].voiceId, 'бурундук');
  app.onChatMessage(msg('!!! [демон] вот так', { login: 'other' }));
  assert.strictEqual(app.queue[1].voiceId, 'демон');
  assert.strictEqual(app.queue[1].text, 'вот так');
});

test('кулдаун, доступ и бан', () => {
  const app = makeApp({ userCooldown: 30 });
  app.onChatMessage(msg('!!! раз'));
  app.onChatMessage(msg('!!! два'));
  assert.strictEqual(app.queue.length, 1);
  app.settings.update({ accessLevel: 'subscribers' });
  app.onChatMessage(msg('!!! нет доступа', { login: 'nosub' }));
  app.onChatMessage(msg('!!! есть доступ', { login: 'sub', isSub: true }));
  assert.strictEqual(app.queue.length, 2);
  app.banUser('sub');
  assert.strictEqual(app.queue.length, 1);
});

test('команды модераторов: громкость, выключение', () => {
  const app = makeApp();
  const mod = (t) => app.onChatMessage(msg(t, { login: 'mod', isMod: true }));
  mod('!tts vol 35');
  assert.strictEqual(app.settings.get('volume'), 35);
  mod('!tts vol +10');
  assert.strictEqual(app.settings.get('volume'), 45);
  app.onChatMessage(msg('!tts vol 100')); // обычный зритель — игнор
  assert.strictEqual(app.settings.get('volume'), 45);
  mod('!tts off');
  app.onChatMessage(msg('!!! тест'));
  assert.strictEqual(app.queue.length, 0);
});

test('награда за баллы озвучивается без префикса, удаление модератором убирает из очереди', () => {
  const app = makeApp({ rewardId: 'rw1' });
  app.onChatMessage(msg('текст за баллы', { rewardId: 'rw1', id: 'm1' }));
  assert.strictEqual(app.queue[0].source, 'reward');
  app.chat.emit('deleted', { msgId: 'm1' });
  assert.strictEqual(app.queue.length, 0);
});

test('воспроизведение: плеер получает сообщение и сообщает о конце', async () => {
  const app = makeApp({ chime: false });
  const sent = [];
  app.on('player', (m) => sent.push(m));
  app.onChatMessage(msg('!!! [робот] проверка'));
  app.setPlayers(1);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(sent[0].type, 'play');
  assert.ok(sent[0].browser, 'голос browser отдаётся плееру для Web Speech');
  assert.match(sent[0].speech, /Viewer говорит: проверка/);
  app.finish(sent[0].id);
  assert.strictEqual(app.current, null);
  assert.strictEqual(app.history.length, 1);
  clearTimeout(app.safetyTimer);
});

test('подписки и рейды озвучиваются по шаблонам', () => {
  const app = makeApp();
  app.onChatMessage(msg('!!! обычное сообщение'));
  app.onUserNotice({ kind: 'resub', login: 'fan', displayName: 'Fan', months: 7, tier: '1', text: 'Kappa спасибо за стримы', emotes: '25:0-4' });
  app.onUserNotice({ kind: 'raid', login: 'friend', displayName: 'Friend', raider: 'Friend', viewers: 30 });
  app.onUserNotice({ kind: 'subgift', login: 'g', displayName: 'G', recipient: 'X', partOfMassGift: true });
  app.onUserNotice({ kind: 'submysterygift', login: 'ananonymousgifter', displayName: 'AnAnonymousGifter', giftCount: 5 });
  const texts = app.queue.map((i) => i.text);
  assert.strictEqual(texts.length, 4, 'подарок из пачки не объявляется отдельно');
  assert.strictEqual(texts[0], 'Fan подписан уже 7 мес.! спасибо за стримы');
  assert.match(texts[1], /Friend приводит 30 зрителей/);
  assert.match(texts[2], /^Аноним дарит 5 подписок/);
  assert.strictEqual(texts[3], 'обычное сообщение', 'объявления встают перед обычными сообщениями');
  app.settings.update({ raidMinViewers: 100 });
  app.onUserNotice({ kind: 'raid', login: 'small', displayName: 'Small', raider: 'Small', viewers: 3 });
  assert.strictEqual(app.queue.length, 4);
});

test('голос с эффектом: «!голос дмитрий+эхо» и «!!! [эмма+рация] текст»', () => {
  const app = makeApp();
  app.onChatMessage(msg('!голос дмитрий+эхо'));
  app.onChatMessage(msg('!!! раз'));
  app.onChatMessage(msg('!!! [эмма+рация] два', { login: 'other' }));
  app.onChatMessage(msg('!!! [эмма+несуществующий] три', { login: 'third' }));
  assert.strictEqual(app.queue[0].voiceId, 'дмитрий+эхо');
  assert.strictEqual(app.settings.findVoice(app.queue[0].voiceId).effect, 'echo');
  assert.strictEqual(app.queue[1].voiceId, 'эмма+рация');
  assert.strictEqual(app.queue[2].text, '[эмма+несуществующий] три', 'неизвестный эффект — текст читается как есть');
  app.settings.update({ allowEffects: false });
  assert.strictEqual(app.settings.findVoice('дмитрий+эхо'), null);
});

test('новые стандартные голоса добавляются к старому списку', () => {
  const app = makeApp();
  app.settings.update({ voices: [{ id: 'мой', engine: 'edge', voice: 'ru-RU-DmitryNeural' }] });
  const n = app.settings.addMissingDefaultVoices();
  assert.ok(n > 20);
  assert.strictEqual(app.settings.data.voices[0].id, 'мой');
});

test('стример назначает и закрепляет голос зрителю', () => {
  const app = makeApp();
  assert.strictEqual(app.settings.setUserVoice('Bad Nick!', 'демон'), false, 'неверный ник отклоняется');
  app.settings.setUserVoice('@Viewer', 'демон', { lock: true });
  app.onChatMessage(msg('!голос бурундук'));            // зритель пытается сменить — нельзя
  app.onChatMessage(msg('!!! [эмма] текст'));            // и на одно сообщение — тоже
  assert.strictEqual(app.queue[0].voiceId, 'демон');
  assert.strictEqual(app.queue[0].text, 'текст', 'метка голоса не читается вслух');
  // модератор открепляет — зритель снова выбирает сам
  app.onChatMessage(msg('!tts unlock viewer', { login: 'mod', isMod: true }));
  app.onChatMessage(msg('!голос бурундук'));
  assert.strictEqual(app.settings.data.userVoices.viewer, 'бурундук');
  // !tts voice закрепляет, можно с эффектом
  app.onChatMessage(msg('!tts voice @Viewer эмма+эхо', { login: 'mod', isMod: true }));
  assert.strictEqual(app.settings.data.userVoices.viewer, 'эмма+эхо');
  assert.ok(app.settings.isLocked('viewer'));
  // сброс снимает и закрепление
  app.settings.setUserVoice('viewer', null);
  assert.ok(!app.settings.isLocked('viewer'));
});
