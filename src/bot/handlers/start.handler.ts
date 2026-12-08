import { Bot, Context } from 'grammy';
import { InlineKeyboardMarkup } from 'grammy/types';
import { getMiniAppUrl } from '../../config/env';
import { historyService } from '../../services/history.service';
import { tasteService } from '../../services/taste.service';
import { userService } from '../../services/user.service';
import { SmartKeyboard } from '../uiKit';
import { formatMainMenuHtml, MainMenuStats } from '../formatters';

export const TMDB_ATTRIBUTION_TEXT =
  'This product uses the TMDB API but is not endorsed or certified by TMDB.';

export function buildMainMenuKeyboard(
  miniAppUrl: string | null = getMiniAppUrl()
): InlineKeyboardMarkup {
  const kb = new SmartKeyboard();
  if (miniAppUrl) {
    kb.webApp('🃏 Свайпы (Mini App)', miniAppUrl).row('center');
  }

  return kb
    .callback('🎯 Для вас', 'rec:smart')
    .row('center')
    .callback('📋 Из Watchlist', 'rec:next')
    .callback('🎲 Случайный', 'rec:random')
    .row('center')
    .callback('⚙️ Настройки', 'set:main')
    .callback('📚 История', 'hist:summary')
    .row('center')
    .callback('🔗 Профиль Letterboxd', 'cmd:import_help')
    .toMarkup();
}

export function buildMainMenuText(firstName?: string, stats?: MainMenuStats): string {
  return formatMainMenuHtml(firstName, stats);
}

async function getMenuStatsForUser(telegramId?: number): Promise<MainMenuStats | undefined> {
  if (!telegramId) {
    return undefined;
  }
  const [user, summary] = await Promise.all([
    userService.findOrCreateUser({ telegramId }),
    historyService.getUserHistorySummary(telegramId),
  ]);
  const profile = tasteService.getProfile(user);
  return {
    watchlistCount: summary.watchlistCount,
    watchedCount: summary.watchedCount,
    ratedCount: profile.ratedCount,
    unratedCount: summary.unratedCount,
    letterboxdUsername: summary.letterboxdUsername,
  };
}

export function registerStartHandlers(bot: Bot<Context>): void {
  bot.command('start', async (ctx) => {
    const stats = await getMenuStatsForUser(ctx.from?.id).catch(() => undefined);
    await ctx.reply(buildMainMenuText(ctx.from?.first_name, stats), {
      parse_mode: 'HTML',
      reply_markup: buildMainMenuKeyboard(),
    });
  });

  bot.callbackQuery('nav:menu', async (ctx) => {
    await ctx.answerCallbackQuery();
    const stats = await getMenuStatsForUser(ctx.from?.id).catch(() => undefined);
    const text = buildMainMenuText(ctx.from?.first_name, stats);
    const kb = buildMainMenuKeyboard();

    const msg = ctx.callbackQuery.message;
    if (msg && 'text' in msg) {
      await ctx
        .editMessageText(text, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: kb,
        })
        .catch(() =>
          ctx.reply(text, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: kb,
          })
        );
      return;
    }

    if (msg && 'photo' in msg) {
      const caption = msg.caption || '';
      if (!caption.includes('Выбрано на вечер')) {
        await ctx.deleteMessage().catch(() => undefined);
      }
    }

    await ctx.reply(text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: kb,
    });
  });

  bot.command('movie', async (ctx) => {
    const miniAppUrl = getMiniAppUrl();
    if (!miniAppUrl) {
      const kb = new SmartKeyboard().callback('⬅️ В меню', 'nav:menu').toMarkup();
      await ctx.reply(
        '⚠️ Telegram Mini App требует публичный <b>HTTPS</b>-адрес (задайте <code>PUBLIC_URL</code> с <code>https://...</code> или запустите на Render).',
        { parse_mode: 'HTML', reply_markup: kb }
      );
      return;
    }

    const kb = new SmartKeyboard()
      .webApp('🃏 Открыть колоду фильмов', miniAppUrl)
      .row('center')
      .callback('⬅️ В меню', 'nav:menu')
      .toMarkup();
    await ctx.reply(
      '🃏 <b>Выбор фильма свайпами</b>\n\nСмахивайте карточки вправо («А давай!»), влево («Следующий») и выбирайте случайного победителя из отобранных:',
      { parse_mode: 'HTML', reply_markup: kb }
    );
  });

  bot.command('help', async (ctx) => {
    const text = [
      '📖 <b>Команды:</b>',
      '',
      '/movie — Выбрать фильм свайпами (Mini App)',
      '/foryou — Персональные рекомендации',
      '/recommend — Фильм из вашего Watchlist (Letterboxd + Бот)',
      '/random — Случайный фильм (TMDB)',
      '/settings — Настройки фильтров',
      '/history — История, Watchlist и оценки',
      '/taste — Ваш профиль вкуса',
      '/sync — Повторно синхронизировать профиль Letterboxd',
      '/import — Привязать или сменить профиль Letterboxd',
      '/about — О боте',
    ].join('\n');

    const kb = new SmartKeyboard().callback('⬅️ В меню', 'nav:menu').toMarkup();
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.command('about', async (ctx) => {
    const text = [
      '🎬 <b>Movie Night Bot</b>',
      '',
      'Подбор фильмов из объединённого списка (Letterboxd Watchlist + Bot Watchlist) и случайный поиск по фильтрам.',
      '',
      `<i>${TMDB_ATTRIBUTION_TEXT}</i>`,
    ].join('\n');

    const kb = new SmartKeyboard().callback('⬅️ В меню', 'nav:menu').toMarkup();
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb });
  });
}
