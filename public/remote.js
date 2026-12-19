'use strict';
// Карточка «Доступ с телефона»: переключатель, пароль, адреса компьютера с копированием и QR-кодом.
(() => {
  const { $, h, send, update, toast, getS } = window.KR;
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  let st = { enabled: false, addresses: [], listening: [], errors: {}, port: 3000 };
  let showOther = false;

  (window.KRHooks = window.KRHooks || []).push((m) => {
    if (m.type === 'remote') { st = m; render(); }
    else if (m.type === 'init' || m.type === 'settings') render();
  });

  $('#remoteToggle').addEventListener('change', (e) => {
    if (e.target.checked && !getS().remotePasswordSet
      && !confirm('Включить без пароля? Панелью сможет управлять любой, кто подключён к вашей сети Wi‑Fi.\n\nПароль можно задать в любой момент — поле ниже.')) { e.target.checked = false; return; }
    if (!e.target.checked && !isLocal && !confirm('Выключить доступ? Этот телефон сразу отключится.')) { e.target.checked = true; return; }
    update({ remoteAccess: e.target.checked });
  });
  $('#remotePwBtn').onclick = () => {
    const pw = $('#remotePw').value;
    if (pw.length < 6) return toast('Пароль — минимум 6 символов');
    if (getS().remotePasswordSet && !confirm('Сменить пароль? Все телефоны выйдут и войдут заново с новым паролем.')) return;
    send({ type: 'setRemotePassword', password: pw });
    $('#remotePw').value = '';
  };
  $('#remotePw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#remotePwBtn').click(); });

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); }
    catch (_) {
      const t = h('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select();
      document.execCommand('copy'); t.remove();
    }
    const old = btn.textContent; btn.textContent = '✓ Скопировано'; setTimeout(() => { btn.textContent = old; }, 1500);
  }

  function addrRow(a, withQr) {
    const live = st.listening.includes(a.ip);
    const err = st.errors[a.ip];
    return h('div', { class: 'addr' + (withQr ? ' mainAddr' : '') },
      withQr && live ? h('img', { class: 'qr', src: '/api/remote/qr?url=' + encodeURIComponent(a.url), alt: 'QR-код адреса' }) : null,
      h('div', { class: 'addrBody' },
        withQr ? h('div', { class: 'hint' }, 'Наведите камеру телефона на QR-код или введите адрес в браузере:') : null,
        h('div', { class: 'addrLine' },
          h('code', { class: 'url' }, a.url),
          h('button', { class: withQr ? 'primary' : 'small', onclick: (e) => copy(a.url, e.currentTarget) }, '📋 Копировать')),
        h('div', { class: 'hint' }, a.name + (err ? ` — ⚠ ${err}` : live ? '' : ' — не открыт'))));
  }

  function render() {
    const S = getS();
    $('#remoteToggle').checked = !!S.remoteAccess;
    $('#remoteToggle').disabled = !isLocal && !S.remoteAccess;
    const badge = $('#remoteBadge');
    badge.className = 'badge ' + (S.remoteAccess ? 'ok' : '');
    badge.className = 'badge ' + (S.remoteAccess ? (S.remotePasswordSet ? 'ok' : 'mid') : '');
    badge.textContent = S.remoteAccess ? (S.remotePasswordSet ? 'включён, с паролем' : 'включён, без пароля') : 'выключен';
    $('#remotePwRow').classList.toggle('hidden', !isLocal);
    const pwState = $('#remotePwState'); pwState.innerHTML = '';
    pwState.classList.toggle('warnText', !S.remotePasswordSet && S.remoteAccess);
    if (!isLocal) pwState.append(S.remotePasswordSet ? 'Вы открыли панель с другого устройства. Пароль меняется только на компьютере.' : 'Панель открыта без пароля. Пароль задаётся на компьютере.');
    else if (S.remotePasswordSet) pwState.append('✓ Пароль задан — телефон спросит его один раз. ', h('button', { class: 'linkBtn', onclick: () => confirm('Убрать пароль? Панелью сможет управлять любой в вашей сети Wi‑Fi.') && send({ type: 'clearRemotePassword' }) }, 'Убрать пароль'));
    else pwState.append(S.remoteAccess ? '⚠ Без пароля: панелью может управлять любой в вашей сети Wi‑Fi. Пароль — по желанию.' : 'Пароль — по желанию. С ним телефон один раз попросит войти.');
    const dev = $('#remoteDevices'); dev.innerHTML = '';
    if (S.remoteDevices) dev.append(h('span', { class: 'hint' }, `Устройств со входом: ${S.remoteDevices}`));
    if (isLocal && S.remoteDevices) dev.append(h('button', { class: 'small', onclick: () => confirm('Выйти на всех телефонах и планшетах?') && send({ type: 'remoteForget' }) }, 'Выйти на всех устройствах'));
    if (!isLocal && S.remotePasswordSet) dev.append(h('button', { class: 'small danger', onclick: async () => { await fetch('/api/remote/logout', { method: 'POST' }); location.replace('/login'); } }, 'Выйти на этом устройстве'));

    const box = $('#remoteAddr'); box.innerHTML = '';
    if (!S.remoteAccess) {
      box.append(h('div', { class: 'addrOff hint' }, 'Включите доступ — здесь появится адрес компьютера и QR-код для телефона.'));
      return;
    }
    const list = st.addresses || [];
    if (!list.length) { box.append(h('div', { class: 'addrOff hint' }, 'Компьютер не подключён к сети — адресов нет.')); return; }
    const main = list.filter((a) => a.main);
    const first = main[0] || list[0];
    box.append(addrRow(first, isLocal));
    const rest = list.filter((a) => a !== first);
    if (rest.length) {
      box.append(h('button', { class: 'linkBtn', onclick: () => { showOther = !showOther; render(); } }, (showOther ? '▾' : '▸') + ` Другие адреса (${rest.length}) — если первый не открывается`));
      if (showOther) rest.forEach((a) => box.append(addrRow(a, false)));
    }
    if (isLocal) box.append(h('div', { class: 'hint' }, 'Если Windows спросит про брандмауэр — разрешите доступ в частных сетях.'));
  }
})();
