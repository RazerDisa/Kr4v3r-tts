'use strict';

// Настройки по умолчанию. Всё, что меняется в панели, сохраняется в data/settings.json
// и накладывается поверх этих значений.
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

  // engine: edge — нейронные голоса Microsoft Edge (генерируются на сервере)
  //         browser — голоса браузера (Web Speech API), работает без интернета
  // rate/pitch у голоса добавляются к общим настройкам — так делаются «приколы».
  voices: [
    { id: 'дмитрий',   aliases: ['dmitry', 'дима'],      engine: 'edge', voice: 'ru-RU-DmitryNeural',   rate: 0,   pitch: 0,   enabled: true },
    { id: 'светлана',  aliases: ['svetlana', 'света'],   engine: 'edge', voice: 'ru-RU-SvetlanaNeural', rate: 0,   pitch: 0,   enabled: true },
    { id: 'эндрю',     aliases: ['andrew'],              engine: 'edge', voice: 'en-US-AndrewMultilingualNeural', rate: 0, pitch: 0, enabled: true },
    { id: 'эмма',      aliases: ['emma'],                engine: 'edge', voice: 'en-US-EmmaMultilingualNeural',   rate: 0, pitch: 0, enabled: true },
    { id: 'остап',     aliases: ['ostap'],               engine: 'edge', voice: 'uk-UA-OstapNeural',    rate: 0,   pitch: 0,   enabled: true },
    { id: 'поліна',    aliases: ['полина', 'polina'],    engine: 'edge', voice: 'uk-UA-PolinaNeural',   rate: 0,   pitch: 0,   enabled: true },
    { id: 'бурундук',  aliases: ['chipmunk'],            engine: 'edge', voice: 'ru-RU-SvetlanaNeural', rate: 35,  pitch: 50,  enabled: true },
    { id: 'демон',     aliases: ['demon'],               engine: 'edge', voice: 'ru-RU-DmitryNeural',   rate: -20, pitch: -50, enabled: true },
    { id: 'улитка',    aliases: ['slow'],                engine: 'edge', voice: 'ru-RU-DmitryNeural',   rate: -45, pitch: 0,   enabled: true },
    { id: 'робот',     aliases: ['robot', 'браузер'],    engine: 'browser', voice: '',                  rate: 0,   pitch: 0,   enabled: true },
  ],

  // Голоса, которые выбрали зрители: { login: voiceId }
  userVoices: {},
};
