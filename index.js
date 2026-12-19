
import 'dotenv/config';

import express from 'express';
import { Telegraf, Markup } from 'telegraf';
import { GoogleGenAI } from '@google/genai';
import pg from 'pg';

// ==========================================
// NOVA AI 3.3
// ==========================================

const { Pool } = pg;

const PORT = Number(process.env.PORT || 10000);
const MODEL = 'gemini-3.5-flash-lite';

const OWNER_ID = String(process.env.OWNER_ID || '6549685637');
const ADMIN_ID = String(process.env.ADMIN_ID || '');
const ADMIN_USERNAME = 'n0va_edits_zx';

if (!process.env.BOT_TOKEN) {
  throw new Error('BOT_TOKEN не указан!');
}

if (!process.env.GEMINI_API_KEY) {
  throw new Error('GEMINI_API_KEY не указан!');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL не указан!');
}

const bot = new Telegraf(process.env.BOT_TOKEN);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  max: 10,
  ssl: process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false }
});

const app = express();
app.use(express.json());

let botStarted = false;
let databaseReady = false;
let server;
let shuttingDown = false;

const activeUsers = new Set();

// ==========================================
// HELPERS
// ==========================================

const sleep = (ms) =>
  new Promise(resolve => setTimeout(resolve, ms));

function getErrorCode(error) {
  return (
    error?.response?.error_code ||
    error?.response?.status ||
    error?.status ||
    error?.code ||
    null
  );
}

function isRetryableTelegramError(error) {
  const code = getErrorCode(error);
  const message = String(error?.message || '').toLowerCase();

  return (
    code === 429 ||
    (typeof code === 'number' && code >= 500) ||
    message.includes('econnreset') ||
    message.includes('etimedout') ||
    message.includes('eai_again') ||
    message.includes('network')
  );
}

function splitMessage(text, maxLength = 3900) {
  const chunks = [];

  let remaining = String(text);

  while (remaining.length > maxLength) {
    let splitAt = remaining.lastIndexOf('\n', maxLength);

    if (splitAt < maxLength * 0.5) {
      splitAt = remaining.lastIndexOf(' ', maxLength);
    }

    if (splitAt < maxLength * 0.5) {
      splitAt = maxLength;
    }

    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }

  if (remaining.length) {
    chunks.push(remaining);
  }

  return chunks.length ? chunks : ['Пустой ответ.'];
}

// ==========================================
// TELEGRAM SEND WITH RETRIES
// ==========================================

async function safeReply(ctx, message, extra = {}) {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await ctx.reply(message, extra);

      console.log(
        '✅ TELEGRAM MESSAGE DELIVERED:',
        ctx.from?.id,
        'ATTEMPT:',
        attempt
      );

      return true;

    } catch (error) {
      console.error(
        '❌ TELEGRAM SEND ERROR:',
        ctx.from?.id,
        'ATTEMPT:',
        attempt,
        error.message
      );

      if (
        attempt === maxAttempts ||
        !isRetryableTelegramError(error)
      ) {
        throw error;
      }

      const retryAfter =
        error?.response?.parameters?.retry_after;

      const delay = retryAfter
        ? Number(retryAfter) * 1000 + 1000
        : attempt * 2000;

      await sleep(delay);
    }
  }

  return false;
}

async function safeSendLong(ctx, answer) {
  const chunks = splitMessage(answer);

  console.log(
    '📤 TELEGRAM SEND START:',
    ctx.from?.id,
    'CHUNKS:',
    chunks.length
  );

  for (let i = 0; i < chunks.length; i++) {
    const extra = i === chunks.length - 1
      ? mainMenu()
      : {};

    await safeReply(ctx, chunks[i], extra);
  }
}

// ==========================================
// DATABASE
// ==========================================

pool.on('error', (error) => {
  console.error('❌ DATABASE POOL ERROR:', error);
});

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'model')),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS chat_messages_user_id_idx
    ON chat_messages (user_id, id);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_profiles (
      user_id TEXT PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      last_name TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  databaseReady = true;

  console.log('✅ PostgreSQL подключён!');
}

async function saveProfile(user) {
  if (!user || !databaseReady) return;

  await pool.query(
    `INSERT INTO user_profiles
      (user_id, username, first_name, last_name)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id)
     DO UPDATE SET
       username = EXCLUDED.username,
       first_name = EXCLUDED.first_name,
       last_name = EXCLUDED.last_name,
       updated_at = NOW()`,
    [
      String(user.id),
      user.username || null,
      user.first_name || null,
      user.last_name || null
    ]
  );
}

async function saveConversation(userId, userText, answer) {
  if (!databaseReady) {
    console.error('⚠️ DATABASE NOT READY: HISTORY NOT SAVED');
    return false;
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO chat_messages (user_id, role, content)
       VALUES ($1, 'user', $2)`,
      [String(userId), userText]
    );

    await client.query(
      `INSERT INTO chat_messages (user_id, role, content)
       VALUES ($1, 'model', $2)`,
      [String(userId), answer]
    );

    await client.query('COMMIT');

    return true;

  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});

    console.error('❌ SAVE CONVERSATION ERROR:', error);

    return false;

  } finally {
    client.release();
  }
}

async function getHistory(userId, limit = 12) {
  if (!databaseReady) return [];

  const result = await pool.query(
    `SELECT role, content
     FROM chat_messages
     WHERE user_id = $1
     ORDER BY id DESC
     LIMIT $2`,
    [String(userId), limit]
  );

  return result.rows.reverse();
}

// ==========================================
// ROLES
// ==========================================

function isOwner(ctx) {
  return String(ctx.from?.id) === OWNER_ID;
}

function isAdmin(ctx) {
  const username = ctx.from?.username?.toLowerCase();

  return (
    isOwner(ctx) ||
    (ADMIN_ID && String(ctx.from?.id) === ADMIN_ID) ||
    username === ADMIN_USERNAME
  );
}

// ==========================================
// MENUS
// ==========================================

function mainMenu() {
  return Markup.keyboard([
    ['🤖 Начать общение'],
    ['👤 Мой профиль', '📚 История'],
    ['ℹ️ О NOVA AI', '⚙️ Настройки']
  ]).resize();
}

function adminMenu(owner) {
  const buttons = [
    [
      Markup.button.callback(
        '📊 Статус системы',
        'admin:status'
      )
    ],
    [
      Markup.button.callback(
        'ℹ️ Информация',
        'admin:info'
      )
    ]
  ];

  if (owner) {
    buttons.push([
      Markup.button.callback(
        '💬 Просмотр чатов',
        'admin:chats'
      )
    ]);
  }

  buttons.push([
    Markup.button.callback(
      '🔄 Обновить',
      'admin:refresh'
    ),
    Markup.button.callback(
      '❌ Закрыть',
      'admin:close'
    )
  ]);

  return Markup.inlineKeyboard(buttons);
}

// ==========================================
// START
// ==========================================

bot.start(async (ctx) => {
  try {
    await saveProfile(ctx.from).catch(error => {
      console.error('START PROFILE ERROR:', error);
    });

    await safeReply(
      ctx,
      `👋 Привет, ${ctx.from.first_name}!

Я — NOVA AI, твой искусственный интеллект.

🤖 Задавай мне любые вопросы.
📚 Я сохраняю историю переписки.
⚙️ Используй меню для управления.

🔒 Владелец может просматривать историю чатов.`,
      mainMenu()
    );

    console.log('✅ START:', ctx.from.id);

  } catch (error) {
    console.error('/start ERROR:', error);
  }
});

// ==========================================
// MY ID
// ==========================================

bot.command('myid', async (ctx) => {
  const user = ctx.from;

  await safeReply(
    ctx,
    `👤 ИНФОРМАЦИЯ О ПОЛЬЗОВАТЕЛЕ

🆔 Telegram ID: ${user.id}
📛 Username: ${user.username ? '@' + user.username : 'Не указан'}
👤 Имя: ${user.first_name || 'Не указано'}
📋 Фамилия: ${user.last_name || 'Не указана'}`
  );
});

// ==========================================
// CLEAR HISTORY
// ==========================================

bot.command('clear', async (ctx) => {
  try {
    if (!databaseReady) {
      return safeReply(ctx, '❌ База данных пока недоступна.');
    }

    await pool.query(
      'DELETE FROM chat_messages WHERE user_id = $1',
      [String(ctx.from.id)]
    );

    await safeReply(ctx, '🗑 История переписки очищена!');

  } catch (error) {
    console.error('/clear ERROR:', error);
    await safeReply(ctx, '❌ Ошибка очистки истории.').catch(() => {});
  }
});

// ==========================================
// HISTORY
// ==========================================

async function sendHistory(ctx, limit = 10) {
  const history = await getHistory(ctx.from.id, limit);

  if (!history.length) {
    return safeReply(ctx, '📚 История пока пуста.');
  }

  let result = '📚 ПОСЛЕДНИЕ СООБЩЕНИЯ\n\n';

  for (const message of history) {
    const role = message.role === 'user'
      ? '👤 Ты'
      : '🤖 NOVA AI';

    result += `${role}:\n${message.content.slice(0, 350)}\n\n`;
  }

  const chunks = splitMessage(result, 3900);

  for (const chunk of chunks) {
    await safeReply(ctx, chunk);
  }
}

bot.command('history', async (ctx) => {
  try {
    await sendHistory(ctx);

  } catch (error) {
    console.error('/history ERROR:', error);
    await safeReply(ctx, '❌ Ошибка загрузки истории.').catch(() => {});
  }
});

// ==========================================
// ADMIN PANEL
// ==========================================

bot.command('admin', async (ctx) => {
  if (!isAdmin(ctx)) {
    return safeReply(ctx, '⛔ Доступ запрещён.');
  }

  const owner = isOwner(ctx);

  await safeReply(
    ctx,
    `🛡 NOVA AI — АДМИН-ПАНЕЛЬ

👤 Пользователь: ${ctx.from.first_name}
🎖 Моя роль: ${owner ? 'Владелец' : 'Администратор'}

${owner
  ? 'Полный доступ к панели и просмотру чатов.'
  : 'Доступ к административной информации.'}`,
    adminMenu(owner)
  );
});

// ==========================================
// ADMIN STATUS
// ==========================================

async function showStatus(ctx) {
  const messages = await pool.query(
    'SELECT COUNT(*) AS count FROM chat_messages'
  );

  const users = await pool.query(
    'SELECT COUNT(*) AS count FROM user_profiles'
  );

  await safeReply(
    ctx,
    `📊 СТАТУС NOVA AI

🟢 Бот: ${botStarted ? 'Работает' : 'Запускается'}
🗄 База данных: ${databaseReady ? 'Подключена' : 'Недоступна'}
🤖 Модель: ${MODEL}
👥 Пользователей: ${users.rows[0].count}
💬 Сообщений: ${messages.rows[0].count}
⚙️ Активных запросов: ${activeUsers.size}`
  );
}

bot.action('admin:status', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    await showStatus(ctx);
  } catch (error) {
    console.error('ADMIN STATUS:', error);
    await safeReply(ctx, '❌ Ошибка получения статуса.').catch(() => {});
  }
});

// ==========================================
// ADMIN INFO
// ==========================================

bot.action('admin:info', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  await safeReply(
    ctx,
    `ℹ️ ИНФОРМАЦИЯ О NOVA AI

Версия: 3.3.0
Разработчик: NOVA
AI: Google Gemini
База данных: PostgreSQL
Платформа: Render

🔒 Просмотр чужих чатов доступен только владельцу.`
  );
});

// ==========================================
// OWNER: VIEW CHATS
// ==========================================

bot.action('admin:chats', async (ctx) => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery('Только владелец!', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    const result = await pool.query(`
      SELECT
        p.user_id,
        p.username,
        p.first_name,
        COUNT(m.id) AS messages
      FROM user_profiles p
      LEFT JOIN chat_messages m ON m.user_id = p.user_id
      GROUP BY p.user_id, p.username, p.first_name
      ORDER BY MAX(p.updated_at) DESC
      LIMIT 20
    `);

    if (!result.rows.length) {
      return safeReply(ctx, '💬 Пока нет пользователей.');
    }

    const buttons = result.rows.map(user => {
      const name = user.username
        ? '@' + user.username
        : user.first_name || user.user_id;

      return [
        Markup.button.callback(
          `👤 ${name} (${user.messages})`,
          `admin:user:${user.user_id}`
        )
      ];
    });

    await safeReply(
      ctx,
      '💬 ПОЛЬЗОВАТЕЛИ NOVA AI\n\nВыбери пользователя:',
      Markup.inlineKeyboard(buttons)
    );

  } catch (error) {
    console.error('ADMIN CHATS:', error);
    await safeReply(ctx, '❌ Ошибка загрузки пользователей.').catch(() => {});
  }
});

// ==========================================
// OWNER: OPEN USER CHAT
// ==========================================

bot.action(/^admin:user:(\d+)$/, async (ctx) => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery('Только владелец!', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    const userId = ctx.match[1];

    const profile = await pool.query(
      'SELECT * FROM user_profiles WHERE user_id = $1',
      [userId]
    );

    const history = await pool.query(
      `SELECT role, content
       FROM chat_messages
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 8`,
      [userId]
    );

    const user = profile.rows[0];

    let result =
      `💬 ПЕРЕПИСКА ПОЛЬЗОВАТЕЛЯ

🆔 ID: ${userId}
`;

    if (user) {
      result += `📛 Username: ${user.username ? '@' + user.username : 'Не указан'}\n`;
      result += `👤 Имя: ${user.first_name || 'Не указано'}\n`;
    }

    result += '\n━━━━━━━━━━━━━━\n\n';

    if (!history.rows.length) {
      result += 'История сообщений пуста.';
    } else {
      for (const message of history.rows.reverse()) {
        const role = message.role === 'user'
          ? '👤 Пользователь'
          : '🤖 NOVA AI';

        result += `${role}:\n${message.content.slice(0, 350)}\n\n`;
      }
    }

    const chunks = splitMessage(result, 3900);

    for (const chunk of chunks) {
      await safeReply(ctx, chunk);
    }

  } catch (error) {
    console.error('OPEN USER CHAT:', error);
    await safeReply(ctx, '❌ Не удалось открыть переписку.').catch(() => {});
  }
});

// ==========================================
// ADMIN REFRESH / CLOSE
// ==========================================

bot.action('admin:refresh', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery('Обновлено!');

  try {
    await showStatus(ctx);
  } catch (error) {
    console.error('REFRESH:', error);
  }
});

bot.action('admin:close', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery('Панель закрыта');

  try {
    await ctx.deleteMessage();
  } catch (error) {
    console.error('CLOSE PANEL:', error);
  }
});

// ==========================================
// PROFILE
// ==========================================

bot.hears('👤 Мой профиль', async (ctx) => {
  try {
    await saveProfile(ctx.from);

    await safeReply(
      ctx,
      `👤 МОЙ ПРОФИЛЬ

🆔 ID: ${ctx.from.id}
📛 Username: ${ctx.from.username ? '@' + ctx.from.username : 'Не указан'}
👤 Имя: ${ctx.from.first_name || 'Не указано'}`
    );

  } catch (error) {
    console.error('PROFILE:', error);
    await safeReply(ctx, '❌ Ошибка загрузки профиля.').catch(() => {});
  }
});

// ==========================================
// HISTORY BUTTON
// ==========================================

bot.hears('📚 История', async (ctx) => {
  try {
    await sendHistory(ctx);

  } catch (error) {
    console.error('HISTORY BUTTON:', error);
    await safeReply(ctx, '❌ Ошибка загрузки истории.').catch(() => {});
  }
});

// ==========================================
// ABOUT
// ==========================================

bot.hears('ℹ️ О NOVA AI', async (ctx) => {
  await safeReply(
    ctx,
    `🤖 NOVA AI

Умный Telegram-бот на базе Google Gemini.

Возможности:
• Ответы на вопросы
• Помощь с текстами
• Объяснение сложных тем
• История переписки
• Персональный профиль`
  );
});

// ==========================================
// SETTINGS
// ==========================================

bot.hears('⚙️ Настройки', async (ctx) => {
  await safeReply(
    ctx,
    `⚙️ НАСТРОЙКИ

🗑 Очистить историю: /clear
🆔 Мой ID: /myid
📚 История: /history`
  );
});

// ==========================================
// START CHAT
// ==========================================

bot.hears('🤖 Начать общение', async (ctx) => {
  await safeReply(ctx, '🤖 Напиши мне свой вопрос!');
});

// ==========================================
// GEMINI CHAT
// ==========================================

bot.on('text', async (ctx) => {
  const userText = ctx.message.text;
  const userId = String(ctx.from.id);

  if (userText.startsWith('/')) return;

  const menuButtons = [
    '🤖 Начать общение',
    '👤 Мой профиль',
    '📚 История',
    'ℹ️ О NOVA AI',
    '⚙️ Настройки'
  ];

  if (menuButtons.includes(userText)) return;

  if (activeUsers.has(userId)) {
    return safeReply(
      ctx,
      '⏳ Подожди, я ещё обрабатываю твой предыдущий запрос.'
    ).catch(error => {
      console.error('BUSY REPLY ERROR:', error);
    });
  }

  activeUsers.add(userId);

  console.log('🤖 GEMINI REQUEST:', userId);

  try {
    await ctx.sendChatAction('typing').catch(error => {
      console.error('TYPING ERROR:', error.message);
    });

    // Профиль не должен блокировать работу ИИ
    await saveProfile(ctx.from).catch(error => {
      console.error('PROFILE SAVE ERROR:', error);
    });

    // Получаем историю
    let history = [];

    try {
      history = await getHistory(userId, 12);
    } catch (error) {
      console.error('HISTORY LOAD ERROR:', error);
      console.log('⚠️ CONTINUING WITHOUT HISTORY');
    }

    // Подготавливаем историю Gemini
    const contents = history
      .filter(message =>
        ['user', 'model'].includes(message.role) &&
        typeof message.content === 'string'
      )
      .map(message => ({
        role: message.role,
        parts: [{ text: message.content }]
      }));

    contents.push({
      role: 'user',
      parts: [{ text: userText }]
    });

    console.log('🤖 GEMINI MODEL:', MODEL);

    // Запрос Gemini
    const response = await ai.models.generateContent({
      model: MODEL,
      contents,
      config: {
        systemInstruction:
          'Ты NOVA AI — полезный, дружелюбный и грамотный искусственный интеллект. ' +
          'Отвечай на русском языке, если пользователь пишет по-русски. ' +
          'Отвечай понятно, подробно и по существу.'
      }
    });

    const answer = response.text?.trim();

    if (!answer) {
      throw new Error('Gemini вернул пустой ответ.');
    }

    console.log('✅ GEMINI RESPONSE:', userId);
    console.log('📏 ANSWER LENGTH:', answer.length);

    // Сохраняем историю, но ошибка БД не блокирует ответ
    const saved = await saveConversation(
      userId,
      userText,
      answer
    );

    console.log(
      saved
        ? '✅ HISTORY SAVED: ' + userId
        : '⚠️ HISTORY NOT SAVED: ' + userId
    );

    // Отправляем пользователю
    await safeSendLong(ctx, answer);

    console.log('🎉 REQUEST COMPLETED:', userId);

  } catch (error) {
    console.error('❌ MESSAGE PROCESSING ERROR');
    console.error('USER:', userId);
    console.error('MESSAGE:', error.message);
    console.error('STATUS:', error.status);
    console.error('CODE:', error.code);
    console.error('FULL ERROR:', error);

    const errorText = String(error.message || '').toLowerCase();

    let errorMessage =
      '❌ NOVA AI временно не может ответить. Попробуй позже.';

    if (
      errorText.includes('api key') ||
      errorText.includes('permission') ||
      errorText.includes('unauthorized') ||
      errorText.includes('api_key_invalid')
    ) {
      errorMessage =
        '❌ Ошибка доступа к Gemini API. Проверь GEMINI_API_KEY.';

    } else if (
      errorText.includes('quota') ||
      errorText.includes('429') ||
      error.status === 429
    ) {
      errorMessage =
        '⏳ Лимит запросов Gemini исчерпан. Попробуй позже.';

    } else if (
      errorText.includes('not found') ||
      errorText.includes('not supported') ||
      errorText.includes('model')
    ) {
      errorMessage =
        '❌ Gemini не принял запрос. Проверь название модели и доступ API.';

    } else if (
      error.status === 503 ||
      errorText.includes('unavailable')
    ) {
      errorMessage =
        '⏳ Сервер Gemini временно недоступен. Попробуй позже.';
    }

    try {
      await safeReply(ctx, errorMessage);
    } catch (replyError) {
      console.error(
        '❌ FINAL TELEGRAM ERROR:',
        replyError
      );
    }

  } finally {
    activeUsers.delete(userId);

    console.log('🔓 USER UNLOCKED:', userId);
  }
});

// ==========================================
// TELEGRAM ERROR HANDLER
// ==========================================

bot.catch((error, ctx) => {
  console.error(
    '❌ TELEGRAM HANDLER ERROR:',
    ctx.updateType,
    error
  );
});

// ==========================================
// EXPRESS
// ==========================================

app.get('/', (req, res) => {
  res.send('NOVA AI 3.3 is running!');
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    bot: 'NOVA AI',
    version: '3.3.0',
    model: MODEL,
    telegram: botStarted ? 'connected' : 'starting',
    database: databaseReady ? 'connected' : 'starting',
    activeRequests: activeUsers.size
  });
});

// ==========================================
// STARTUP
// ==========================================

async function start() {
  console.log('🚀 STARTING NOVA AI 3.3...');
  console.log('🤖 MODEL:', MODEL);
  console.log('👑 OWNER:', OWNER_ID);

  server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 HTTP SERVER: ${PORT}`);
  });

  try {
    await initDatabase();

    console.log('📡 CONNECTING TO TELEGRAM...');

    await bot.launch({
      dropPendingUpdates: false
    });

    botStarted = true;

    console.log('================================');
    console.log('✅ NOVA AI 3.3 SUCCESSFULLY STARTED');
    console.log('🤖 MODEL:', MODEL);
    console.log('👑 OWNER:', OWNER_ID);
    console.log('================================');

  } catch (error) {
    console.error('❌ STARTUP ERROR:', error);

    if (server) {
      server.close();
    }

    process.exit(1);
  }
}

// ==========================================
// SHUTDOWN
// ==========================================

async function shutdown(signal) {
  if (shuttingDown) return;

  shuttingDown = true;

  console.log(`🛑 RECEIVED ${signal}`);

  if (botStarted) {
    bot.stop(signal);
  }

  if (server) {
    await new Promise(resolve => {
      server.close(resolve);
    });
  }

  await pool.end().catch(error => {
    console.error('DATABASE SHUTDOWN ERROR:', error);
  });

  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', error => {
  console.error('❌ UNHANDLED REJECTION:', error);
});

process.on('uncaughtException', error => {
  console.error('❌ UNCAUGHT EXCEPTION:', error);
  process.exit(1);
});

// ==========================================
// RUN
// ==========================================

start();
