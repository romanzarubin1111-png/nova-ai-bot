import 'dotenv/config';

import express from 'express';
import { Telegraf, Markup } from 'telegraf';
import { GoogleGenAI } from '@google/genai';
import pg from 'pg';

// ==========================================
// NOVA AI 3.0
// ==========================================

const { Pool } = pg;

const PORT = process.env.PORT || 3000;

const MODEL =
  process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

const OWNER_ID = String(
  process.env.OWNER_ID || '6549685637'
);

const ADMIN_ID = String(
  process.env.ADMIN_ID || ''
);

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
  connectionString: process.env.DATABASE_URL
});

const app = express();

app.use(express.json());

// ==========================================
// DATABASE
// ==========================================

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL
        CHECK (role IN ('user', 'model')),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS
    chat_messages_user_id_idx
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

  console.log('PostgreSQL подключён!');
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
    `INSERT INTO chat_messages
      (user_id, role, content)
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
    String(ctx.from?.id) === ADMIN_ID ||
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
      `🤖 Можешь задавать мне вопросы.\n` +
      `📚 Я сохраняю историю переписки.\n` +
      `⚙️ Используй меню для управления.\n\n` +
      `🔒 Важно: владелец бота может просматривать историю чатов.`,
      mainMenu()
    );
  } catch (error) {
    console.error('/start:', error);
    await ctx.reply('❌ Ошибка запуска. Попробуй позже.');
  }
});

// ==========================================
// MY ID
// ==========================================

bot.command('myid', async (ctx) => {
  try {
    const user = ctx.from;

    const username = user.username
      ? '@' + user.username
      : 'Не указан';

    await ctx.reply(
      `👤 ИНФОРМАЦИЯ О ПОЛЬЗОВАТЕЛЕ\n\n` +
      `🆔 Telegram ID: ${user.id}\n` +
      `📛 Username: ${username}\n` +
      `👤 Имя: ${user.first_name || 'Не указано'}\n` +
      `📋 Фамилия: ${user.last_name || 'Не указана'}`
    );
  } catch (error) {
    console.error('/myid:', error);
    await ctx.reply('❌ Не удалось получить информацию.');
  }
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

    await ctx.reply(
      '🗑 История твоей переписки очищена!'
    );
  } catch (error) {
    console.error('/clear:', error);
    await ctx.reply('❌ Не удалось очистить историю.');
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

    let text = '📚 ПОСЛЕДНИЕ СООБЩЕНИЯ\n\n';

    for (const message of history) {
      const role =
        message.role === 'user' ? '👤 Ты' : '🤖 NOVA AI';

      const content = message.content.slice(0, 500);

      text += `${role}:\n${content}\n\n`;
    }

    await ctx.reply(text.slice(0, 4000));
  } catch (error) {
    console.error('/history:', error);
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
  const result = await pool.query(
    'SELECT COUNT(*) AS count FROM chat_messages'
  );

  const users = await pool.query(
    'SELECT COUNT(*) AS count FROM user_profiles'
  );

  await ctx.reply(
    `📊 СТАТУС NOVA AI\n\n` +
    `🟢 Бот: работает\n` +
    `🗄 База данных: подключена\n` +
    `🤖 Модель: ${MODEL}\n` +
    `👥 Пользователей: ${users.rows[0].count}\n` +
    `💬 Сообщений: ${result.rows[0].count}`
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
    console.error('Admin status:', error);
    await ctx.reply('❌ Не удалось получить статус.');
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
    `Версия: 3.0.0\n` +
    `Разработчик: NOVA\n` +
    `AI: Google Gemini\n` +
    `База данных: PostgreSQL\n` +
    `Платформа: Render\n\n` +
    `🛡 Доступ к просмотру чатов есть только у владельца.`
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
        p.last_name,
        COUNT(m.id) AS messages
      FROM user_profiles p
      LEFT JOIN chat_messages m
        ON m.user_id = p.user_id
      GROUP BY
        p.user_id,
        p.username,
        p.first_name,
        p.last_name
      ORDER BY MAX(p.updated_at) DESC
      LIMIT 20
    `);

    if (!result.rows.length) {
      return ctx.reply('💬 Пока нет пользователей.');
    }

    const buttons = result.rows.map((user) => {
      const name =
        user.username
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
      '💬 ПОЛЬЗОВАТЕЛИ NOVA AI\n\n' +
      'Выбери пользователя, чтобы посмотреть его переписку:',
      Markup.inlineKeyboard(buttons)
    );
  } catch (error) {
    console.error('Admin chats:', error);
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
      `SELECT * FROM user_profiles
       WHERE user_id = $1`,
      [userId]
    );

    const history = await pool.query(
      `SELECT role, content, created_at
       FROM chat_messages
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 8`,
      [userId]
    );

    const user = profile.rows[0];

    let text =
      `💬 ПЕРЕПИСКА ПОЛЬЗОВАТЕЛЯ\n\n` +
      `🆔 ID: ${userId}\n`;

    if (user) {
      text += `📛 Username: ${
        user.username ? '@' + user.username : 'Не указан'
      }\n`;

      text += `👤 Имя: ${
        user.first_name || 'Не указано'
      }\n`;
    }

    text += '\n━━━━━━━━━━━━━━\n\n';

    if (!history.rows.length) {
      text += 'История сообщений пуста.';
    } else {
      for (const message of history.rows.reverse()) {
        const role =
          message.role === 'user'
            ? '👤 Пользователь'
            : '🤖 NOVA AI';

        text += `${role}:\n${message.content}\n\n`;
      }
    }

    await ctx.reply(text.slice(0, 4000));
  } catch (error) {
    console.error('Open user chat:', error);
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
    console.error('Refresh:', error);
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
    console.error('Close panel:', error);
  }
});

// ==========================================
// PROFILE
// ==========================================

bot.hears('👤 Мой профиль', async (ctx) => {
  await saveProfile(ctx.from);

  await ctx.reply(
    `👤 МОЙ ПРОФИЛЬ\n\n` +
    `🆔 ID: ${ctx.from.id}\n` +
    `📛 Username: ${
      ctx.from.username
        ? '@' + ctx.from.username
        : 'Не указан'
    }\n` +
    `👤 Имя: ${ctx.from.first_name || 'Не указано'}`
  );
});

// ==========================================
// HISTORY BUTTON
// ==========================================

bot.hears('📚 История', async (ctx) => {
  const history = await getHistory(ctx.from.id, 10);

  if (!history.length) {
    return ctx.reply('📚 История пока пуста.');
  }

  let text = '📚 ТВОЯ ИСТОРИЯ\n\n';

  for (const message of history) {
    const role =
      message.role === 'user' ? '👤 Ты' : '🤖 NOVA AI';

    text += `${role}:\n${message.content}\n\n`;
  }

  await ctx.reply(text.slice(0, 4000));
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
  await ctx.reply(
    '🤖 Напиши мне свой вопрос, и я постараюсь помочь!'
  );
});

// ==========================================
// GEMINI CHAT
// ==========================================

bot.on('text', async (ctx) => {
  const text = ctx.message.text;

  if (text.startsWith('/')) return;

  if (
    [
      '🤖 Начать общение',
      '👤 Мой профиль',
      '📚 История',
      'ℹ️ О NOVA AI',
      '⚙️ Настройки'
    ].includes(text)
  ) {
    return;
  }

  try {
    await saveProfile(ctx.from);

    await ctx.sendChatAction('typing');

    await saveMessage(ctx.from.id, 'user', text);

    const history = await getHistory(ctx.from.id, 12);

    const contents = history.map((message) => ({
      role: message.role,
      parts: [{ text: message.content }]
    }));

    const response = await ai.models.generateContent({
      model: MODEL,
      contents,
      config: {
        systemInstruction:
          'Ты NOVA AI — полезный, дружелюбный и грамотный искусственный интеллект. ' +
          'Отвечай на русском языке, если пользователь пишет по-русски. ' +
          'Отвечай понятно и по существу.'
      }
    });

    const answer =
      response.text || 'Не удалось получить ответ. Попробуй ещё раз.';

    await saveMessage(ctx.from.id, 'model', answer);

    const chunks = answer.match(/[\s\S]{1,4000}/g) || [answer];

    for (const chunk of chunks) {
      await ctx.reply(chunk, mainMenu());
    }
  } catch (error) {
    console.error('Gemini error:', error);

    await ctx.reply(
      '❌ Произошла ошибка при обращении к NOVA AI. Попробуй ещё раз позже.'
    );
  }
});

// ==========================================
// UNKNOWN CALLBACKS
// ==========================================

bot.catch((error, ctx) => {
  console.error('Telegram error:', error);
});

// ==========================================
// EXPRESS
// ==========================================

app.get('/', (req, res) => {
  res.send('NOVA AI is running!');
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    bot: 'NOVA AI',
    version: '3.0.0',
    model: MODEL
  });
});

// ==========================================
// STARTUP
// ==========================================

let botStarted = false;
let server;

async function start() {
  await initDatabase();

  server = app.listen(PORT, () => {
    console.log(`HTTP server running on port ${PORT}`);
  });

  await bot.launch({
    dropPendingUpdates: false
  });

  botStarted = true;

  console.log(`NOVA AI запущен! Модель: ${MODEL}`);
}

start().catch((error) => {
  console.error('Startup error:', error);
  process.exit(1);
});

// ==========================================
// SHUTDOWN
// ==========================================

async function shutdown(signal) {
  console.log(`Получен сигнал ${signal}`);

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
