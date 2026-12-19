
import 'dotenv/config';
import express from 'express';
import { Telegraf, Markup } from 'telegraf';

const app = express();
const PORT = process.env.PORT || 3000;

const bot = new Telegraf(process.env.BOT_TOKEN);

const ADMIN_USERNAME = 'n0va_edits_zx';

const mainMenu = Markup.keyboard([
  ['🤖 Начать общение'],
  ['👤 Мой профиль', '📚 История'],
  ['ℹ️ О NOVA AI', '⚙️ Настройки']
]).resize();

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
  await ctx.reply('Напиши сообщение. Пока NOVA AI работает в демонстрационном режиме.');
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
  await ctx.reply('◼️ NOVA AI\n\nВерсия: 1.0.0\nРежим: Demo');
});

bot.hears('⚙️ Настройки', async (ctx) => {
  await ctx.reply('⚙️ Настройки скоро появятся.');
});

bot.command('admin', async (ctx) => {
  const username = (ctx.from.username || '').toLowerCase();

  if (username !== ADMIN_USERNAME.toLowerCase()) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.reply(
    '◼️ NOVA AI — ADMIN PANEL\n\nСтатус: Работает\nРежим: Demo'
  );
});

bot.on('text', async (ctx) => {
  if (ctx.message.text.startsWith('/')) return;

  await ctx.reply(
    '◼️ NOVA AI\n\nПока я работаю в демонстрационном режиме. Настоящий ИИ подключим позже.'
  );
});

bot.catch((err) => {
  console.error('Ошибка бота:', err);
});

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
