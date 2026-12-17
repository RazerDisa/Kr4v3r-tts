'use strict';

// Настройки по умолчанию. Всё, что меняется в панели, сохраняется в data/settings.json
// и накладывается поверх этих значений.
function v(id, aliases, engine, voice, rate = 0, pitch = 0, effect = 'none') {
  return { id, aliases, engine, voice, rate, pitch, effect, enabled: true };
}

module.exports = {
  // --- Подключение к Twitch ---
  channel: '',            // канал, чат которого слушаем (без #)
  botUsername: '',        // необязательно: логин бота для ответов в чат
  botToken: '',           // необязательно: OAuth-токен бота (oauth:xxxx)
  replyInChat: false,     // отвечать в чат на команды (нужен токен)

  // --- Общее ---
  enabled: true,          // принимать новые сообщения на озвучку
  paused: false,          // пауза воспроизведения (очередь копится)
  volume: 80,             // громкость 0..100
  rate: 0,                // скорость речи, % (-50..+100)
  pitch: 0,               // высота голоса, Гц (-50..+50)
  defaultVoice: 'дмитрий',

  // --- Триггеры ---
  prefix: '!!!',          // сообщение "!!! текст" будет озвучено
  prefixEnabled: true,
  rewardId: '',           // ID награды за баллы канала (озвучивать всё сообщение)
  minBits: 0,             // озвучивать сообщения с битсами от N (0 = выкл)

  // --- Доступ ---
  accessLevel: 'everyone', // everyone | subscribers | vip | moderators
  paidBypassAccess: true,  // награды/битсы озвучиваются независимо от уровня доступа

  // --- Ограничения ---
  maxLength: 200,         // максимальная длина текста (символов)
  maxQueue: 20,           // максимальная длина очереди
  userCooldown: 30,       // кулдаун на зрителя, сек
  globalCooldown: 0,      // пауза между любыми сообщениями, сек
  modsBypassCooldown: true,
  delaySeconds: 0,        // задержка перед озвучкой (модеры успеют удалить сообщение)
  maxDuration: 30,        // максимальная длительность одного сообщения, сек
  syncModeration: true,   // удалённые модераторами сообщения и баны убираются из очереди

  // --- Чтение ---
  readUsername: true,
  usernameTemplate: '{user} говорит: {text}',
  chime: true,            // короткий звук перед сообщением
  showSubtitles: true,    // показывать текст в оверлее

  // --- Подписки и рейды ---
  // Шаблоны: {user} — ник, {months} — месяцев подписки, {tier} — уровень (1/2/3/Prime),
  // {recipient} — кому подарили, {count} — сколько подписок подарено, {viewers} — зрителей в рейде,
  // {message} — сообщение, приложенное к переподписке.
  announceSubs: true,
  subTemplate: '{user} оформил подписку! Спасибо!',
  primeTemplate: '{user} подписался с Прайм! Спасибо!',
  announceResubs: true,
  resubTemplate: '{user} подписан уже {months} мес.! {message}',
  readResubMessage: true,     // читать сообщение, которое зритель приложил к переподписке
  announceGifts: true,
  giftTemplate: '{user} дарит подписку зрителю {recipient}!',
  massGiftTemplate: '{user} дарит {count} подписок чату! Вот это щедрость!',
  announceRaids: true,
  raidTemplate: 'Рейд! {user} приводит {viewers} зрителей! Добро пожаловать!',
  raidMinViewers: 1,          // объявлять рейд от N зрителей
  alertVoice: '',             // голос для объявлений (пусто = голос по умолчанию)
  alertsFirst: true,          // объявления встают в начало очереди
  alertChime: true,           // отдельный праздничный звук перед объявлением

  // --- Фильтры ---
  removeLinks: true,
  linkReplacement: 'ссылка',
  removeEmotes: true,
  maxRepeatChars: 3,      // "ааааааа" -> "ааа"
  maxRepeatWords: 3,      // "лол лол лол лол лол" -> "лол лол лол"
  bannedWords: [],        // запрещённые слова/фрагменты
  bannedWordsAction: 'replace', // replace | block
  bannedWordReplacement: 'пи-ип',
  bannedUsers: ['nightbot', 'streamelements', 'moobot', 'fossabot', 'wizebot', 'streamlabs'],

  // --- Голоса для зрителей ---
  allowViewerVoice: true,       // зрители могут выбирать голос
  allowInlineVoice: true,       // "!!! [бурундук] текст" — голос на одно сообщение
  voiceCommand: '!голос',
  voicesCommand: '!голоса',
  modCommand: '!tts',

  // engine: edge    — нейронные голоса Microsoft Edge (генерируются на сервере, бесплатно)
  //         google  — голос Google Переводчика; в поле voice — код языка (ru, uk, en…)
  //         browser — голоса браузера/Windows (Web Speech API), работает без интернета
  // rate/pitch у голоса добавляются к общим настройкам — так делаются «приколы».
  // voiceEn — голос для английских слов (пусто = подобрать автоматически)
  // effect — звуковой эффект в плеере: none, echo, cave, radio, phone, robot, underwater, megaphone.
  // «Мультиязычные» голоса читают русский текст с лёгким акцентом.
  voices: [
    // --- русские ---
    v('дмитрий',   ['dmitry', 'дима'],        'edge', 'ru-RU-DmitryNeural'),
    v('светлана',  ['svetlana', 'света'],     'edge', 'ru-RU-SvetlanaNeural'),
    v('гугл',      ['google', 'гугла'],       'google', 'ru'),
    v('робот',     ['robot', 'браузер'],      'browser', ''),
    // --- мультиязычные (говорят по-русски с акцентом) ---
    v('эндрю',     ['andrew'],                'edge', 'en-US-AndrewMultilingualNeural'),
    v('эмма',      ['emma'],                  'edge', 'en-US-EmmaMultilingualNeural'),
    v('брайан',    ['brian'],                 'edge', 'en-US-BrianMultilingualNeural'),
    v('ава',       ['ava'],                   'edge', 'en-US-AvaMultilingualNeural'),
    v('уильям',    ['william'],               'edge', 'en-AU-WilliamMultilingualNeural'),
    v('флориан',   ['florian', 'немец'],      'edge', 'de-DE-FlorianMultilingualNeural'),
    v('серафина',  ['seraphina', 'немка'],    'edge', 'de-DE-SeraphinaMultilingualNeural'),
    v('реми',      ['remy', 'француз'],       'edge', 'fr-FR-RemyMultilingualNeural'),
    v('вивьен',    ['vivienne', 'француженка'], 'edge', 'fr-FR-VivienneMultilingualNeural'),
    v('джузеппе',  ['giuseppe', 'итальянец'], 'edge', 'it-IT-GiuseppeMultilingualNeural'),
    v('хёнсу',     ['хенсу', 'hyunsu', 'кореец'], 'edge', 'ko-KR-HyunsuMultilingualNeural'),
    v('талита',    ['thalita', 'бразильянка'], 'edge', 'pt-BR-ThalitaMultilingualNeural'),
    // --- украинские и казахские ---
    v('остап',     ['ostap'],                 'edge', 'uk-UA-OstapNeural'),
    v('поліна',    ['полина', 'polina'],      'edge', 'uk-UA-PolinaNeural'),
    v('даулет',    ['daulet'],                'edge', 'kk-KZ-DauletNeural'),
    v('айгуль',    ['aigul'],                 'edge', 'kk-KZ-AigulNeural'),
    // --- приколы: скорость/высота/эффекты ---
    v('бурундук',  ['chipmunk'],              'edge', 'ru-RU-SvetlanaNeural', 35, 50),
    v('гелий',     ['helium', 'шарик'],       'edge', 'ru-RU-DmitryNeural', 15, 45),
    v('демон',     ['demon'],                 'edge', 'ru-RU-DmitryNeural', -20, -50, 'cave'),
    v('великан',   ['giant'],                 'edge', 'ru-RU-DmitryNeural', -15, -35, 'echo'),
    v('улитка',    ['slow'],                  'edge', 'ru-RU-DmitryNeural', -45),
    v('торопыга',  ['fast', 'быстрый'],       'edge', 'ru-RU-SvetlanaNeural', 90),
    v('киборг',    ['cyborg'],                'edge', 'ru-RU-DmitryNeural', 0, -10, 'robot'),
    v('рация',     ['radio', 'диспетчер'],    'edge', 'ru-RU-DmitryNeural', 10, 0, 'radio'),
    v('оператор',  ['phone', 'телефон'],      'edge', 'ru-RU-SvetlanaNeural', 0, 0, 'phone'),
    v('призрак',   ['ghost'],                 'edge', 'ru-RU-SvetlanaNeural', -25, -10, 'cave'),
    v('водолаз',   ['diver'],                 'edge', 'ru-RU-DmitryNeural', -10, 0, 'underwater'),
    v('митинг',    ['megaphone', 'рупор'],    'edge', 'ru-RU-DmitryNeural', 5, 0, 'megaphone'),
  ],

  allowEffects: true,
  // Распознавать язык: русские куски читаются русским голосом, английские — английским.
  // Мультиязычные голоса читают оба языка сами; остальным напарник подбирается по полу
  // (Дмитрий → en-US-GuyNeural, Светлана → en-US-JennyNeural) или задаётся в поле voiceEn.
  detectLanguage: true,     // зрители могут добавить эффект к голосу: «!голос дмитрий+эхо»

  // Голоса зрителей: { login: voiceId } — выбранные командой или назначенные стримером
  userVoices: {},
  // Зрители, чей голос закреплён стримером: сменить его командой !голос они не могут
  lockedUsers: [],
};
