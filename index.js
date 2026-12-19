
import 'dotenv/config';
import express from 'express';
import { Telegraf, Markup } from 'telegraf';
import { GoogleGenAI } from '@google/genai';

const app = express();
const PORT = process.env.PORT || 3000;

if (!process.env.BOT_TOKEN) {
  throw new Error('BOT_TOKEN не найден в Environment');
}

const bot = new Telegraf(process.env.BOT_TOKEN);

const gemini = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
  : null;

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const ADMIN_USERNAME = 'n0va_edits_zx';

// История диалогов в памяти
const userHistory = new Map();

function isAdmin(ctx) {
  return (ctx.from?.username || '').toLowerCase() ===
    ADMIN_USERNAME.toLowerCase();
}

function getHistory(id) {
  if (!userHistory.has(id)) {
    userHistory.set(id, []);
  }
  return userHistory.get(id);
}

function adminPanel() {
  return `◼️ NOVA AI
━━━━━━━━━━━━━━

       ADMIN PANEL

Добро пожаловать!

Система: Активна
Версия: 2.0.0
Режим: Gemini AI

Выбери действие ниже.`;
}

const mainMenu = Markup.keyboard([
  ['🤖 Начать общение'],
  ['👤 Мой профиль', '📚 История'],
  ['ℹ️ О NOVA AI', '⚙️ Настройки']
]).resize();

const adminMenu = Markup.inlineKeyboard([
  [Markup.button.callback('📊 Состояние системы', 'admin:status')],
  [Markup.button.callback('👤 Информация об администраторе', 'admin:info')],
  [Markup.button.callback('🔄 Обновить панель', 'admin:refresh')],
  [Markup.button.callback('✖️ Закрыть', 'admin:close')]
]);

// START

bot.start(async (ctx) => {
  await ctx.reply(
    `◼️ NOVA AI

Привет, ${ctx.from.first_name}!

Твой персональный AI-помощник.
Теперь я работаю на Gemini AI.

Выбери действие ниже.`,
    mainMenu
  );
});

// CHAT BUTTON

bot.hears('🤖 Начать общение', async (ctx) => {
  await ctx.reply(
    '🤖 Напиши мне любой вопрос. Я постараюсь помочь!'
  );
});

// PROFILE

bot.hears('👤 Мой профиль', async (ctx) => {
  await ctx.reply(
    `◼️ ТВОЙ ПРОФИЛЬ

Имя: ${ctx.from.first_name}
ID: ${ctx.from.id}
Username: @${ctx.from.username || 'не указан'}

Статус: Пользователь`
  );
});

// HISTORY

bot.hears('📚 История', async (ctx) => {
  const history = getHistory(ctx.from.id);

  if (!history.length) {
    return ctx.reply('📚 История пока пуста.');
  }

  const recent = history.slice(-6);
  const output = recent.map((item) => {
    const role = item.role === 'user' ? 'Ты' : 'NOVA AI';
    const value = item.parts?.[0]?.text || '';
    return `${role}: ${value}`;
  }).join('\n\n');

  await ctx.reply(`📚 ПОСЛЕДНИЕ СООБЩЕНИЯ\n\n${output}`);
});

// ABOUT

bot.hears('ℹ️ О NOVA AI', async (ctx) => {
  await ctx.reply(
    `◼️ NOVA AI

Версия: 2.0.0
Модель: ${MODEL}
Режим: Gemini AI
Статус: ${gemini ? 'Активен' : 'Нет API-ключа'}`
  );
});

// SETTINGS

bot.hears('⚙️ Настройки', async (ctx) => {
  await ctx.reply(
    '⚙️ НАСТРОЙКИ\n\n' +
    'Чтобы очистить историю диалога, отправь /clear.'
  );
});

// CLEAR HISTORY

bot.command('clear', async (ctx) => {
  userHistory.delete(ctx.from.id);
  await ctx.reply('История диалога очищена.');
});

// ADMIN PANEL

bot.command('admin', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.reply(adminPanel(), adminMenu);
});

// ADMIN STATUS

bot.action('admin:status', async (ctx) => {
  await ctx.answerCbQuery();

  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.editMessageText(
    `◼️ СОСТОЯНИЕ NOVA AI

HTTP-сервер: Работает
Telegram Bot: Работает
Gemini: ${gemini ? 'Подключён' : 'Не подключён'}
Модель: ${MODEL}
Версия: 2.0.0`,
    adminMenu
  );
});

// ADMIN INFO

bot.action('admin:info', async (ctx) => {
  await ctx.answerCbQuery();

  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.editMessageText(
    `◼️ АДМИНИСТРАТОР

Имя: ${ctx.from.first_name}
Username: @${ctx.from.username || 'не указан'}
Telegram ID: ${ctx.from.id}

Права: Администратор`,
    adminMenu
  );
});

// REFRESH

bot.action('admin:refresh', async (ctx) => {
  await ctx.answerCbQuery('Панель обновлена');

  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.editMessageText(adminPanel(), adminMenu);
});

// CLOSE

bot.action('admin:close', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', {
      show_alert: true
    });
  }

  await ctx.answerCbQuery('Панель закрыта');
  await ctx.deleteMessage();
});

// SEND LONG ANSWERS IN PARTS

async function sendLongMessage(ctx, text) {
  const maxLength = 4000;

  for (let i = 0; i < text.length; i += maxLength) {
    await ctx.reply(text.slice(i, i + maxLength));
  }
}

// GEMINI CHAT

bot.on('text', async (ctx) => {
  const message = ctx.message.text.trim();

  if (message.startsWith('/')) return;

  if (!gemini) {
    return ctx.reply(
      '⚠️ Gemini пока не подключён. Проверь GEMINI_API_KEY в Render.'
    );
  }

  if (!message) return;

  if (message.length > 2000) {
    return ctx.reply('Сообщение слишком длинное. Максимум — 2000 символов.');
  }

  await ctx.sendChatAction('typing');

  try {
    const history = getHistory(ctx.from.id);

    const contents = [
      ...history,
      {
        role: 'user',
        parts: [{ text: message }]
      }
    ];

    const response = await gemini.models.generateContent({
      model: MODEL,
      contents,
      config: {
        systemInstruction:
          'Ты NOVA AI — полезный, дружелюбный и грамотный AI-помощник. ' +
          'Отвечай на русском языке, если пользователь пишет по-русски. ' +
          'Объясняй понятно и не выдумывай факты.'
      }
    });

    const answer = response.text?.trim();

    if (!answer) {
      return ctx.reply('Не удалось получить ответ. Попробуй ещё раз.');
    }

    history.push(
      { role: 'user', parts: [{ text: message }] },
      { role: 'model', parts: [{ text: answer }] }
    );

    // Храним последние 6 пар сообщений
    if (history.length > 12) {
      history.splice(0, history.length - 12);
    }

    await sendLongMessage(ctx, answer);

  } catch (error) {
    console.error('Gemini error:', error);
    await ctx.reply(
      '⚠️ Не удалось получить ответ от Gemini. Попробуй немного позже.'
    );
  }
});

// ERROR HANDLER

bot.catch((err) => {
  console.error('Ошибка бота:', err);
});

// HTTP SERVER

app.get('/', (req, res) => {
  res.send('NOVA AI is running!');
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    bot: 'NOVA AI',
    ai: gemini ? 'connected' : 'not_configured'
  });
});

app.listen(PORT, () => {
  console.log(`HTTP server running on port ${PORT}`);
});

// START BOT

bot.launch()
  .then(() => console.log('NOVA AI 2.0 запущен!'))
  .catch((err) => console.error('Ошибка запуска бота:', err));

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
