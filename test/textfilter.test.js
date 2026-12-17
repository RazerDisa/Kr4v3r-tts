'use strict';
const test = require('node:test');
const assert = require('node:assert');
const f = require('../src/textfilter');
const { defaults } = require('../src/settings');
const { parseLine } = require('../src/twitch');

test('смайлы удаляются по позициям тега emotes', () => {
  assert.strictEqual(f.removeEmotes('Kappa привет Kappa', '25:0-4,13-17').trim(), 'привет');
  // эмодзи (суррогатные пары) не сбивают позиции
  assert.strictEqual(f.removeEmotes('😀 Kappa ок', '25:2-6'), '😀  ок');
});

test('ссылки заменяются', () => {
  assert.match(f.replaceLinks('глянь https://example.com/x?y=1 тут', 'ссылка'), /глянь\s+ссылка\s+тут/);
  assert.match(f.replaceLinks('заходи на site.ru', 'ссылка'), /ссылка/);
  assert.strictEqual(f.replaceLinks('обычный текст. Без ссылок', 'ссылка'), 'обычный текст. Без ссылок');
});

test('повторы символов и слов ограничиваются', () => {
  assert.strictEqual(f.limitRepeatChars('ааааааа!!!!!!', 3), 'ааа!!!');
  assert.strictEqual(f.limitRepeatWords('лол лол лол лол лол да', 2), 'лол лол да');
});

test('запрещённые слова', () => {
  assert.deepStrictEqual(f.applyBannedWords('ты плохоеслово!', ['плохоеслово'], 'replace', 'пи-ип'), { text: 'ты пи-ип', blocked: false });
  assert.strictEqual(f.applyBannedWords('ты плохоеслово', ['плохоеслово'], 'block', '').blocked, true);
});

test('cleanMessage: обрезка, пустые сообщения, битсы', () => {
  const s = { ...defaults, maxLength: 20 };
  assert.ok(Array.from(f.cleanMessage('раз два три четыре пять шесть семь', {}, s).text).length <= 20);
  assert.strictEqual(f.cleanMessage('   !!! ??? ', {}, s).blocked, true);
  assert.strictEqual(f.cleanMessage('Cheer100 привет', { bits: 100 }, s).text, 'привет');
});

test('разбор IRC-строки с тегами', () => {
  const m = parseLine('@badge-info=;badges=moderator/1;display-name=Тест;emotes=;id=abc;mod=1 :test!test@test.tmi.twitch.tv PRIVMSG #chan :!!! привет мир');
  assert.strictEqual(m.command, 'PRIVMSG');
  assert.strictEqual(m.params[0], '#chan');
  assert.strictEqual(m.params[1], '!!! привет мир');
  assert.strictEqual(m.tags['display-name'], 'Тест');
});

test('разбор USERNOTICE рейда', () => {
  const { TwitchChat } = require('../src/twitch');
  const c = new TwitchChat();
  let got;
  c.on('usernotice', (n) => { got = n; });
  c._handle(parseLine('@display-name=Raider;login=raider;msg-id=raid;msg-param-displayName=Raider;msg-param-viewerCount=15;id=x :tmi.twitch.tv USERNOTICE #chan'));
  assert.strictEqual(got.kind, 'raid');
  assert.strictEqual(got.viewers, 15);
  assert.strictEqual(got.raider, 'Raider');
});

test('длинный текст режется для Google TTS на куски до 190 символов', () => {
  const { splitForGoogle } = require('../src/tts');
  const text = 'Привет, это очень длинное сообщение. '.repeat(15);
  const parts = splitForGoogle(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 191));
  assert.strictEqual(parts.join(' ').replace(/\s+/g, ' '), text.trim().replace(/\s+/g, ' '));
});
