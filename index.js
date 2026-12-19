
import 'dotenv/config';
import { Telegraf, Markup } from 'telegraf';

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
  await ctx.reply('📚 История пока пуста. В следующих версиях здесь появятся твои диалоги.');
});

bot.hears('ℹ️ О NOVA AI', async (ctx) => {
  await ctx.reply(
    '◼️ NOVA AI\n\nПерсональный AI-помощник.\n\nВерсия: 1.0.0\nРежим: Demo'
  );
});

bot.hears('⚙️ Настройки', async (ctx) => {
  await ctx.reply('⚙️ Настройки\n\nСкоро здесь появятся настройки NOVA AI.');
});

bot.hears(/^\/admin$/, async (ctx) => {
  const username = (ctx.from.username || '').toLowerCase();

  if (username !== ADMIN_USERNAME.toLowerCase()) {
    return ctx.reply('⛔ Доступ запрещён.');
  }

  await ctx.reply(
    '◼️ NOVA AI — ADMIN PANEL\n\n' +
    'Статус: Работает\n' +
    'Режим: Demo\n' +
    'Версия: 1.0.0'
  );
});

bot.on('text', async (ctx) => {
  const text = ctx.message.text;

  if (text.startsWith('/')) return;

  await ctx.reply(
    '◼️ NOVA AI\n\nПока я работаю в демонстрационном режиме. Подключение настоящего ИИ добавим позже.'
  );
});

bot.catch((err) => {
  console.error('Ошибка бота:', err);
});

bot.launch();

console.log('NOVA AI запущен!');

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
