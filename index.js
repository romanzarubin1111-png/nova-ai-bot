
import 'dotenv/config';

import express from 'express';
import { Telegraf, Markup } from 'telegraf';
import { GoogleGenAI } from '@google/genai';
import pg from 'pg';

// ==========================================
// NOVA AI 3.2
// ==========================================

const { Pool } = pg;

const PORT = Number(process.env.PORT || 10000);

// Модель закреплена в коде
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

const activeUsers = new Set();

// ==========================================
// DIAGNOSTICS
// ==========================================

bot.use(async (ctx, next) => {
  console.log(
    '📩 TELEGRAM UPDATE:',
    ctx.updateType,
    'USER:',
    ctx.from?.id,
    'TEXT:',
    ctx.message?.text || ''
  );

  return next();
});

pool.on('error', (error) => {
  console.error('❌ DATABASE POOL ERROR:', error);
});

// ==========================================
// DATABASE
// ==========================================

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
  if (!user) return;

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

async function saveMessage(userId, role, content) {
  await pool.query(
    `INSERT INTO chat_messages (user_id, role, content)
     VALUES ($1, $2, $3)`,
    [String(userId), role, content]
  );
}

async function getHistory(userId, limit = 12) {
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
    await saveProfile(ctx.from);

    await ctx.reply(
      `👋 Привет, ${ctx.from.first_name}!\n\n` +
      `Я — NOVA AI, твой искусственный интеллект.\n\n` +
      `🤖 Задавай мне любые вопросы.\n` +
      `📚 Я сохраняю историю переписки.\n` +
      `⚙️ Используй меню для управления.\n\n` +
      `🔒 Владелец может просматривать историю чатов.`,
      mainMenu()
    );

    console.log('✅ START:', ctx.from.id);

  } catch (error) {
    console.error('/start ERROR:', error);
    await ctx.reply('❌ Ошибка запуска. Попробуй позже.');
  }
});

// ==========================================
// MY ID
// ==========================================

bot.command('myid', async (ctx) => {
  const user = ctx.from;

  await ctx.reply(
    `👤 ИНФОРМАЦИЯ О ПОЛЬЗОВАТЕЛЕ\n\n` +
    `🆔 Telegram ID: ${user.id}\n` +
    `📛 Username: ${user.username ? '@' + user.username : 'Не указан'}\n` +
    `👤 Имя: ${user.first_name || 'Не указано'}\n` +
    `📋 Фамилия: ${user.last_name || 'Не указана'}`
  );
});

// ==========================================
// CLEAR HISTORY
// ==========================================

bot.command('clear', async (ctx) => {
  try {
    await pool.query(
      'DELETE FROM chat_messages WHERE user_id = $1',
      [String(ctx.from.id)]
    );

    await ctx.reply('🗑 История переписки очищена!');

  } catch (error) {
    console.error('/clear ERROR:', error);
    await ctx.reply('❌ Ошибка очистки истории.');
  }
});

// ==========================================
// HISTORY
// ==========================================

bot.command('history', async (ctx) => {
  try {
    const history = await getHistory(ctx.from.id, 10);

    if (!history.length) {
      return ctx.reply('📚 История пока пуста.');
    }

    let result = '📚 ПОСЛЕДНИЕ СООБЩЕНИЯ\n\n';

    for (const message of history) {
      const role = message.role === 'user'
        ? '👤 Ты'
        : '🤖 NOVA AI';

      result += `${role}:\n${message.content.slice(0, 400)}\n\n`;
    }

    await ctx.reply(result.slice(0, 4000));

  } catch (error) {
    console.error('/history ERROR:', error);
    await ctx.reply('❌ Ошибка загрузки истории.');
  }
});

// ==========================================
// ADMIN PANEL
// ==========================================

bot.command('admin', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  const owner = isOwner(ctx);

  await ctx.reply(
    `🛡 NOVA AI — АДМИН-ПАНЕЛЬ\n\n` +
    `👤 Пользователь: ${ctx.from.first_name}\n` +
    `🎖 Моя роль: ${owner ? 'Владелец' : 'Администратор'}\n\n` +
    `${owner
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

  await ctx.reply(
    `📊 СТАТУС NOVA AI\n\n` +
    `🟢 Бот: ${botStarted ? 'Работает' : 'Запускается'}\n` +
    `🗄 База данных: ${databaseReady ? 'Подключена' : 'Недоступна'}\n` +
    `🤖 Модель: ${MODEL}\n` +
    `👥 Пользователей: ${users.rows[0].count}\n` +
    `💬 Сообщений: ${messages.rows[0].count}`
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
    await ctx.reply('❌ Ошибка получения статуса.');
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

  await ctx.reply(
    `ℹ️ ИНФОРМАЦИЯ О NOVA AI\n\n` +
    `Версия: 3.2.0\n` +
    `Разработчик: NOVA\n` +
    `AI: Google Gemini\n` +
    `База данных: PostgreSQL\n` +
    `Платформа: Render\n\n` +
    `🔒 Просмотр чужих чатов доступен только владельцу.`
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
      return ctx.reply('💬 Пока нет пользователей.');
    }

    const buttons = result.rows.map((user) => {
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

    await ctx.reply(
      '💬 ПОЛЬЗОВАТЕЛИ NOVA AI\n\nВыбери пользователя:',
      Markup.inlineKeyboard(buttons)
    );

  } catch (error) {
    console.error('ADMIN CHATS:', error);
    await ctx.reply('❌ Ошибка загрузки пользователей.');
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
      `💬 ПЕРЕПИСКА ПОЛЬЗОВАТЕЛЯ\n\n` +
      `🆔 ID: ${userId}\n`;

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

    await ctx.reply(result.slice(0, 4000));

  } catch (error) {
    console.error('OPEN USER CHAT:', error);
    await ctx.reply('❌ Не удалось открыть переписку.');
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

    await ctx.reply(
      `👤 МОЙ ПРОФИЛЬ\n\n` +
      `🆔 ID: ${ctx.from.id}\n` +
      `📛 Username: ${ctx.from.username ? '@' + ctx.from.username : 'Не указан'}\n` +
      `👤 Имя: ${ctx.from.first_name || 'Не указано'}`
    );

  } catch (error) {
    console.error('PROFILE:', error);
    await ctx.reply('❌ Ошибка загрузки профиля.');
  }
});

// ==========================================
// HISTORY BUTTON
// ==========================================

bot.hears('📚 История', async (ctx) => {
  try {
    const history = await getHistory(ctx.from.id, 10);

    if (!history.length) {
      return ctx.reply('📚 История пока пуста.');
    }

    let result = '📚 ТВОЯ ИСТОРИЯ\n\n';

    for (const message of history) {
      const role = message.role === 'user'
        ? '👤 Ты'
        : '🤖 NOVA AI';

      result += `${role}:\n${message.content.slice(0, 350)}\n\n`;
    }

    await ctx.reply(result.slice(0, 4000));

  } catch (error) {
    console.error('HISTORY BUTTON:', error);
    await ctx.reply('❌ Ошибка загрузки истории.');
  }
});

// ==========================================
// ABOUT
// ==========================================

bot.hears('ℹ️ О NOVA AI', async (ctx) => {
  await ctx.reply(
    `🤖 NOVA AI\n\n` +
    `Умный Telegram-бот на базе Google Gemini.\n\n` +
    `Возможности:\n` +
    `• Ответы на вопросы\n` +
    `• Помощь с текстами\n` +
    `• Объяснение сложных тем\n` +
    `• История переписки\n` +
    `• Персональный профиль`
  );
});

// ==========================================
// SETTINGS
// ==========================================

bot.hears('⚙️ Настройки', async (ctx) => {
  await ctx.reply(
    `⚙️ НАСТРОЙКИ\n\n` +
    `🗑 Очистить историю: /clear\n` +
    `🆔 Мой ID: /myid\n` +
    `📚 История: /history`
  );
});

// ==========================================
// START CHAT
// ==========================================

bot.hears('🤖 Начать общение', async (ctx) => {
  await ctx.reply('🤖 Напиши мне свой вопрос!');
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
    return ctx.reply(
      '⏳ Подожди, я ещё обрабатываю твой предыдущий запрос.'
    );
  }

  activeUsers.add(userId);

  try {
    console.log('🤖 GEMINI REQUEST:', userId);
    console.log('🤖 GEMINI MODEL:', MODEL);

    await saveProfile(ctx.from);
    await ctx.sendChatAction('typing');

    // Получаем только предыдущую историю
    const history = await getHistory(userId, 12);

    // Формируем строго Content[] для Gemini
    const contents = history
      .filter(message =>
        ['user', 'model'].includes(message.role) &&
        typeof message.content === 'string'
      )
      .map(message => ({
        role: message.role,
        parts: [{ text: message.content }]
      }));

    // Добавляем новое сообщение пользователя
    contents.push({
      role: 'user',
      parts: [{ text: userText }]
    });

    // Запрос Gemini
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: contents,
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

    // Сохраняем переписку только после успешного ответа
    await saveMessage(userId, 'user', userText);
    await saveMessage(userId, 'model', answer);

    console.log('✅ GEMINI RESPONSE:', userId);

    // Отправляем ответ частями
    const chunks = answer.match(/[\s\S]{1,4000}/g) || [answer];

    for (let i = 0; i < chunks.length; i++) {
      if (i === chunks.length - 1) {
        await ctx.reply(chunks[i], mainMenu());
      } else {
        await ctx.reply(chunks[i]);
      }
    }

  } catch (error) {
    console.error('❌ GEMINI API ERROR');
    console.error('Message:', error.message);
    console.error('Status:', error.status);
    console.error('Code:', error.code);
    console.error('Full error:', error);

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
      await ctx.reply(errorMessage);
    } catch (replyError) {
      console.error('TELEGRAM REPLY ERROR:', replyError);
    }

  } finally {
    activeUsers.delete(userId);
  }
});

// ==========================================
// TELEGRAM ERROR HANDLER
// ==========================================

bot.catch((error, ctx) => {
  console.error(
    '❌ TELEGRAM ERROR:',
    ctx.updateType,
    error
  );
});

// ==========================================
// EXPRESS
// ==========================================

app.get('/', (req, res) => {
  res.send('NOVA AI 3.2 is running!');
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    bot: 'NOVA AI',
    version: '3.2.0',
    model: MODEL,
    telegram: botStarted ? 'connected' : 'starting',
    database: databaseReady ? 'connected' : 'starting'
  });
});

// ==========================================
// STARTUP
// ==========================================

async function start() {
  console.log('🚀 STARTING NOVA AI 3.2...');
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
    console.log('✅ NOVA AI 3.2 SUCCESSFULLY STARTED');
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
  console.log(`🛑 RECEIVED ${signal}`);

  if (botStarted) {
    bot.stop(signal);
  }

  if (server) {
    server.close();
  }

  await pool.end().catch(() => {});

  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

// ==========================================
// RUN
// ==========================================

start();
