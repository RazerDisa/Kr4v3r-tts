'use strict';
// Синтез речи нейронными голосами Microsoft Edge (бесплатно, без ключей).
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const escapeXml = (s) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const signed = (n, unit) => `${n >= 0 ? '+' : ''}${Math.round(n)}${unit}`;

/**
 * @returns {Promise<Buffer>} mp3
 */
async function synthesizeEdge(text, voiceName, { rate = 0, pitch = 0, timeoutMs = 15000 } = {}) {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 8000, synthesisTimeoutMs: timeoutMs });
  try {
    await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(escapeXml(text), {
      rate: signed(Math.max(-90, rate), '%'),
      pitch: signed(pitch, 'Hz'),
    });
    const chunks = [];
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('таймаут синтеза')), timeoutMs);
      audioStream.on('data', (c) => chunks.push(c));
      audioStream.on('end', () => { clearTimeout(timer); resolve(); });
      audioStream.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
    const buf = Buffer.concat(chunks);
    if (buf.length < 500) throw new Error('пустой ответ от сервиса синтеза (проверьте имя голоса)');
    return buf;
  } finally {
    try { tts.close(); } catch (_) {}
  }
}

let voicesCache = null;
async function listEdgeVoices() {
  if (voicesCache) return voicesCache;
  const tts = new MsEdgeTTS();
  const list = await tts.getVoices();
  voicesCache = list.map((v) => ({ name: v.ShortName, locale: v.Locale, gender: v.Gender }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return voicesCache;
}

// ---------------- Google Переводчик ----------------
// Неофициальный адрес, которым пользуются многие TTS-боты. Принимает до ~200 символов за раз,
// поэтому длинный текст режется на куски, а mp3-фрагменты склеиваются.
function splitForGoogle(text, max = 190) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = Math.max(rest.lastIndexOf('. ', max), rest.lastIndexOf('! ', max), rest.lastIndexOf('? ', max), rest.lastIndexOf(', ', max));
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function synthesizeGoogle(text, lang = 'ru', { rate = 0, timeoutMs = 15000 } = {}) {
  const parts = splitForGoogle(text);
  const bufs = [];
  for (let i = 0; i < parts.length; i++) {
    const q = new URLSearchParams({
      ie: 'UTF-8', client: 'tw-ob', tl: lang || 'ru', q: parts[i],
      total: String(parts.length), idx: String(i), textlen: String(parts[i].length),
      // у Google только «обычно» и «медленно»
      ttsspeed: rate <= -30 ? '0.24' : '1',
    });
    const res = await fetch(`https://translate.google.com/translate_tts?${q}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Google TTS ответил ${res.status}`);
    bufs.push(Buffer.from(await res.arrayBuffer()));
  }
  const buf = Buffer.concat(bufs);
  if (buf.length < 500) throw new Error('пустой ответ Google TTS (проверьте код языка)');
  return buf;
}

/** Синтез по описанию голоса. null — голос синтезируется в браузере (engine: browser). */
async function synthesize(text, voice, { rate = 0, pitch = 0 } = {}) {
  if (voice.engine === 'edge') return synthesizeEdge(text, voice.voice, { rate, pitch });
  if (voice.engine === 'google') return synthesizeGoogle(text, voice.voice, { rate });
  return null;
}

module.exports = { synthesize, synthesizeEdge, synthesizeGoogle, splitForGoogle, listEdgeVoices, escapeXml };
