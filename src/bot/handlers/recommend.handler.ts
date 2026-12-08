import { Bot, Context, InputMediaBuilder } from 'grammy';
import { InlineKeyboardMarkup, LinkPreviewOptions } from 'grammy/types';
import { ReactionType } from '../../models/User';
import { MovieCardData, tmdbService } from '../../services/tmdb.service';
import { tasteService } from '../../services/taste.service';
import {
  RecommendationMode,
  RecommendationService,
  recommendationService,
} from '../../services/recommendation.service';
import { FeedbackService, feedbackService } from '../../services/feedback.service';
import { UserService, userService } from '../../services/user.service';
import {
  FeedbackQueueManager,
  feedbackQueueManager,
} from '../../queues/feedback.queue';
import { SmartKeyboard } from '../uiKit';
import { formatMovieCardHtml } from '../formatters';
import { logger } from '../../utils/logger';

export type CardActionState = 'active' | 'accepted' | 'rating_watched';

function getModeShort(mode: RecommendationMode): 'w' | 'r' | 's' {
  if (mode === 'random') return 'r';
  if (mode === 'smart') return 's';
  return 'w';
}

function parseModeShort(short?: string): RecommendationMode {
  if (short === 'r') return 'random';
  if (short === 's') return 'smart';
  return 'watchlist';
}

export function buildRecommendationKeyboard(
  movie: { id: string; title?: string; year?: number | null },
  mode: RecommendationMode = 'watchlist',
  actionState: CardActionState = 'active',
  inWatchlist: boolean = mode === 'watchlist'
): InlineKeyboardMarkup {
  const movieId = movie.id;
  const modeShort = getModeShort(mode);

  const kb = new SmartKeyboard();

  if (actionState === 'accepted') {
    kb.disabled('🍿 Выбрано на вечер')
      .callback('Ещё вариант', `rec:more:${modeShort}`, { style: 'primary' })
      .row('center');

    if (movie.title) {
      const copyTitle = movie.year ? `${movie.title} (${movie.year})` : movie.title;
      kb.copyText('📋 Скопировать название', copyTitle);
    }
    kb.callback('⬅️ В меню', 'nav:menu');
    return kb.toMarkup();
  }

  if (actionState === 'rating_watched') {
    return kb
      .callback('👍 Понравился', `rec:rate:${modeShort}:like:${movieId}`, {
        style: 'success',
      })
      .callback('👎 Не зашёл', `rec:rate:${modeShort}:dislike:${movieId}`, {
        style: 'danger',
      })
      .row('center')
      .callback('⏭ Пропустить без оценки', `rec:skip:${modeShort}:${movieId}`, {
        style: 'primary',
      })
      .row('center')
      .callback('⬅️ В меню', 'nav:menu')
      .toMarkup();
  }

  // Row 1 (2 columns): А давай! | Что-то другое
  kb.callback('А давай!', `rec:accept:${modeShort}:${movieId}`, {
    style: 'success',
  }).callback('Что-то другое', `rec:skip:${modeShort}:${movieId}`, {
    style: 'primary',
  });

  // Row 2 (spanning full width): Уже смотрел(а)
  kb.row('center').callback('Уже смотрел(а)', `rec:watched:${modeShort}:${movieId}`, {
    style: 'danger',
  });

  // Row 3 (spanning full width, neutral): Добавить в Watchlist / Убрать из Watchlist
  if (inWatchlist) {
    kb.row('center').callback(
      '➖ Убрать из Watchlist',
      `rec:rem_wl:${modeShort}:${movieId}`
    );
  } else {
    kb.row('center').callback(
      '➕ Добавить в Watchlist',
      `rec:add_wl:${modeShort}:${movieId}`
    );
  }

  // Row 4 (spanning full width, neutral): ⬅️ В меню
  kb.row('center').callback('⬅️ В меню', 'nav:menu');

  return kb.toMarkup();
}

export function buildWatchedRateKeyboard(
  movieId: string,
  mode: RecommendationMode
): InlineKeyboardMarkup {
  const modeShort = getModeShort(mode);
  return new SmartKeyboard()
    .callback('👍 Понравился', `rec:rate:${modeShort}:like:${movieId}`, {
      style: 'success',
    })
    .callback('👎 Не зашёл', `rec:rate:${modeShort}:dislike:${movieId}`, {
      style: 'danger',
    })
    .row('center')
    .callback('⏭ Пропустить без оценки', `rec:skip:${modeShort}:${movieId}`, {
      style: 'primary',
    })
    .row('center')
    .callback('⬅️ В меню', 'nav:menu')
    .toMarkup();
}

async function replyOrEditText(
  ctx: Context,
  html: string,
  keyboard: InlineKeyboardMarkup,
  linkPreviewOptions: LinkPreviewOptions,
  editInPlace: boolean
): Promise<void> {
  const msg = ctx.callbackQuery?.message;
  if (editInPlace && msg) {
    if ('text' in msg) {
      try {
        await ctx.editMessageText(html, {
          parse_mode: 'HTML',
          link_preview_options: linkPreviewOptions,
          reply_markup: keyboard,
        });
        return;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '';
        if (errMsg.includes('message is not modified')) {
          return;
        }
        await ctx.reply(html, {
          parse_mode: 'HTML',
          link_preview_options: linkPreviewOptions,
          reply_markup: keyboard,
        });
        return;
      }
    } else {
      await ctx.deleteMessage().catch(() => undefined);
      await ctx.reply(html, {
        parse_mode: 'HTML',
        link_preview_options: linkPreviewOptions,
        reply_markup: keyboard,
      });
      return;
    }
  }

  await ctx.reply(html, {
    parse_mode: 'HTML',
    link_preview_options: linkPreviewOptions,
    reply_markup: keyboard,
  });
}

export async function sendMovieRecommendationCard(
  ctx: Context,
  movie: MovieCardData,
  mode: RecommendationMode = 'watchlist',
  reason?: string | null,
  options?: { editInPlace?: boolean; inWatchlist?: boolean }
): Promise<void> {
  const inWatchlist = options?.inWatchlist ?? mode === 'watchlist';
  const editInPlace = options?.editInPlace ?? Boolean(ctx.callbackQuery?.message);
  const keyboard = buildRecommendationKeyboard(movie, mode, 'active', inWatchlist);

  // 1. If a suitable YouTube trailer exists, send/edit text with trailer preview above text
  if (movie.trailerUrl) {
    const html = formatMovieCardHtml(movie, true, reason);
    await replyOrEditText(
      ctx,
      html,
      keyboard,
      {
        is_disabled: false,
        url: movie.trailerUrl,
        prefer_large_media: true,
        show_above_text: true,
      },
      editInPlace
    );
    return;
  }

  // 2. If no trailer is available, use movie poster if present
  if (movie.posterUrl) {
    const caption = formatMovieCardHtml(movie, false, reason);
    if (editInPlace && ctx.callbackQuery?.message) {
      try {
        await ctx.editMessageMedia(
          InputMediaBuilder.photo(movie.posterUrl, {
            caption,
            parse_mode: 'HTML',
          }),
          { reply_markup: keyboard }
        );
        return;
      } catch (err) {
        logger.warn(
          { err, posterUrl: movie.posterUrl, movieId: movie.id },
          'Failed to edit message media with poster; falling back to text'
        );
        await replyOrEditText(
          ctx,
          caption,
          keyboard,
          { is_disabled: true },
          true
        );
        return;
      }
    }

    try {
      await ctx.replyWithPhoto(movie.posterUrl, {
        caption,
        parse_mode: 'HTML',
        reply_markup: keyboard,
      });
      return;
    } catch (err) {
      logger.warn(
        { err, posterUrl: movie.posterUrl, movieId: movie.id },
        'Failed to send photo poster; falling back to text message'
      );
    }
  }

  // 3. Fallback when neither trailer nor poster is available
  const fallbackHtml = formatMovieCardHtml(movie, false, reason);
  await replyOrEditText(
    ctx,
    fallbackHtml,
    keyboard,
    { is_disabled: true },
    editInPlace
  );
}

export function registerRecommendHandlers(
  bot: Bot<Context>,
  recSvc: RecommendationService = recommendationService,
  usrSvc: UserService = userService,
  queueMgr: FeedbackQueueManager = feedbackQueueManager,
  feedbackSvc: FeedbackService = feedbackService
): void {
  async function handleWatchlistRecommend(
    ctx: Context,
    editInPlace: boolean = Boolean(ctx.callbackQuery?.message)
  ): Promise<void> {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    if (!editInPlace) {
      void ctx.replyWithChatAction('typing').catch(() => undefined);
    }

    const outcome = await recSvc.getRecommendation(telegramId);

    if (outcome.status === 'empty_watchlist') {
      const kb = new SmartKeyboard()
        .callback('🎲 Случайный фильм', 'rec:random')
        .callback('🔗 Профиль Letterboxd', 'cmd:import_help')
        .row('center')
        .callback('⬅️ В меню', 'nav:menu')
        .toMarkup();
      await replyOrEditText(
        ctx,
        '📭 Ваш Watchlist пуст.\n\nОтправьте ссылку на свой профиль <b>Letterboxd</b> или попробуйте случайный подбор:',
        kb,
        { is_disabled: true },
        editInPlace
      );
      return;
    }

    if (outcome.status === 'no_matching_movies') {
      const kb = new SmartKeyboard()
        .callback('🎲 Случайный фильм', 'rec:random')
        .callback('⚙️ Настройки', 'set:main')
        .row('center')
        .callback('⬅️ В меню', 'nav:menu')
        .toMarkup();
      await replyOrEditText(
        ctx,
        '🔍 В Watchlist не нашлось фильмов под текущие фильтры.\n\nПопробуйте изменить настройки или выбрать случайный фильм:',
        kb,
        { is_disabled: true },
        editInPlace
      );
      return;
    }

    if (outcome.status === 'session_exhausted') {
      const kb = new SmartKeyboard()
        .callback('🔄 Начать заново', 'rec:reset_session')
        .callback('🎲 Случайный', 'rec:random')
        .row('center')
        .callback('⬅️ В меню', 'nav:menu')
        .toMarkup();
      await replyOrEditText(
        ctx,
        `🏁 В этой сессии показаны все подходящие фильмы из Watchlist (${outcome.totalMatching} шт.).`,
        kb,
        { is_disabled: true },
        editInPlace
      );
      return;
    }

    if (outcome.status !== 'ok') {
      return;
    }

    await sendMovieRecommendationCard(ctx, outcome.movie, 'watchlist', outcome.reason, {
      editInPlace,
      inWatchlist: outcome.inWatchlist ?? true,
    });
  }

  async function handleRandomRecommend(
    ctx: Context,
    editInPlace: boolean = Boolean(ctx.callbackQuery?.message)
  ): Promise<void> {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    if (!editInPlace) {
      void ctx.replyWithChatAction('typing').catch(() => undefined);
    }

    try {
      const outcome = await recSvc.getDiscoverRecommendation(telegramId);

      if (outcome.status !== 'ok') {
        const kb = new SmartKeyboard()
          .callback('🔄 Сбросить сессию', 'rec:reset_session')
          .callback('⚙️ Настройки', 'set:main')
          .row('center')
          .callback('⬅️ В меню', 'nav:menu')
          .toMarkup();
        await replyOrEditText(
          ctx,
          '🔍 Не удалось найти случайные фильмы под текущие фильтры.',
          kb,
          { is_disabled: true },
          editInPlace
        );
        return;
      }

      await sendMovieRecommendationCard(ctx, outcome.movie, 'random', outcome.reason, {
        editInPlace,
        inWatchlist: outcome.inWatchlist ?? false,
      });
    } catch (err) {
      logger.error({ err, telegramId }, 'Failed to get random discover recommendation');
      await ctx.reply(
        '⚠️ Не удалось получить случайную рекомендацию из TMDB. Попробуйте ещё раз.'
      );
    }
  }

  async function handleSmartRecommend(
    ctx: Context,
    editInPlace: boolean = Boolean(ctx.callbackQuery?.message)
  ): Promise<void> {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    if (!editInPlace) {
      void ctx.replyWithChatAction('typing').catch(() => undefined);
    }

    try {
      const outcome = await recSvc.getSmartRecommendation(telegramId);

      if (outcome.status !== 'ok') {
        const kb = new SmartKeyboard()
          .callback('🎲 Случайный', 'rec:random')
          .callback('⚙️ Настройки', 'set:main')
          .row('center')
          .callback('⬅️ В меню', 'nav:menu')
          .toMarkup();
        await replyOrEditText(
          ctx,
          '🔍 Не нашлось персональных рекомендаций под текущие фильтры.',
          kb,
          { is_disabled: true },
          editInPlace
        );
        return;
      }

      await sendMovieRecommendationCard(ctx, outcome.movie, 'smart', outcome.reason, {
        editInPlace,
        inWatchlist: outcome.inWatchlist ?? false,
      });
    } catch (err) {
      logger.error({ err, telegramId }, 'Failed to get smart recommendation');
      await ctx.reply(
        '⚠️ Не удалось подобрать персональную рекомендацию. Попробуйте ещё раз.'
      );
    }
  }

  async function dispatchByMode(
    ctx: Context,
    mode: RecommendationMode,
    editInPlace: boolean
  ): Promise<void> {
    if (mode === 'random') {
      await handleRandomRecommend(ctx, editInPlace);
    } else if (mode === 'smart') {
      await handleSmartRecommend(ctx, editInPlace);
    } else {
      await handleWatchlistRecommend(ctx, editInPlace);
    }
  }

  bot.command('recommend', async (ctx) => {
    await handleWatchlistRecommend(ctx, false);
  });

  bot.command('random', async (ctx) => {
    await handleRandomRecommend(ctx, false);
  });

  bot.command('foryou', async (ctx) => {
    await handleSmartRecommend(ctx, false);
  });

  bot.callbackQuery('rec:next', async (ctx) => {
    await ctx.answerCallbackQuery();
    await handleWatchlistRecommend(ctx, true);
  });

  bot.callbackQuery('rec:random', async (ctx) => {
    await ctx.answerCallbackQuery();
    await handleRandomRecommend(ctx, true);
  });

  bot.callbackQuery('rec:smart', async (ctx) => {
    await ctx.answerCallbackQuery();
    await handleSmartRecommend(ctx, true);
  });

  // «Ещё вариант» after accepting a movie: sends a NEW card below so the accepted one stays visible
  bot.callbackQuery(/^rec:more:(w|r|s)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const mode = parseModeShort(ctx.match[1]);
    await dispatchByMode(ctx, mode, false);
  });

  bot.callbackQuery(/^rec:skip:(w|r|s):([a-fA-F0-9]{12})$/, async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    const mode = parseModeShort(ctx.match[1]);
    const movieId = ctx.match[2];

    await ctx.answerCallbackQuery();

    const cached = tmdbService.getCachedMovie(movieId);
    if (cached && cached.genreIds && cached.genreIds.length > 0) {
      void tasteService.recordImplicit(telegramId, cached.genreIds, -0.1);
    }

    await dispatchByMode(ctx, mode, true);
  });

  bot.callbackQuery('rec:reset_session', async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }
    usrSvc.resetSession(telegramId);
    await ctx.answerCallbackQuery({ text: 'Сессия обновлена' });
    await handleWatchlistRecommend(ctx, true);
  });

  // Button «➕ Добавить в Watchlist»
  bot.callbackQuery(/^rec:add_wl:(w|r|s):([a-fA-F0-9]{12})$/, async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    const mode = parseModeShort(ctx.match[1]);
    const movieId = ctx.match[2];
    const res = await recSvc.addToWatchlist(telegramId, movieId);
    if (!res) {
      await ctx.answerCallbackQuery({
        text: 'Фильм не найден.',
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({
      text: res.alreadyInWatchlist
        ? 'Фильм уже в вашем Watchlist'
        : '✅ Добавлено в ваш Watchlist!',
    });

    if (ctx.callbackQuery.message) {
      await ctx
        .editMessageReplyMarkup({
          reply_markup: buildRecommendationKeyboard(res.movie, mode, 'active', true),
        })
        .catch(() => undefined);
    }
  });

  // Button «➖ Убрать из Watchlist»
  bot.callbackQuery(/^rec:rem_wl:(w|r|s):([a-fA-F0-9]{12})$/, async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    const mode = parseModeShort(ctx.match[1]);
    const movieId = ctx.match[2];
    const res = await recSvc.removeFromWatchlist(telegramId, movieId);
    if (!res) {
      await ctx.answerCallbackQuery({
        text: 'Фильм не найден.',
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({
      text: res.removed ? '🗑 Удалено из вашего Watchlist' : 'Уже удалено из Watchlist',
    });

    if (ctx.callbackQuery.message) {
      await ctx
        .editMessageReplyMarkup({
          reply_markup: buildRecommendationKeyboard(res.movie, mode, 'active', false),
        })
        .catch(() => undefined);
    }
  });

  // Button «Уже смотрел(а)» -> switches keyboard in-place to inline 👍 / 👎 rating
  bot.callbackQuery(/^rec:watched:(w|r|s):([a-fA-F0-9]{12})$/, async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    const mode = parseModeShort(ctx.match[1]);
    const movieId = ctx.match[2];

    const res = await recSvc.markAlreadyWatched(telegramId, movieId);
    if (!res) {
      await ctx.answerCallbackQuery({
        text: 'Фильм не найден.',
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({
      text: '👁 Отмечено просмотренным — оцените фильм',
    });

    if (ctx.callbackQuery.message) {
      await ctx
        .editMessageReplyMarkup({
          reply_markup: buildRecommendationKeyboard(
            res.movie,
            mode,
            'rating_watched',
            false
          ),
        })
        .catch(() => undefined);
    }
  });

  // Rating 👍 / 👎 right in the card -> saves rating and smoothly shows next movie in-place
  bot.callbackQuery(/^rec:rate:(w|r|s):(like|dislike):([a-fA-F0-9]{12})$/, async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    const mode = parseModeShort(ctx.match[1]);
    const reaction = ctx.match[2] as ReactionType;
    const movieId = ctx.match[3];

    await feedbackSvc.submitFeedback(telegramId, movieId, reaction);
    const emoji = reaction === 'like' ? '👍' : '👎';

    await ctx.answerCallbackQuery({ text: `Оценка ${emoji} сохранена!` });
    await dispatchByMode(ctx, mode, true);
  });

  // Accept movie («А давай!»): updates card in-place with status banner & accepted keyboard
  bot.callbackQuery(/^rec:accept:(?:(w|r|s):)?([a-fA-F0-9]{12})$/, async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) {
      return;
    }

    const mode = parseModeShort(ctx.match[1]);
    const movieId = ctx.match[2];
    const result = await recSvc.acceptRecommendation(telegramId, movieId);

    if (!result) {
      await ctx.answerCallbackQuery({
        text: 'Фильм не найден.',
        show_alert: true,
      });
      return;
    }

    const { selection, movie } = result;
    const cached = tmdbService.getCachedMovie(movieId);
    const acceptGenreIds =
      movie.genreIds && movie.genreIds.length > 0
        ? movie.genreIds
        : cached?.genreIds || [];
    if (acceptGenreIds.length > 0) {
      void tasteService.recordImplicit(telegramId, acceptGenreIds, 0.3);
    }

    try {
      await queueMgr.scheduleFeedbackPrompt({
        telegramId,
        movieId: selection.id,
      });
    } catch (err) {
      logger.error(
        { err, movieId: selection.id, telegramId },
        'Failed to schedule delayed feedback job'
      );
    }

    await ctx.answerCallbackQuery({
      text: '🍿 Приятного просмотра! Через 2 часа спрошу о впечатлениях.',
    });

    const statusBanner =
      '🍿 <b>Выбрано на вечер!</b> Через 2 часа спрошу о впечатлениях.';
    const acceptedKb = buildRecommendationKeyboard(movie, mode, 'accepted');
    const msg = ctx.callbackQuery.message;

    if (msg) {
      if ('text' in msg) {
        const html = formatMovieCardHtml(
          movie,
          Boolean(movie.trailerUrl),
          null,
          statusBanner
        );
        const previewOpts: LinkPreviewOptions = movie.trailerUrl
          ? {
              is_disabled: false,
              url: movie.trailerUrl,
              prefer_large_media: true,
              show_above_text: true,
            }
          : { is_disabled: true };
        await ctx
          .editMessageText(html, {
            parse_mode: 'HTML',
            link_preview_options: previewOpts,
            reply_markup: acceptedKb,
          })
          .catch(() =>
            ctx
              .editMessageReplyMarkup({ reply_markup: acceptedKb })
              .catch(() => undefined)
          );
      } else if ('photo' in msg) {
        const caption = formatMovieCardHtml(movie, false, null, statusBanner);
        await ctx
          .editMessageCaption({
            caption,
            parse_mode: 'HTML',
            reply_markup: acceptedKb,
          })
          .catch(() =>
            ctx
              .editMessageReplyMarkup({ reply_markup: acceptedKb })
              .catch(() => undefined)
          );
      } else {
        await ctx
          .editMessageReplyMarkup({ reply_markup: acceptedKb })
          .catch(() => undefined);
      }
    }
  });
}
