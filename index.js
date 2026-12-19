
import 'dotenv/config';
import express from 'express';
import { Telegraf, Markup } from 'telegraf';

const app = express();
const PORT = process.env.PORT || 3000;

const bot = new Telegraf(process.env.BOT_TOKEN);

const ADMIN_USERNAME = 'n0va_edits_zx';

function isAdmin(ctx) {
  return (ctx.from?.username || '').toLowerCase() ===
    ADMIN_USERNAME.toLowerCase();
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

function adminPanel() {
  return `◼️ NOVA AI
━━━━━━━━━━━━━━

       ADMIN PANEL

Добро пожаловать в панель управления!

Система: Активна
Версия: 1.0.0
Режим: Demo

Выбери действие ниже.`;
}

bot.start(async (ctx) => {
  await ctx.reply(
    `◼️ NOVA AI

Привет, ${ctx.from.first_name}!

Твой персональный AI-помощник.
Выбери действие в меню ниже.`,
    mainMenu
  );
});

bot.hears('🤖 Начать общение', async (ctx) => {
  await ctx.reply(
    'Напиши сообщение. Пока NOVA AI работает в демонстрационном режиме.'
  );
});

bot.hears('👤 Мой профиль', async (ctx) => {
  await ctx.reply(
    `◼️ ТВОЙ ПРОФИЛЬ

Имя: ${ctx.from.first_name}
ID: ${ctx.from.id}
Username: @${ctx.from.username || 'не указан'}

Статус: Пользователь`
  );
});

bot.hears('📚 История', async (ctx) => {
  await ctx.reply('📚 История пока пуста.');
});

bot.hears('ℹ️ О NOVA AI', async (ctx) => {
  await ctx.reply(
    '◼️ NOVA AI\n\nВерсия: 1.0.0\nРежим: Demo'
  );
});

bot.hears('⚙️ Настройки', async (ctx) => {
  await ctx.reply('⚙️ Настройки скоро появятся.');
});

// ADMIN PANEL

bot.command('admin', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.reply(adminPanel(), adminMenu);
});

// SYSTEM STATUS

bot.action('admin:status', async (ctx) => {
  await ctx.answerCbQuery();

  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.editMessageText(
    `◼️ СОСТОЯНИЕ NOVA AI

HTTP-сервер: Работает
Telegram Bot: Работает
Режим: Demo
Версия: 1.0.0`,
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

// REFRESH PANEL

bot.action('admin:refresh', async (ctx) => {
  await ctx.answerCbQuery('Панель обновлена');

  if (!isAdmin(ctx)) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.editMessageText(adminPanel(), adminMenu);
});

// CLOSE PANEL

bot.action('admin:close', async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.answerCbQuery('Доступ запрещён', { show_alert: true });
  }

  await ctx.answerCbQuery('Панель закрыта');
  await ctx.deleteMessage();
});

// TEXT HANDLER

bot.on('text', async (ctx) => {
  if (ctx.message.text.startsWith('/')) return;

  await ctx.reply(
    '◼️ NOVA AI\n\nПока я работаю в демонстрационном режиме. Настоящий ИИ подключим позже.'
  );
});

bot.catch((err) => {
  console.error('Ошибка бота:', err);
});

// HTTP SERVER

app.get('/', (req, res) => {
  res.send('NOVA AI is running!');
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', bot: 'NOVA AI' });
});

app.listen(PORT, () => {
  console.log(`HTTP server running on port ${PORT}`);
});

bot.launch()
  .then(() => console.log('NOVA AI запущен!'))
  .catch((err) => console.error('Ошибка запуска бота:', err));

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
