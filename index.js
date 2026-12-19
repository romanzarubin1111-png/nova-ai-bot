
import 'dotenv/config';
import express from 'express';
import { Telegraf, Markup } from 'telegraf';
import { GoogleGenAI } from '@google/genai';
import pg from 'pg';

const { Pool } = pg;

const app = express();
const PORT = process.env.PORT || 3000;

if (!process.env.BOT_TOKEN) {
  throw new Error('BOT_TOKEN не найден');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL не найден');
}

if (!process.env.GEMINI_API_KEY) {
  throw new Error('GEMINI_API_KEY не найден');
}

const bot = new Telegraf(process.env.BOT_TOKEN);

const gemini = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY
});

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  ssl: process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: false }
    : undefined
});

// ACCESS RIGHTS

function isOwner(ctx) {
  const ownerId = process.env.OWNER_ID;

  return Boolean(ownerId) &&
    String(ctx.from?.id) === String(ownerId);
}

function isAdmin(ctx) {
  const adminId = process.env.ADMIN_ID;

  return isOwner(ctx) ||
    (Boolean(adminId) &&
      String(ctx.from?.id) === String(adminId));
}

// DATABASE

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'model')),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS chat_messages_user_id_idx
    ON chat_messages(user_id, id)
  `);

  console.log('PostgreSQL подключён!');
}

// MENUS

const mainMenu = Markup.keyboard([
  ['🤖 Начать общение'],
  ['👤 Мой профиль', '📚 История'],
  ['ℹ️ О NOVA AI', '⚙️ Настройки']
]).resize();

function adminMenu(ctx) {
  const buttons = [
    [Markup.button.callback('📊 Состояние системы', 'admin:status')],
    [Markup.button.callback('👤 Информация об администраторе', 'admin:info')]
  ];

  if (isOwner(ctx)) {
    buttons.push([
      Markup.button.callback('💬 Просмотр чатов', 'admin:chats')
    ]);
  }

  buttons.push(
    [Markup.button.callback('🔄 Обновить панель', 'admin:refresh')],
    [Markup.button.callback('✖️ Закрыть', 'admin:close')]
  );

  return Markup.inlineKeyboard(buttons);
}

function adminPanel(ctx) {
  const role = isOwner(ctx) ? 'Владелец' : 'Администратор';

  return `◼️ NOVA AI

       ADMIN PANEL

Добро пожаловать!

Твоя роль: ${role}

Система: Активна
Версия: 2.4.0
Режим: Gemini AI + PostgreSQL

Модель: ${MODEL}

Выбери действие ниже.`;
}

// LONG MESSAGES

async function sendLongMessage(ctx, text) {
  const maxLength = 4000;

  for (let i = 0; i < text.length; i += maxLength) {
    await ctx.reply(text.slice(i, i + maxLength));
  }
}

// MY ID

bot.command('myid', async (ctx) => {
  await ctx.reply(`Твой Telegram ID: ${ctx.from.id}`);
});

// START

bot.start(async (ctx) => {
  await ctx.reply(
    `◼️ NOVA AI

Привет, ${ctx.from.first_name}!

Твой персональный AI-помощник.
Я работаю на Gemini AI.

История диалогов сохраняется в базе данных. Владелец бота может просматривать переписки через закрытую панель администратора.`,
    mainMenu
  );
});

// CHAT BUTTON

bot.hears('🤖 Начать общение', async (ctx) => {
  await ctx.reply('Напиши мне любой вопрос!');
});

// PROFILE

bot.hears('👤 Мой профиль', async (ctx) => {
  try {
    const result = await pool.query(
      'SELECT COUNT(*) FROM chat_messages WHERE user_id = $1',
      [String(ctx.from.id)]
    );

    await ctx.reply(
      `◼️ ТВОЙ ПРОФИЛЬ

Имя: ${ctx.from.first_name}
ID: ${ctx.from.id}
Username: @${ctx.from.username || 'не указан'}

Сообщений в истории: ${result.rows[0].count}
Статус: Пользователь`
    );
  } catch (error) {
    console.error('Profile error:', error);
    await ctx.reply('Не удалось загрузить профиль.');
  }
});

// USER HISTORY

bot.hears('📚 История', async (ctx) => {
  try {
    const result = await pool.query(
      `SELECT role, content, created_at
       FROM chat_messages
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 10`,
      [String(ctx.from.id)]
    );

    if (result.rows.length === 0) {
      return ctx.reply('📚 История пока пуста.');
    }

    const messages = result.rows.reverse();

    let output = '📚 ПОСЛЕДНИЕ СООБЩЕНИЯ\n\n';

    for (const item of messages) {
      const role = item.role === 'user' ? 'Ты' : 'NOVA AI';
      output += `${role}: ${item.content}\n\n`;
    }

    await sendLongMessage(ctx, output);
  } catch (error) {
    console.error('History error:', error);
    await ctx.reply('Не удалось загрузить историю.');
  }
});

// CLEAR HISTORY

bot.command('clear', async (ctx) => {
  try {
    await pool.query(
      'DELETE FROM chat_messages WHERE user_id = $1',
      [String(ctx.from.id)]
    );

    await ctx.reply('История диалога полностью очищена.');
  } catch (error) {
    console.error('Clear error:', error);
    await ctx.reply('Не удалось очистить историю.');
  }
});

// ABOUT

bot.hears('ℹ️ О NOVA AI', async (ctx) => {
  await ctx.reply(
    `◼️ NOVA AI

Версия: 2.4.0
Модель: ${MODEL}
Режим: Gemini AI
База данных: PostgreSQL

История сохраняется. Владелец может просматривать переписки через закрытую админ-панель.`
  );
});

// SETTINGS

bot.hears('⚙️ Настройки', async (ctx) => {
  await ctx.reply(
    '⚙️ НАСТРОЙКИ\n\n' +
    '/clear — очистить историю диалога.\n' +
    '/myid — узнать свой Telegram ID.'
  );
});

// ADMIN PANEL

bot.command('admin', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.reply(
    adminPanel(ctx),
    adminMenu(ctx)
  );
});

// ADMIN STATUS

bot.action('admin:status', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    await pool.query('SELECT 1');

    await ctx.editMessageText(
      `◼️ СОСТОЯНИЕ NOVA AI

HTTP-сервер: Работает
Telegram Bot: Работает
Gemini: Подключён
PostgreSQL: Подключён
Модель: ${MODEL}
Версия: 2.4.0`,
      adminMenu(ctx)
    );
  } catch (error) {
    console.error('Admin status error:', error);
    await ctx.reply('Ошибка проверки базы данных.');
  }
});

// ADMIN INFO

bot.action('admin:info', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  await ctx.editMessageText(
    `◼️ ИНФОРМАЦИЯ

Имя: ${ctx.from.first_name}
Username: @${ctx.from.username || 'не указан'}
Telegram ID: ${ctx.from.id}

Права: ${isOwner(ctx) ? 'Владелец' : 'Администратор'}`,
    adminMenu(ctx)
  );
});

// ADMIN REFRESH

bot.action('admin:refresh', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery('Панель обновлена');

  await ctx.editMessageText(
    adminPanel(ctx),
    adminMenu(ctx)
  );
});

// ADMIN CLOSE

bot.action('admin:close', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery('Панель закрыта');
  await ctx.deleteMessage();
});

// ADMIN CHAT LIST

async function showAdminChats(ctx, page = 0) {
  const pageSize = 8;
  const offset = page * pageSize;

  const countResult = await pool.query(`
    SELECT COUNT(DISTINCT user_id) AS total
    FROM chat_messages
  `);

  const total = Number(countResult.rows[0].total);

  const result = await pool.query(
    `SELECT
       user_id,
       COUNT(*) AS message_count,
       MAX(created_at) AS last_message
     FROM chat_messages
     GROUP BY user_id
     ORDER BY MAX(created_at) DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );

  if (total === 0) {
    return ctx.editMessageText(
      '💬 Пока никто не общался с NOVA AI.',
      Markup.inlineKeyboard([
        [Markup.button.callback('⬅️ Назад', 'admin:back')]
      ])
    );
  }

  const buttons = result.rows.map((user) => [
    Markup.button.callback(
      `👤 ID ${user.user_id} · ${user.message_count} сообщ.`,
      `admin:user:${user.user_id}`
    )
  ]);

  const navigation = [];

  if (page > 0) {
    navigation.push(
      Markup.button.callback('⬅️', `admin:users:${page - 1}`)
    );
  }

  if (offset + pageSize < total) {
    navigation.push(
      Markup.button.callback('➡️', `admin:users:${page + 1}`)
    );
  }

  if (navigation.length > 0) {
    buttons.push(navigation);
  }

  buttons.push([
    Markup.button.callback('⬅️ В админ-панель', 'admin:back')
  ]);

  await ctx.editMessageText(
    `◼️ ПРОСМОТР ЧАТОВ

Всего пользователей: ${total}
Страница: ${page + 1}

Выбери пользователя:`,
    Markup.inlineKeyboard(buttons)
  );
}

// OWNER ONLY: OPEN CHATS

bot.action('admin:chats', async (ctx) => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery('Только владелец может просматривать чаты.', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    await showAdminChats(ctx, 0);
  } catch (error) {
    console.error('Admin chats error:', error);
    await ctx.reply('Не удалось загрузить список чатов.');
  }
});

// OWNER ONLY: PAGINATION

bot.action(/^admin:users:(\d+)$/, async (ctx) => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    const page = Math.max(0, Number(ctx.match[1]));
    await showAdminChats(ctx, page);
  } catch (error) {
    console.error('Admin pagination error:', error);
    await ctx.reply('Не удалось загрузить страницу.');
  }
});

// OWNER ONLY: OPEN USER CHAT

bot.action(/^admin:user:(\d+)$/, async (ctx) => {
  if (!isOwner(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  try {
    const userId = ctx.match[1];

    const result = await pool.query(
      `SELECT role, content, created_at
       FROM chat_messages
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 8`,
      [userId]
    );

    if (result.rows.length === 0) {
      return ctx.editMessageText(
        'Переписка не найдена.',
        Markup.inlineKeyboard([
          [Markup.button.callback('⬅️ К списку чатов', 'admin:chats')]
        ])
      );
    }

    const messages = result.rows.reverse();

    let output = `◼️ ПЕРЕПИСКА

Telegram ID: ${userId}

Последние сообщения:

`;

    for (const item of messages) {
      const role = item.role === 'user' ? 'ПОЛЬЗОВАТЕЛЬ' : 'NOVA AI';
      const date = new Date(item.created_at).toLocaleString('ru-RU');
      const content = String(item.content).slice(0, 350);

      output += `${role} (${date}):\n${content}\n\n`;
    }

    if (output.length > 3900) {
      output = output.slice(0, 3800) + '\n\n[Текст сокращён]';
    }

    await ctx.editMessageText(
      output,
      Markup.inlineKeyboard([
        [Markup.button.callback('⬅️ К списку чатов', 'admin:chats')],
        [Markup.button.callback('⬅️ В админ-панель', 'admin:back')]
      ])
    );
  } catch (error) {
    console.error('Admin user chat error:', error);
    await ctx.reply('Не удалось открыть переписку.');
  }
});

// BACK TO ADMIN PANEL

bot.action('admin:back', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery();

  await ctx.editMessageText(
    adminPanel(ctx),
    adminMenu(ctx)
  );
});

// GEMINI CHAT

bot.on('text', async (ctx) => {
  const message = ctx.message.text.trim();

  if (message.startsWith('/')) return;
  if (!message) return;

  if (message.length > 2000) {
    return ctx.reply(
      'Сообщение слишком длинное. Максимум — 2000 символов.'
    );
  }

  try {
    await ctx.sendChatAction('typing');

    const result = await pool.query(
      `SELECT role, content
       FROM chat_messages
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 12`,
      [String(ctx.from.id)]
    );

    const history = result.rows.reverse().map((item) => ({
      role: item.role,
      parts: [{ text: item.content }]
    }));

    const response = await gemini.models.generateContent({
      model: MODEL,
      contents: [
        ...history,
        {
          role: 'user',
          parts: [{ text: message }]
        }
      ],
      config: {
        systemInstruction:
          'Ты NOVA AI — дружелюбный и полезный AI-помощник. ' +
          'Отвечай на русском, если пользователь пишет по-русски. ' +
          'Объясняй понятно и не выдумывай факты.'
      }
    });

    const answer = response.text?.trim();

    if (!answer) {
      return ctx.reply(
        'Не удалось получить ответ. Попробуй ещё раз.'
      );
    }

    await pool.query(
      `INSERT INTO chat_messages (user_id, role, content)
       VALUES ($1, 'user', $2)`,
      [String(ctx.from.id), message]
    );

    await pool.query(
      `INSERT INTO chat_messages (user_id, role, content)
       VALUES ($1, 'model', $2)`,
      [String(ctx.from.id), answer]
    );

    await sendLongMessage(ctx, answer);

  } catch (error) {
    console.error('Gemini/Database error:', error);

    try {
      await ctx.reply(
        '⚠️ Не удалось обработать сообщение. Попробуй позже.'
      );
    } catch (replyError) {
      console.error('Telegram reply error:', replyError);
    }
  }
});

// ERROR HANDLER

bot.catch((err) => {
  console.error('Bot error:', err);
});

// HTTP SERVER

app.get('/', (req, res) => {
  res.send('NOVA AI is running!');
});

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      status: 'ok',
      bot: 'NOVA AI',
      ai: 'Gemini',
      model: MODEL,
      database: 'connected'
    });
  } catch (error) {
    console.error('Health check error:', error);

    res.status(500).json({
      status: 'error',
      database: 'disconnected'
    });
  }
});

// START APPLICATION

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

async function shutdown(signal) {
  console.log(`Получен сигнал ${signal}`);

  if (botStarted) {
    bot.stop(signal);
  }

  if (server) {
    server.close();
  }

  await pool.end().catch(() => {});
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
