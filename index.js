// Капча-бот + отдельный бот поддержки с тикет-системой. Node.js 18+, без зависимостей.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

// --- загрузка env.example или .env ---
for (const file of ['.env', 'env.example']) {
  const envFile = path.join(__dirname, file);
  if (fs.existsSync(envFile)) for (const l of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !l.trim().startsWith('#') && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const {
  BOT_TOKEN, SUPPORT_BOT_TOKEN, ADMIN_ID, WEBAPP_URL,
  TURNSTILE_SECRET = '', RULES_URL = 'https://t.me/', CHAT_URL = 'https://t.me/+uESseloKQPtlZTI6'
} = process.env;
const RETRY_MS = Number(process.env.RETRY_MINUTES || 10) * 60000;
if (!BOT_TOKEN || !WEBAPP_URL || !ADMIN_ID) {
  console.error('Заполни BOT_TOKEN, ADMIN_ID и WEBAPP_URL в env.example (или .env)'); process.exit(1);
}
if (SUPPORT_BOT_TOKEN && !ADMIN_ID) {
  console.error('Для бота поддержки обязательно укажи ADMIN_ID'); process.exit(1);
}

// --- premium emoji ---
const EMOJI = {
  one: '5323761960829862762',
  two: '5258073068852485953',
  three: '5258216851472654189'
};
const pe = (id, fallback = '✨') => `<tg-emoji emoji-id="${id}">${fallback}</tg-emoji>`;
const deco = `${pe(EMOJI.one, '⭐')} ${pe(EMOJI.two, '💎')} ${pe(EMOJI.three, '✨')}`;

// --- общее Telegram API ---
async function api(token, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {})
  });
  const j = await r.json();
  if (!j.ok) {
    // Telegram часто отвечает ошибкой на повторное удаление уже удалённого сообщения.
    if (method === 'deleteMessage') return false;
    throw new Error(`${method}: ${j.description || 'Telegram API error'}`);
  }
  return j.result;
}

// --- капча-бот ---
const dbFile = path.join(__dirname, 'data.json');
let db = fs.existsSync(dbFile) ? JSON.parse(fs.readFileSync(dbFile, 'utf8')) : {};
const save = () => fs.writeFileSync(dbFile, JSON.stringify(db));
const U = id => (db[id] ||= { verified: false, successNotified: false, blockedUntil: 0, lastMsg: null });

async function tg(method, body) { return api(BOT_TOKEN, method, body); }
function htmlToPlain(value) {
  return String(value)
    .replace(/<a\s+href="([^"]+)">([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<\/?(?:b|strong|i|em|u|s|strike|code|pre|blockquote|tg-emoji)[^>]*>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function send(chatId, text, extra = {}) {
  const u = U(chatId);
  if (u.lastMsg) await tg('deleteMessage', { chat_id: chatId, message_id: u.lastMsg });
  let m;
  try {
    m = await tg('sendMessage', {
      chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra
    });
  } catch (e) {
    if (!/ENTITY_TEXT_INVALID|can't parse entities|parse entities/i.test(e.message)) throw e;
    console.error('HTML entities rejected; retrying as plain text:', e.message);
    m = await tg('sendMessage', {
      chat_id: chatId, text: htmlToPlain(text), disable_web_page_preview: true, ...extra
    });
  }
  if (!m) throw new Error(`Не удалось отправить сообщение пользователю ${chatId}: Telegram API не вернул message`);
  u.lastMsg = m.message_id; save();
  return m;
}

async function sendPhoto(chatId, photoPath, caption, extra = {}) {
  const u = U(chatId);
  if (u.lastMsg) await tg('deleteMessage', { chat_id: chatId, message_id: u.lastMsg });
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', new Blob([fs.readFileSync(photoPath)], { type: 'image/webp' }), 'captcha-banner.webp');
  form.append('caption', caption);
  form.append('parse_mode', 'HTML');
  form.append('disable_web_page_preview', 'true');
  if (extra.reply_markup) form.append('reply_markup', JSON.stringify(extra.reply_markup));
  let result;
  try {
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {
      method: 'POST', body: form
    });
    result = await response.json();
  } catch (e) {
    console.error('sendPhoto network error:', e.message);
  }
  if (!result?.ok) {
    console.error('sendPhoto failed:', result?.description || 'unknown error');
    // Если Telegram отверг HTML entities в подписи, повторяем отправку фото без разметки.
    if (/ENTITY_TEXT_INVALID|can't parse entities|parse entities/i.test(result?.description || '')) {
      const plainForm = new FormData();
      plainForm.append('chat_id', String(chatId));
      plainForm.append('photo', new Blob([fs.readFileSync(photoPath)], { type: 'image/webp' }), 'captcha-banner.webp');
      plainForm.append('caption', htmlToPlain(caption));
      if (extra.reply_markup) plainForm.append('reply_markup', JSON.stringify(extra.reply_markup));
      try {
        const retry = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: 'POST', body: plainForm }).then(r => r.json());
        if (retry?.ok) {
          u.lastMsg = retry.result.message_id; save();
          return retry.result;
        }
        console.error('sendPhoto plain retry failed:', retry?.description || 'unknown error');
      } catch (e) { console.error('sendPhoto plain retry network error:', e.message); }
      return send(chatId, htmlToPlain(caption), extra);
    }
    // Не оставляем пользователя без ответа, если Telegram отклонил фото/подпись.
    return send(chatId, htmlToPlain(caption), extra);
  }
  const message = result.result;
  u.lastMsg = message.message_id;
  save();
  return message;
}

const SUCCESS = `<tg-emoji emoji-id="4956509460651575643">🔓</tg-emoji> <b>Доступ подтверждён. Капча успешно пройдена.</b>

<tg-emoji emoji-id="4956430738196007142">📌</tg-emoji> <b>Обязательно к прочтению:</b>
• Изучите <a href="${RULES_URL}">правила чата</a> перед первым сообщением
• За нарушение правил — варн, 5 варнов — мут навсегда

<tg-emoji emoji-id="4956258230834562955">🔄</tg-emoji> Чтобы пройти капчу ещё раз, отправьте /start`;
const NOKB = { reply_markup: { remove_keyboard: true } };

const OP = () => (db._settings ||= { channels: [], lastBroadcast: null });
// Состояние действий админ-панели (доступно только владельцу).
let adminAction = null;
let pendingBroadcast = null;
const isAdmin = id => !!ADMIN_ID && String(id) === String(ADMIN_ID);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function normalizeChannel(s) {
  s = String(s || '').trim();
  const m = s.match(/(?:https?:\/\/)?t\.me\/([A-Za-z0-9_]{5,})(?:\/)?$/i);
  if (m) return '@' + m[1];
  if (/^@[A-Za-z0-9_]{5,}$/.test(s) || /^-100\d+$/.test(s)) return s;
  return null;
}
async function getMembership(userId, channel) {
  const member = await tg('getChatMember', { chat_id: channel.id, user_id: userId });
  return !!member && ['creator', 'administrator', 'member'].includes(member.status);
}
async function checkSubscriptions(userId) {
  const channels = OP().channels;
  for (const channel of channels) {
    try { if (!await getMembership(userId, channel)) return false; }
    catch (e) { console.error('Проверка ОП:', channel.title, e.message); return false; }
  }
  return true;
}
function opKeyboard(channels) {
  const rows = channels.map(c => [{ text: `📢 ${c.title}`, url: c.url }]);
  rows.push([{ text: '🔄 Проверить подписку', callback_data: 'op_check' }]);
  return { inline_keyboard: rows };
}
async function showSubscriptionGate(chatId) {
  const channels = OP().channels;
  if (!channels.length) return false;
  await send(chatId, `${deco}\n<b>Для продолжения подпишитесь на все каналы:</b>\n\nПосле подписки нажмите «Проверить подписку».`, {
    reply_markup: opKeyboard(channels)
  });
  return true;
}
async function showAdminMenu(chatId) {
  await send(chatId, `${deco}\n<b>⚙️ Панель управления</b>\nВыберите раздел:`, {
    reply_markup: { inline_keyboard: [
      [{ text: '📢 ОП — каналы', callback_data: 'admin_op' }],
      [{ text: '📣 Рассылка', callback_data: 'admin_broadcast' }],
      [{ text: '📊 Статистика', callback_data: 'admin_stats' }]
    ] }
  });
}
async function showOpAdmin(chatId) {
  const channels = OP().channels;
  const list = channels.length
    ? channels.map((c,i) => `${i+1}. ${esc(c.title)} — <code>${esc(c.username || c.id)}</code>`).join('\n')
    : 'Каналы пока не добавлены.';
  const rows = [
    [{ text: '➕ Добавить канал', callback_data: 'admin_op_add' }],
    ...channels.map((c,i) => [{ text: `🗑 Удалить: ${c.title}`, callback_data: `admin_op_del_${i}` }]),
    [{ text: '⬅️ В меню', callback_data: 'admin_home' }]
  ];
  await send(chatId, `${deco}\n<b>📢 Обязательная подписка</b>\n\n${list}\n\nБот должен быть администратором каждого канала, чтобы проверять подписку.`, {
    reply_markup: { inline_keyboard: rows }
  });
}
async function showBroadcastMenu(chatId) {
  await send(chatId, `${deco}\n<b>📣 Рассылка</b>\n\nОтправьте боту одним сообщением текст, фото или видео с подписью. Перед отправкой бот покажет подтверждение и число получателей.`, {
    reply_markup: { inline_keyboard: [
      [{ text: '✉️ Создать рассылку', callback_data: 'admin_broadcast_create' }],
      [{ text: '⬅️ В меню', callback_data: 'admin_home' }]
    ] }
  });
}
function getRecipients() {
  return Object.keys(db).filter(k => /^\d+$/.test(k) && k !== String(ADMIN_ID));
}
async function handleOpAdmin(m) {
  const chatId = m.chat.id, text = (m.text || '').trim();
  if (!isAdmin(m.from.id)) return false;

  if (/^\/admin(?:@\w+)?$/i.test(text)) {
    adminAction = null;
    await showAdminMenu(chatId);
    return true;
  }
  if (adminAction && String(chatId) === String(ADMIN_ID)) {
    if (/^\/cancel(?:@\w+)?$/i.test(text)) {
      adminAction = null;
      await send(chatId, 'Действие отменено.', { reply_markup: { inline_keyboard: [[{ text: '⬅️ В меню', callback_data: 'admin_home' }]] } });
      return true;
    }
    if (adminAction === 'add_channel') {
      const username = normalizeChannel(text);
      if (!username) {
        await send(chatId, 'Не удалось распознать канал. Отправьте @username или ссылку t.me/username. Для отмены — /cancel.');
        return true;
      }
      const info = await tg('getChat', { chat_id: username });
      if (!info) {
        await send(chatId, 'Не удалось найти канал. Проверьте username и добавьте бота администратором канала.');
        return true;
      }
      const id = String(info.id);
      if (OP().channels.some(c => c.id === id)) {
        adminAction = null;
        await send(chatId, 'Этот канал уже добавлен.');
        await showOpAdmin(chatId);
        return true;
      }
      const url = info.username ? `https://t.me/${info.username}` : '';
      if (!url) {
        await send(chatId, 'Для кнопки подписки нужен публичный канал с username.');
        return true;
      }
      OP().channels.push({ id, title: info.title || username, username: '@' + info.username, url });
      save();
      adminAction = null;
      await send(chatId, `✅ Канал <b>${esc(info.title || username)}</b> добавлен. Не забудьте выдать боту права администратора в канале.`);
      await showOpAdmin(chatId);
      return true;
    }
    if (adminAction === 'broadcast') {
      if (text.startsWith('/')) {
        await send(chatId, 'Отправьте текст, фото или видео для рассылки либо /cancel для отмены.');
        return true;
      }
      pendingBroadcast = { chatId, messageId: m.message_id };
      adminAction = null;
      const recipients = getRecipients();
      await send(chatId,
        `📣 <b>Подтверждение рассылки</b>\n\nПолучателей: <b>${recipients.length}</b>\nСообщение будет скопировано пользователям. Поддерживаются текст, фото и видео.\n\nНачать отправку?`,
        { reply_markup: { inline_keyboard: [[
          { text: '✅ Подтвердить и отправить', callback_data: 'broadcast_send' },
          { text: '✖️ Отмена', callback_data: 'broadcast_cancel' }
        ]] } });
      return 'keep';
    }
  }
  return false;
}
async function handleOpCallback(q) {
  if (!q || !q.data) return;
  const data = q.data;
  const ownerOnly = data.startsWith('admin_') || data.startsWith('broadcast_');
  if (ownerOnly && !isAdmin(q.from.id)) {
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Нет доступа.' });
    return;
  }
  if (data === 'admin_home') {
    adminAction = null;
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await showAdminMenu(q.from.id);
    return;
  }
  if (data === 'admin_op') {
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await showOpAdmin(q.from.id);
    return;
  }
  if (data === 'admin_op_add') {
    adminAction = 'add_channel';
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await send(q.from.id, 'Отправьте @username или ссылку t.me/username публичного канала. Для отмены — /cancel.', NOKB);
    return;
  }
  if (data.startsWith('admin_op_del_')) {
    const index = Number(data.slice('admin_op_del_'.length));
    if (!Number.isInteger(index) || index < 0 || index >= OP().channels.length) {
      await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Канал уже удалён или не найден.' });
      await showOpAdmin(q.from.id);
      return;
    }
    const removed = OP().channels.splice(index, 1)[0];
    save();
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Канал удалён.' });
    await send(q.from.id, `🗑 Канал ${esc(removed.title)} удалён.`);
    await showOpAdmin(q.from.id);
    return;
  }
  if (data === 'admin_broadcast') {
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await showBroadcastMenu(q.from.id);
    return;
  }
  if (data === 'admin_broadcast_create') {
    adminAction = 'broadcast';
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await send(q.from.id, 'Отправьте одним сообщением текст, фото или видео для рассылки. Для отмены — /cancel.', NOKB);
    return;
  }
  if (data === 'admin_stats') {
    const s = OP().lastBroadcast;
    const report = s
      ? `Последняя рассылка:\n📅 ${esc(s.date)}\n👥 Получателей: ${s.total}\n✅ Доставлено: ${s.sent}\n❌ Ошибок: ${s.failed}`
      : 'Рассылок пока не было.';
    await tg('answerCallbackQuery', { callback_query_id: q.id });
    await send(q.from.id, `📊 <b>Статистика</b>\n\nПользователей в базе: ${getRecipients().length}\n\n${report}`, {
      reply_markup: { inline_keyboard: [[{ text: '⬅️ В меню', callback_data: 'admin_home' }]] }
    });
    return;
  }
  if (data === 'broadcast_cancel') {
    const pending = pendingBroadcast; pendingBroadcast = null; adminAction = null;
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Рассылка отменена.' });
    if (pending) await tg('deleteMessage', { chat_id: pending.chatId, message_id: pending.messageId });
    await send(q.from.id, 'Рассылка отменена.', { reply_markup: { inline_keyboard: [[{ text: '⬅️ В меню', callback_data: 'admin_home' }]] } });
    return;
  }
  if (data === 'broadcast_send') {
    const pending = pendingBroadcast;
    if (!pending) {
      await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Нет сообщения для рассылки.' });
      return;
    }
    pendingBroadcast = null;
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Рассылка запущена.' });
    const recipients = getRecipients();
    let sent = 0, failed = 0;
    for (const recipient of recipients) {
      try {
        const copied = await tg('copyMessage', {
          chat_id: Number(recipient), from_chat_id: pending.chatId, message_id: pending.messageId
        });
        if (copied) sent++; else failed++;
      } catch (e) { failed++; console.error('Broadcast:', recipient, e.message); }
      await new Promise(resolve => setTimeout(resolve, 45));
    }
    await tg('deleteMessage', { chat_id: pending.chatId, message_id: pending.messageId });
    OP().lastBroadcast = { total: recipients.length, sent, failed, date: new Date().toLocaleString('ru-RU') };
    save();
    await send(q.from.id,
      `📊 <b>Рассылка завершена</b>\n\n👥 Получателей: ${recipients.length}\n✅ Доставлено: ${sent}\n❌ Ошибок: ${failed}`, {
        reply_markup: { inline_keyboard: [[{ text: '⬅️ В меню', callback_data: 'admin_home' }]] }
      });
    return;
  }
  if (data !== 'op_check') return;
  await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Проверяю подписки…' });
  const userId = q.from.id;
  if (await checkSubscriptions(userId)) {
    const u = U(userId); u.opPassed = true; save();
    await send(userId, `${deco}\n✅ <b>Подписка подтверждена!</b>\nТеперь можете пройти капчу.`, {
      reply_markup: { keyboard: [[{ text: '🛡 Пройти капчу', web_app: { url: WEBAPP_URL } }]], resize_keyboard: true, is_persistent: true }
    });
  } else {
    await showSubscriptionGate(userId);
  }
}

async function onStart(chatId) {
  const u = U(chatId);
  if (OP().channels.length && !(await checkSubscriptions(chatId))) { u.opPassed = false; save(); return showSubscriptionGate(chatId); }
  u.opPassed = true; save();
  // Повторный /start после успешной проверки запускает капчу заново.
  if (u.verified) { u.verified = false; u.blockedUntil = 0; save(); }
  if (u.blockedUntil > Date.now()) {
    const min = Math.ceil((u.blockedUntil - Date.now()) / 60000);
    return send(chatId, `⏳ Капча не пройдена. Попробуйте снова через ${min} мин — /start`, NOKB);
  }
  return sendPhoto(chatId, path.join(__dirname, 'captcha-banner.webp'),
    `<tg-emoji emoji-id="4958783276467619799">👋</tg-emoji> <b>Привет</b>

<blockquote>Пройди капчу для попадания в <tg-emoji emoji-id="4956498474125233215">⚡</tg-emoji>W<b>ELLCOM | CHAT</b></blockquote>`, {
      reply_markup: { keyboard: [[{ text: 'Пройти капчу', web_app: { url: WEBAPP_URL } }]], resize_keyboard: true, is_persistent: true }
    });
}

async function onResult(userId, ok, token) {
  const u = U(userId);
  if (OP().channels.length && !(await checkSubscriptions(userId))) { u.opPassed = false; save(); await showSubscriptionGate(userId); return { ok: false, status: 'subscription_required' }; }
  // Если проверка уже прошла, но уведомление не доставилось, повторяем отправку.
  if (u.verified) {
    if (!u.successNotified) {
      await send(userId, SUCCESS, { reply_markup: { inline_keyboard: [[{ text: 'Вступить в чат', url: CHAT_URL }]] } });
      u.successNotified = true; save();
    }
    return { ok: true, status: 'verified' };
  }
  if (u.blockedUntil > Date.now()) return { ok: false, status: 'blocked', until: u.blockedUntil };
  if (ok && TURNSTILE_SECRET) {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: TURNSTILE_SECRET, response: token || '' })
    }).then(r => r.json()).catch(() => ({}));
    ok = !!r.success;
  }
  if (ok) {
    u.verified = true; save();
    await send(userId, SUCCESS, { reply_markup: { inline_keyboard: [[{ text: 'Вступить в чат', url: CHAT_URL }]] } });
    u.successNotified = true; save();
    return { ok: true, status: 'verified' };
  }
  u.blockedUntil = Date.now() + RETRY_MS; save();
  await send(userId, `❌ Капча не пройдена. Попробуйте снова через ${RETRY_MS / 60000} мин — /start`, NOKB);
  return { ok: false, status: 'blocked', until: u.blockedUntil };
}

function checkInitData(initData) {
  const p = new URLSearchParams(initData || ''), hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  if (crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}

(async function captchaPoll(offset = 0) {
  await tg('deleteWebhook', {});
  console.log('Капча-бот запущен');
  for (;;) {
    try {
      const ups = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] }) || [];
      for (const up of ups) {
        offset = up.update_id + 1;
        if (up.callback_query) { await handleOpCallback(up.callback_query); continue; }
        const m = up.message;
        if (!m || m.chat.type !== 'private') continue;
        const adminHandled = await handleOpAdmin(m);
        if (adminHandled) continue;
        if (m.web_app_data) {
          try {
            const d = JSON.parse(m.web_app_data.data);
            console.log('WebApp result received:', JSON.stringify({ userId: m.from.id, keys: Object.keys(d || {}) }));
            const passed = d.passed ?? d.success ?? d.verified ?? d.ok ?? false;
            await onResult(m.from.id, passed === true || passed === 1 || passed === 'true', d.token || d.turnstileToken || '');
          } catch (e) {
            console.error('Ошибка обработки результата капчи:', e.stack || e.message);
            try { await send(m.chat.id, 'Не удалось обработать результат капчи. Отправьте /start и попробуйте ещё раз.'); }
            catch (sendError) { console.error('Не удалось отправить сообщение об ошибке:', sendError.message); }
          }
        } else if (/^\/start(?:@\w+)?(?:\s|$)/i.test(m.text || '')) {
          await onStart(m.chat.id);
        }
        // Входящие сообщения пользователей не удаляем: иначе бот выглядит так,
        // будто он молча стирает всё подряд. Обрабатываем только /start и WebApp.
      }
    } catch (e) { console.error('Captcha polling:', e.message); await new Promise(r => setTimeout(r, 3000)); }
  }
})();

// --- бот поддержки с тикетами (запускается, если задан SUPPORT_BOT_TOKEN) ---
if (SUPPORT_BOT_TOKEN && ADMIN_ID) {
  const supportDbFile = path.join(__dirname, 'support-data.json');
  let supportDb = fs.existsSync(supportDbFile)
    ? JSON.parse(fs.readFileSync(supportDbFile, 'utf8'))
    : { nextId: 1, tickets: {}, activeByUser: {} };
  const saveSupport = () => fs.writeFileSync(supportDbFile, JSON.stringify(supportDb, null, 2));
  const support = (method, body) => api(SUPPORT_BOT_TOKEN, method, body);
  const adminId = String(ADMIN_ID);

  async function supportSend(chatId, text, extra = {}) {
    return support('sendMessage', {
      chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra
    });
  }
  async function createTicket(user) {
    const id = String(supportDb.nextId++);
    supportDb.tickets[id] = {
      userId: user.id, username: user.username || '', firstName: user.first_name || '',
      status: 'open', createdAt: new Date().toISOString()
    };
    supportDb.activeByUser[String(user.id)] = id;
    saveSupport();
    await supportSend(user.id,
      `${deco}\n<b>Тикет #${id} создан.</b>\n\nОпишите вашу проблему одним или несколькими сообщениями. Поддержка ответит здесь.\n\nДля закрытия тикета отправьте /close.`);
    await supportSend(adminId,
      `${deco}\n<b>Новый тикет #${id}</b>\nПользователь: ${escapeHtml(user.first_name || 'Без имени')} (@${escapeHtml(user.username || 'нет')})\nID: <code>${user.id}</code>\n\nОтвет: <code>/reply ${id} текст</code>\nЗакрыть: <code>/close ${id}</code>`);
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  async function closeTicket(id, notify = true) {
    const t = supportDb.tickets[id];
    if (!t || t.status !== 'open') return false;
    t.status = 'closed';
    if (supportDb.activeByUser[String(t.userId)] === id) delete supportDb.activeByUser[String(t.userId)];
    saveSupport();
    if (notify) await supportSend(t.userId, `🔒 Тикет #${id} закрыт. Чтобы обратиться снова, отправьте /start.`);
    await supportSend(adminId, `Тикет #${id} закрыт.`);
    return true;
  }
  async function supportMessage(m) {
    if (!m || !m.chat || m.chat.type !== 'private' || !m.from) return;
    const chatId = String(m.chat.id), text = (m.text || m.caption || '').trim();
    if (chatId === adminId) {
      const reply = text.match(/^\/reply\s+(\d+)\s+([\s\S]+)/i);
      const close = text.match(/^\/close\s+(\d+)/i);
      if (reply) {
        const t = supportDb.tickets[reply[1]];
        if (!t || t.status !== 'open') return supportSend(adminId, 'Открытый тикет с таким номером не найден.');
        await supportSend(t.userId, `${deco}\n<b>Ответ поддержки · тикет #${reply[1]}</b>\n\n${escapeHtml(reply[2])}`);
        return supportSend(adminId, `Ответ отправлен в тикет #${reply[1]}.`);
      }
      if (close) return (await closeTicket(close[1])) || supportSend(adminId, 'Открытый тикет не найден.');
      return supportSend(adminId, 'Команды администратора:\n/reply НОМЕР текст — ответить\n/close НОМЕР — закрыть тикет');
    }
    if (text === '/start' || text === '/new') {
      const active = supportDb.activeByUser[chatId];
      if (active && supportDb.tickets[active]?.status === 'open') {
        return supportSend(chatId, `У вас уже есть открытый тикет #${active}. Напишите сюда сообщение, и оно попадёт поддержке.\n\n/close — закрыть тикет`);
      }
      return supportSend(chatId, `${deco}\n<b>Поддержка</b>\n\nНажмите «Создать тикет», чтобы связаться с администратором.`, {
        reply_markup: { keyboard: [[{ text: '🎫 Создать тикет' }]], resize_keyboard: true, one_time_keyboard: true }
      });
    }
    if (text === '/close') {
      const active = supportDb.activeByUser[chatId];
      if (!active) return supportSend(chatId, 'У вас нет открытого тикета.');
      return (await closeTicket(active)) || supportSend(chatId, 'Тикет уже закрыт.');
    }
    if (text === '🎫 Создать тикет') return createTicket(m.from);
    const active = supportDb.activeByUser[chatId], ticket = active && supportDb.tickets[active];
    if (!ticket || ticket.status !== 'open') {
      return supportSend(chatId, 'Сначала создайте тикет командой /start.');
    }
    const body = text ? escapeHtml(text) : '[Пользователь отправил вложение или файл]';
    await supportSend(adminId,
      `<b>Сообщение · тикет #${active}</b>\nОт: ${escapeHtml(ticket.firstName || 'Пользователь')} (ID <code>${ticket.userId}</code>)\n\n${body}\n\nОтвет: <code>/reply ${active} текст</code>`);
    // Пересылаем вложения администратору, если они есть.
    if (!text && m.message_id) await support('forwardMessage', {
      chat_id: adminId, from_chat_id: m.chat.id, message_id: m.message_id
    });
    await supportSend(chatId, 'Сообщение передано поддержке.');
  }

  (async function supportPoll(offset = 0) {
    await support('deleteWebhook', {});
    console.log('Бот поддержки запущен');
    for (;;) {
      try {
        const updates = await support('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] }) || [];
        for (const up of updates) {
          offset = up.update_id + 1;
          try { await supportMessage(up.message); } catch (e) { console.error('Support message:', e.message); }
        }
      } catch (e) { console.error('Support polling:', e.message); await new Promise(r => setTimeout(r, 3000)); }
    }
  })();
}
