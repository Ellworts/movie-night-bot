import { ITasteProfile, UserSettings } from '../models/User';
import { MovieCardData, TMDB_ID_TO_GENRE_NAME } from '../services/tmdb.service';
import { MIN_RATED_FOR_PERSONALIZATION } from '../services/taste.service';
import {
  HistoryCategory,
  HistoryPageResult,
  HistoryRecordItem,
  UserHistorySummary,
  WatchlistPageResult,
} from '../services/history.service';
import { RateableMovieView } from '../services/feedback.service';

export interface MainMenuStats {
  watchlistCount: number;
  watchedCount: number;
  ratedCount: number;
  unratedCount: number;
  letterboxdUsername?: string | null;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatRuntime(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} мин`;
  }
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (mins === 0) {
    return `${hours} ч`;
  }
  return `${hours} ч ${mins} мин`;
}

function capitalize(str: string): string {
  if (!str) {
    return str;
  }
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function buildBar(weight: number, size: number = 5): string {
  const filled = Math.min(size, Math.max(1, Math.round(Math.abs(weight) * size)));
  return '▰'.repeat(filled) + '▱'.repeat(size - filled);
}

export function buildLetterboxdUrl(item: {
  title: string;
  originalTitle?: string | null;
  year: number | null;
  letterboxdUri: string | null;
  tmdbId: number | null;
}): string {
  return (
    item.letterboxdUri ||
    (item.tmdbId
      ? `https://letterboxd.com/tmdb/${item.tmdbId}`
      : `https://letterboxd.com/search/${encodeURIComponent(
          `${item.originalTitle || item.title}${item.year ? ` ${item.year}` : ''}`
        )}/`)
  );
}

export function formatMovieCardHtml(
  movie: MovieCardData,
  includeTrailerLink: boolean = true,
  reason?: string | null,
  statusBanner?: string | null
): string {
  const titleLine = movie.year
    ? `🎬 <b>${escapeHtml(movie.title)}</b> (${movie.year})`
    : `🎬 <b>${escapeHtml(movie.title)}</b>`;

  const lines: string[] = [titleLine];

  if (
    movie.originalTitle &&
    movie.originalTitle.trim().toLowerCase() !== movie.title.trim().toLowerCase()
  ) {
    lines.push(`<i>${escapeHtml(movie.originalTitle)}</i>`);
  }

  const metaParts: string[] = [];
  if (movie.genres && movie.genres.length > 0) {
    metaParts.push(`🎭 ${escapeHtml(movie.genres.join(', '))}`);
  }
  if (movie.runtime) {
    metaParts.push(`⏱ ${formatRuntime(movie.runtime)}`);
  }
  if (movie.tmdbRating) {
    metaParts.push(`⭐ ${movie.tmdbRating}`);
  }

  if (metaParts.length > 0) {
    lines.push(metaParts.join('  •  '));
  }

  if (reason) {
    lines.push(`🎯 <i>${escapeHtml(reason)}</i>`);
  }

  if (movie.overview) {
    const maxOverviewLen = includeTrailerLink ? 600 : 580;
    const truncated =
      movie.overview.length > maxOverviewLen
        ? `${movie.overview.slice(0, maxOverviewLen).trim()}…`
        : movie.overview;
    if (truncated.length > 220) {
      lines.push(`\n<blockquote expandable>${escapeHtml(truncated)}</blockquote>`);
    } else {
      lines.push(`\n<blockquote>${escapeHtml(truncated)}</blockquote>`);
    }
  } else if (movie.tmdbStatus !== 'matched') {
    lines.push('\n<i>Описание из TMDB недоступно.</i>');
  }

  const links: string[] = [];
  if (includeTrailerLink && movie.trailerUrl) {
    links.push(`▶️ <a href="${escapeHtml(movie.trailerUrl)}">Трейлер</a>`);
  }

  const letterboxdUrl = buildLetterboxdUrl(movie);
  links.push(`🔗 <a href="${escapeHtml(letterboxdUrl)}">Letterboxd</a>`);
  lines.push(`\n${links.join('  •  ')}`);

  if (statusBanner) {
    lines.push(`\n<blockquote>${statusBanner}</blockquote>`);
  }

  return lines.join('\n');
}

export function formatMainMenuHtml(
  firstName?: string,
  stats?: MainMenuStats
): string {
  const greeting = firstName ? `, ${escapeHtml(firstName)}` : '';
  const parts: string[] = [
    '🍿 <b>Movie Night Bot</b>',
    `Привет${greeting}! Что смотрим сегодня?`,
  ];

  if (stats) {
    if (stats.watchlistCount === 0 && stats.watchedCount === 0) {
      parts.push(
        '<blockquote>💡 Привяжите профиль <b>Letterboxd</b> в один клик или начните со случайного подбора.</blockquote>'
      );
    } else {
      const dashLines: string[] = [
        `🎞 Watchlist: <b>${stats.watchlistCount}</b>  •  ✅ Просмотрено: <b>${stats.watchedCount}</b>`,
      ];
      if (stats.ratedCount >= MIN_RATED_FOR_PERSONALIZATION) {
        dashLines.push(
          `🧠 Подбор «Для вас»: <b>активен</b> (${stats.ratedCount} оценок)`
        );
      } else {
        const needMore = MIN_RATED_FOR_PERSONALIZATION - stats.ratedCount;
        dashLines.push(`🧠 До умного подбора: ещё <b>${needMore}</b> оценки`);
      }
      if (stats.unratedCount > 0) {
        dashLines.push(`⭐ Ждут оценки: <b>${stats.unratedCount}</b>`);
      }
      parts.push(`<blockquote>${dashLines.join('\n')}</blockquote>`);
    }
  }

  return parts.join('\n\n');
}

export function formatSettingsHtml(settings: UserSettings): string {
  const excluded =
    settings.excludedGenres.length > 0
      ? escapeHtml(settings.excludedGenres.join(', '))
      : 'Нет';
  const runtime = settings.maxRuntime
    ? `до ${formatRuntime(settings.maxRuntime)}`
    : 'Любой';

  let period = 'Любой';
  if (settings.releaseYearFrom && settings.releaseYearTo) {
    period = `${settings.releaseYearFrom}–${settings.releaseYearTo}`;
  } else if (settings.releaseYearFrom) {
    period = `с ${settings.releaseYearFrom} г.`;
  } else if (settings.releaseYearTo) {
    period = `до ${settings.releaseYearTo} г.`;
  }

  const rating = settings.minRating ? `от ${settings.minRating}/10` : 'Любой';
  const diversity = settings.genreDiversity ? 'Вкл' : 'Выкл';
  const watchedDate = settings.showWatchedDate ? 'Вкл' : 'Выкл';

  const block = [
    `🚫 <b>Исключённые жанры:</b> ${excluded}`,
    `⏱ <b>Длительность:</b> ${runtime}`,
    `📅 <b>Годы выпуска:</b> ${period}`,
    `⭐ <b>Мин. рейтинг:</b> ${rating}`,
    `🎲 <b>Разнообразие жанров:</b> ${diversity}`,
    `📆 <b>Дата просмотра в истории:</b> ${watchedDate}`,
  ].join('\n');

  return `⚙️ <b>Настройки подбора</b>\n\n<blockquote>${block}</blockquote>`;
}

const HISTORY_TITLES: Record<HistoryCategory, string> = {
  selected: '🎯 Выбранные фильмы',
  watched: '✅ Просмотренные фильмы',
  liked: '👍 Понравившиеся фильмы',
  disliked: '👎 Не понравившиеся фильмы',
};

export function formatHistoryDate(date: Date): string {
  const d = new Date(date);
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const year = d.getUTCFullYear();
  return `${day}.${month}.${year}`;
}

export function formatHistorySummaryHtml(summary: UserHistorySummary): string {
  const blockLines: string[] = [];
  if (summary.letterboxdUsername) {
    const profileUrl = `https://letterboxd.com/${encodeURIComponent(
      summary.letterboxdUsername
    )}/`;
    blockLines.push(
      `🔗 Профиль Letterboxd: <a href="${escapeHtml(profileUrl)}"><b>@${escapeHtml(
        summary.letterboxdUsername
      )}</b></a>`
    );
  }
  blockLines.push(
    `🎞 В Watchlist: <b>${summary.watchlistCount}</b> (Letterboxd: <b>${summary.letterboxdWatchlistCount}</b> • В боте: <b>${summary.botWatchlistCount}</b>)`,
    `🎯 Выбрано на вечер: <b>${summary.selectedCount}</b>`,
    `✅ Просмотрено: <b>${summary.watchedCount}</b> (👍 <b>${summary.likedCount}</b> / 👎 <b>${summary.dislikedCount}</b> • без оценки: <b>${summary.unratedCount}</b>)`
  );
  return `📚 <b>Ваша история</b>\n\n<blockquote>${blockLines.join('\n')}</blockquote>`;
}

export function formatHistoryPageHtml(pageData: HistoryPageResult): string {
  const title = HISTORY_TITLES[pageData.type];
  if (pageData.totalCount === 0 || pageData.items.length === 0) {
    return `<b>${title}</b>\n\n<i>Пока пусто.</i>`;
  }

  const startIndex = (pageData.page - 1) * pageData.pageSize;
  const header = `<b>${title}</b> (стр. ${pageData.page} из ${pageData.totalPages}, всего: ${pageData.totalCount})\n`;

  const lines = pageData.items.map((item, idx) => {
    const num = startIndex + idx + 1;
    const yearStr = item.year ? ` (${item.year})` : '';
    const url = buildLetterboxdUrl(item);
    const titleLink = `<a href="${escapeHtml(url)}"><b>${escapeHtml(item.title)}</b></a>`;

    let ratingPrefix = '';
    if (pageData.type === 'watched' && item.reaction) {
      ratingPrefix = item.reaction === 'like' ? '👍 ' : '👎 ';
    }

    const dateSuffix = pageData.showWatchedDate
      ? ` — <i>${formatHistoryDate(item.eventDate)}</i>`
      : '';

    return `${num}. ${ratingPrefix}${titleLink}${yearStr}${dateSuffix}`;
  });

  return `${header}\n${lines.join('\n')}`;
}

export function formatHistoryListHtml(
  type: HistoryCategory,
  items: HistoryRecordItem[],
  showWatchedDate: boolean = false
): string {
  return formatHistoryPageHtml({
    type,
    items,
    totalCount: items.length,
    page: 1,
    totalPages: 1,
    pageSize: Math.max(15, items.length),
    showWatchedDate,
  });
}

export function formatWatchlistPageHtml(pageData: WatchlistPageResult): string {
  if (pageData.totalCount === 0 || pageData.items.length === 0) {
    return '🎞 <b>Ваш Watchlist</b>\n\n<i>Ваш список пока пуст. Отправьте ссылку на свой профиль Letterboxd или добавляйте фильмы кнопкой «➕ Добавить в Watchlist».</i>';
  }

  const startIndex = (pageData.page - 1) * pageData.pageSize;
  const header = [
    `🎞 <b>Ваш Watchlist</b> (стр. ${pageData.page} из ${pageData.totalPages}, всего: ${pageData.totalCount})`,
    `<i>Letterboxd: ${pageData.letterboxdWatchlistCount} • Добавлено в боте (📌): ${pageData.botWatchlistCount}</i>\n`,
  ].join('\n');

  const lines = pageData.items.map((movie, idx) => {
    const num = startIndex + idx + 1;
    const yearStr = movie.year ? ` (${movie.year})` : '';
    const url = buildLetterboxdUrl(movie);
    const sourceBadge = movie.source === 'bot' ? '📌 ' : '';
    return `${num}. ${sourceBadge}<a href="${escapeHtml(url)}"><b>${escapeHtml(movie.title)}</b></a>${yearStr}`;
  });

  return `${header}\n${lines.join('\n')}`;
}

export function formatRateableMovieHtml(view: RateableMovieView): string {
  const { entry, index, totalCount } = view;
  const yearStr = entry.year ? ` (${entry.year})` : '';
  const letterboxdUrl = buildLetterboxdUrl(entry);

  return [
    `⭐ <b>Фильмы без оценки</b> (${index + 1} из ${totalCount})\n`,
    `🎬 <a href="${escapeHtml(letterboxdUrl)}"><b>${escapeHtml(entry.title)}</b></a>${yearStr}`,
    `\nОцените просмотренный фильм:`,
  ].join('\n');
}

export function formatTasteHtml(profile: ITasteProfile): string {
  const lines: string[] = [
    '🧠 <b>Ваш вкус</b>\n',
    `📊 Оценено фильмов: <b>${profile.ratedCount}</b>`,
  ];

  const likedGenres = profile.genreWeights
    .filter((g) => g.w > 0 && TMDB_ID_TO_GENRE_NAME[g.id])
    .slice(0, 4)
    .map(
      (g) =>
        `<code>${buildBar(g.w)}</code>  ${escapeHtml(capitalize(TMDB_ID_TO_GENRE_NAME[g.id]))}`
    );

  const dislikedGenres = [...profile.genreWeights]
    .filter((g) => g.w < 0 && TMDB_ID_TO_GENRE_NAME[g.id])
    .sort((a, b) => a.w - b.w)
    .slice(0, 3)
    .map(
      (g) =>
        `<code>${buildBar(g.w)}</code>  ${escapeHtml(capitalize(TMDB_ID_TO_GENRE_NAME[g.id]))}`
    );

  if (likedGenres.length > 0) {
    lines.push(`\n👍 <b>Любите:</b>\n<blockquote>${likedGenres.join('\n')}</blockquote>`);
  }
  if (dislikedGenres.length > 0) {
    lines.push(
      `\n👎 <b>Не очень:</b>\n<blockquote>${dislikedGenres.join('\n')}</blockquote>`
    );
  }

  if (profile.ratedCount < MIN_RATED_FOR_PERSONALIZATION) {
    const filled = Math.min(MIN_RATED_FOR_PERSONALIZATION, profile.ratedCount);
    const progressBar =
      '▰'.repeat(filled) + '▱'.repeat(MIN_RATED_FOR_PERSONALIZATION - filled);
    lines.push(
      `\n<code>${progressBar}</code> <b>${profile.ratedCount} из ${MIN_RATED_FOR_PERSONALIZATION}</b>`,
      `💡 <i>Оцените ещё ${MIN_RATED_FOR_PERSONALIZATION - profile.ratedCount} фильмов (⭐ Оценить фильмы в /history), чтобы рекомендации стали персональными.</i>`
    );
  }

  return lines.join('\n');
}
