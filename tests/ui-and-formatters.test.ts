import { SmartKeyboard } from '../src/bot/uiKit';
import {
  formatMovieCardHtml,
  formatRuntime,
  formatTasteHtml,
} from '../src/bot/formatters';
import { MovieCardData } from '../src/services/tmdb.service';
import { ITasteProfile } from '../src/models/User';

describe('UI Kit & Formatters', () => {
  describe('SmartKeyboard', () => {
    it('supports native style, disabled, copy_text, and force_reply on InlineKeyboardMarkup', () => {
      const markup = new SmartKeyboard()
        .callback('А давай!', 'rec:accept:w:123456789012', { style: 'success' })
        .callback('Что-то другое', 'rec:skip:w:123456789012', { style: 'primary' })
        .row()
        .callback('Уже смотрел(а)', 'rec:watched:w:123456789012', { style: 'danger' })
        .row()
        .disabled('🍿 Выбрано на вечер')
        .copyText('📋 Скопировать', 'Inception (2010)')
        .forceReply(true)
        .toMarkup();

      expect(markup.force_reply).toBe(true);
      expect(markup.inline_keyboard[0][0]).toMatchObject({
        text: 'А давай!',
        callback_data: 'rec:accept:w:123456789012',
        style: 'success',
      });
      expect(markup.inline_keyboard[0][1]).toMatchObject({
        text: 'Что-то другое',
        callback_data: 'rec:skip:w:123456789012',
        style: 'primary',
      });
      expect(markup.inline_keyboard[1][0]).toMatchObject({
        text: 'Уже смотрел(а)',
        style: 'danger',
      });
      expect(markup.inline_keyboard[2][0]).toMatchObject({
        text: '🍿 Выбрано на вечер',
        disabled: {},
      });
      expect(markup.inline_keyboard[2][1]).toMatchObject({
        text: '📋 Скопировать',
        copy_text: { text: 'Inception (2010)' },
      });
    });

    it('hides paginationRow when totalPages <= 1 and renders 3 buttons when totalPages > 1', () => {
      const singlePage = new SmartKeyboard()
        .paginationRow(1, 1, 'prev:0', 'next:2')
        .callback('⬅️ История', 'hist:summary')
        .toMarkup();

      expect(singlePage.inline_keyboard).toHaveLength(1);
      expect(singlePage.inline_keyboard[0][0]).toMatchObject({
        text: '⬅️ История',
      });

      const multiPage = new SmartKeyboard()
        .paginationRow(2, 5, 'prev:1', 'next:3')
        .toMarkup();

      expect(multiPage.inline_keyboard).toHaveLength(1);
      expect(multiPage.inline_keyboard[0]).toHaveLength(3);
      expect(multiPage.inline_keyboard[0][0]).toMatchObject({
        text: '⬅️',
        callback_data: 'prev:1',
      });
      expect(multiPage.inline_keyboard[0][1]).toMatchObject({
        text: '2 / 5',
        disabled: {},
      });
      expect(multiPage.inline_keyboard[0][2]).toMatchObject({
        text: '➡️',
        callback_data: 'next:3',
      });
    });
  });

  describe('formatRuntime', () => {
    it('formats runtime cleanly in minutes and hours', () => {
      expect(formatRuntime(45)).toBe('45 мин');
      expect(formatRuntime(120)).toBe('2 ч');
      expect(formatRuntime(139)).toBe('2 ч 19 мин');
    });
  });

  describe('formatMovieCardHtml', () => {
    const baseMovie: MovieCardData = {
      id: 'abcdef123456',
      title: 'Бойцовский клуб',
      originalTitle: 'Fight Club',
      year: 1999,
      letterboxdUri: 'https://letterboxd.com/film/fight-club/',
      tmdbId: 550,
      overview: 'Короткое описание фильма.',
      genres: ['Драма', 'Триллер'],
      genreIds: [18, 53],
      runtime: 139,
      tmdbRating: 8.4,
      posterUrl: null,
      trailerUrl: 'https://www.youtube.com/watch?v=SUXWAEX2jlg',
      tmdbStatus: 'matched',
    };

    it('renders regular <blockquote> for short overview, runtime, originalTitle, reason and statusBanner', () => {
      const html = formatMovieCardHtml(
        baseMovie,
        true,
        'вам нравятся драма и триллер',
        '🍿 <b>Выбрано на вечер!</b>'
      );

      expect(html).toContain('🎬 <b>Бойцовский клуб</b> (1999)');
      expect(html).toContain('<i>Fight Club</i>');
      expect(html).toContain('⏱ 2 ч 19 мин');
      expect(html).toContain('⭐ 8.4');
      expect(html).toContain('🎯 <i>вам нравятся драма и триллер</i>');
      expect(html).toContain('<blockquote>Короткое описание фильма.</blockquote>');
      expect(html).not.toContain('<blockquote expandable>');
      expect(html).toContain('<blockquote>🍿 <b>Выбрано на вечер!</b></blockquote>');
    });

    it('renders <blockquote expandable> when overview exceeds 220 characters', () => {
      const longOverview = 'А'.repeat(250);
      const html = formatMovieCardHtml({
        ...baseMovie,
        overview: longOverview,
      });

      expect(html).toContain(`<blockquote expandable>${longOverview}</blockquote>`);
    });
  });

  describe('formatTasteHtml', () => {
    it('renders genre bars and remaining rating count below cold-start threshold', () => {
      const profile: ITasteProfile = {
        genreWeights: [
          { id: 18, w: 0.8 },
          { id: 27, w: -0.6 },
        ],
        seedTmdbIds: [],
        ratedCount: 2,
        computedAt: new Date(),
        implicit: {},
      };

      const html = formatTasteHtml(profile);
      expect(html).toContain('▰');
      expect(html).toContain('<b>2 из 5</b>');
      expect(html).toContain('Оцените ещё 3 фильмов');
      expect(html).toContain('Драма');
      expect(html).toContain('Ужасы');
    });
  });
});
