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

module.exports = { synthesizeEdge, listEdgeVoices, escapeXml };
