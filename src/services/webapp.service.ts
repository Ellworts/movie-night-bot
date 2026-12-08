import { Api } from 'grammy';
import {
  buildMovieId,
  IDeckShortlistEntry,
  ISelectedEntry,
  IWatchedEntry,
  ReactionType,
} from '../models/User';
import { UserService, userService } from './user.service';
import {
  MovieCardData,
  TmdbDiscoverCandidate,
  TmdbService,
  tmdbService,
  TMDB_GENRE_NAME_TO_ID,
} from './tmdb.service';
import {
  MIN_RATED_FOR_PERSONALIZATION,
  TasteService,
  tasteService,
} from './taste.service';
import {
  RecommendationMode,
  RecommendationService,
} from './recommendation.service';
import {
  FeedbackQueueManager,
  feedbackQueueManager,
} from '../queues/feedback.queue';
import { formatMovieCardHtml } from '../bot/formatters';
import { SmartKeyboard } from '../bot/uiKit';
import { logger } from '../utils/logger';

export function computeHue(id: string): number {
  const parsed = parseInt(id.slice(0, 4), 16);
  if (Number.isNaN(parsed)) {
    return 210;
  }
  return parsed % 360;
}

export interface DeckFilmDto {
  id: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  genres: string[];
  genreIds: number[];
  runtime: number | null;
  tmdbRating: number | null;
  overview: string | null;
  posterUrl: string | null;
  trailerUrl: string | null;
  letterboxdUri: string | null;
  tmdbId: number | null;
  hue: number;
  reason: string | null;
  inWatchlist: boolean;
}

export interface DeckResponseDto {
  films: DeckFilmDto[];
  shortlistCount: number;
  watchlistCount: number;
  watchedCount: number;
  mode: RecommendationMode;
}

export interface DecisionInput {
  film_id: string;
  action: 'go' | 'skip' | 'seen' | 'watch' | 'unwatch' | 'unshortlist';
  reaction?: ReactionType | null;
  film?: Partial<DeckFilmDto>;
}

export interface DecisionResponseDto {
  ok: true;
  shortlistCount: number;
  watchlistCount: number;
  watchedCount: number;
}

export interface SummaryResponseDto {
  shortlist: IDeckShortlistEntry[];
  watchlist: Array<{
    id: string;
    title: string;
    year: number | null;
    letterboxdUri: string | null;
    tmdbId: number | null;
    source: 'letterboxd' | 'bot';
  }>;
  watched: Array<{
    id: string;
    title: string;
    year: number | null;
    letterboxdUri: string | null;
    tmdbId: number | null;
    reaction: ReactionType | null;
  }>;
  counts: {
    shortlist: number;
    watchlist: number;
    watched: number;
    liked: number;
    disliked: number;
  };
}

export type PickWinnerOutcome =
  | { status: 'ok'; winner: IDeckShortlistEntry }
  | { status: 'empty_shortlist' }
  | { status: 'not_found' };

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export class WebAppService {
  private readonly users: UserService;
  private readonly tmdb: TmdbService;
  private readonly taste: TasteService;
  private readonly queue: FeedbackQueueManager;

  constructor(
    users: UserService = userService,
    tmdb: TmdbService = tmdbService,
    taste: TasteService = tasteService,
    queue: FeedbackQueueManager = feedbackQueueManager
  ) {
    this.users = users;
    this.tmdb = tmdb;
    this.taste = taste;
    this.queue = queue;
  }

  private toDto(
    card: MovieCardData,
    reason: string | null,
    inWatchlist: boolean
  ): DeckFilmDto {
    return {
      id: card.id,
      title: card.title,
      originalTitle: card.originalTitle,
      year: card.year,
      genres: card.genres,
      genreIds: card.genreIds,
      runtime: card.runtime,
      tmdbRating: card.tmdbRating,
      overview: card.overview,
      posterUrl: card.posterUrl,
      trailerUrl: card.trailerUrl,
      letterboxdUri: card.letterboxdUri,
      tmdbId: card.tmdbId,
      hue: computeHue(card.id),
      reason,
      inWatchlist,
    };
  }

  public async getDeck(
    telegramId: number,
    mode: RecommendationMode = 'smart',
    requestedLimit: number = 8,
    clientExcludeIds: string[] = []
  ): Promise<DeckResponseDto> {
    const limit = Math.min(Math.max(1, requestedLimit), 12);
    const user = await this.users.findOrCreateUser({ telegramId });
    const session = this.users.getSession(telegramId);
    const profile = this.taste.getProfile(user);
    const isPersonalized = profile.ratedCount >= MIN_RATED_FOR_PERSONALIZATION;

    const shortlist = user.deckShortlist || [];
    const shortlistIds = new Set(shortlist.map((s) => s.id));
    const watchedIds = new Set(user.watched.map((w) => w.id));
    const watchlistIds = new Set(user.watchlist.map((w) => w.id));

    const excluded = new Set<string>([
      ...watchedIds,
      ...shortlistIds,
      ...session.shownIds,
      ...clientExcludeIds,
    ]);

    const films: DeckFilmDto[] = [];

    if (mode === 'watchlist') {
      const candidates = shuffleArray(
        user.watchlist.filter((entry) => {
          if (excluded.has(entry.id)) {
            return false;
          }
          if (
            user.settings.releaseYearFrom !== null &&
            (entry.year === null || entry.year < user.settings.releaseYearFrom)
          ) {
            return false;
          }
          if (
            user.settings.releaseYearTo !== null &&
            (entry.year === null || entry.year > user.settings.releaseYearTo)
          ) {
            return false;
          }
          return true;
        })
      ).slice(0, limit + 4);

      const resolvedCards: MovieCardData[] = [];
      for (let i = 0; i < candidates.length; i += 4) {
        const batch = candidates.slice(i, i + 4);
        const batchResolved = await Promise.all(
          batch.map((entry) => this.tmdb.resolveWatchlistMovie(entry))
        );
        for (const card of batchResolved) {
          if (RecommendationService.matchesSettings(card, user.settings)) {
            resolvedCards.push(card);
          }
        }
      }

      const ordered = isPersonalized
        ? [...resolvedCards].sort((a, b) => {
            const sa =
              TasteService.scoreCandidate(a.genreIds, a.tmdbRating, profile) +
              (Math.random() - 0.5) * 0.15;
            const sb =
              TasteService.scoreCandidate(b.genreIds, b.tmdbRating, profile) +
              (Math.random() - 0.5) * 0.15;
            return sb - sa;
          })
        : resolvedCards;

      for (const card of ordered.slice(0, limit)) {
        const reason = isPersonalized
          ? TasteService.explain(card.genreIds, profile)
          : null;
        films.push(this.toDto(card, reason, true));
      }

      return {
        films,
        shortlistCount: shortlist.length,
        watchlistCount: user.watchlist.length,
        watchedCount: user.watched.length,
        mode,
      };
    }

    // 'smart' and 'random' modes: exclude watchlist too as requested in prompt.md
    for (const id of watchlistIds) {
      excluded.add(id);
    }

    const watchedTmdbIds = new Set<number>(
      user.watched.map((w) => w.tmdbId).filter((id): id is number => id !== null)
    );
    const excludedGenreIds = new Set<number>(
      user.settings.excludedGenres
        .map((g) => TMDB_GENRE_NAME_TO_ID[g.toLowerCase()])
        .filter((id): id is number => Boolean(id))
    );

    type SmartCandidate = TmdbDiscoverCandidate & { fromSeedId?: number };
    const candidateByTmdbId = new Map<number, SmartCandidate>();

    if (mode === 'smart' && isPersonalized) {
      const seedsPool = shuffleArray(profile.seedTmdbIds).slice(0, 2);
      const topPositiveGenreIds = profile.genreWeights
        .filter((g) => g.w > 0.1)
        .slice(0, 3)
        .map((g) => g.id);

      const [seedGroups, discoverList] = await Promise.all([
        Promise.all(
          seedsPool.map(async (seedId) => ({
            seedId,
            items: await this.tmdb.fetchRecommendations(seedId),
          }))
        ),
        this.tmdb.discoverCandidates(user.settings, Math.random, topPositiveGenreIds),
      ]);

      for (const group of seedGroups) {
        for (const item of group.items) {
          if (!candidateByTmdbId.has(item.tmdbId)) {
            candidateByTmdbId.set(item.tmdbId, {
              ...item,
              fromSeedId: group.seedId,
            });
          }
        }
      }
      for (const item of discoverList) {
        if (!candidateByTmdbId.has(item.tmdbId)) {
          candidateByTmdbId.set(item.tmdbId, item);
        }
      }
    } else {
      const discoverList = await this.tmdb.discoverCandidates(user.settings, Math.random);
      for (const item of discoverList) {
        if (!candidateByTmdbId.has(item.tmdbId)) {
          candidateByTmdbId.set(item.tmdbId, item);
        }
      }
    }

    const filteredCandidates = Array.from(candidateByTmdbId.values()).filter((c) => {
      if (watchedTmdbIds.has(c.tmdbId)) {
        return false;
      }
      const id1 = buildMovieId(c.title, c.year);
      if (excluded.has(id1)) {
        return false;
      }
      if (c.originalTitle) {
        const id2 = buildMovieId(c.originalTitle, c.year);
        if (excluded.has(id2)) {
          return false;
        }
      }
      if (excludedGenreIds.size > 0 && c.genreIds.some((gid) => excludedGenreIds.has(gid))) {
        return false;
      }
      if (
        user.settings.releaseYearFrom !== null &&
        (c.year === null || c.year < user.settings.releaseYearFrom)
      ) {
        return false;
      }
      if (
        user.settings.releaseYearTo !== null &&
        (c.year === null || c.year > user.settings.releaseYearTo)
      ) {
        return false;
      }
      return true;
    });

    const rankedCandidates =
      mode === 'smart' && isPersonalized
        ? [...filteredCandidates].sort((a, b) => {
            const sa =
              TasteService.scoreCandidate(a.genreIds, null, profile) +
              (a.fromSeedId ? 0.15 : 0) +
              (Math.random() - 0.5) * 0.15;
            const sb =
              TasteService.scoreCandidate(b.genreIds, null, profile) +
              (b.fromSeedId ? 0.15 : 0) +
              (Math.random() - 0.5) * 0.15;
            return sb - sa;
          })
        : shuffleArray(filteredCandidates);

    const toResolve = rankedCandidates.slice(0, limit + 2);
    const seedTitleMap = new Map<number, string>();
    for (const w of user.watched) {
      if (w.tmdbId) {
        seedTitleMap.set(w.tmdbId, w.title);
      }
    }

    const seenResolvedIds = new Set<string>();
    for (let i = 0; i < toResolve.length && films.length < limit; i += 4) {
      const batch = toResolve.slice(i, i + 4);
      const resolvedBatch = await Promise.all(
        batch.map(async (candidate) => {
          try {
            const card = await this.tmdb.resolveDiscoverMovie(candidate);
            return { candidate, card };
          } catch {
            return null;
          }
        })
      );

      for (const item of resolvedBatch) {
        if (!item || films.length >= limit) {
          continue;
        }
        const { candidate, card } = item;
        if (excluded.has(card.id) || seenResolvedIds.has(card.id)) {
          continue;
        }
        if (!RecommendationService.matchesSettings(card, user.settings)) {
          continue;
        }
        seenResolvedIds.add(card.id);

        let reason: string | null = null;
        if (mode === 'smart' && !isPersonalized) {
          const needMore = MIN_RATED_FOR_PERSONALIZATION - profile.ratedCount;
          reason = `Оцените ещё ${needMore} фильмов для персональной колоды`;
        } else if (isPersonalized) {
          if (candidate.fromSeedId) {
            const seedTitle = seedTitleMap.get(candidate.fromSeedId);
            if (seedTitle) {
              reason = `Похоже на «${seedTitle}»`;
            }
          }
          if (!reason) {
            reason = TasteService.explain(card.genreIds, profile);
          }
        }

        films.push(this.toDto(card, reason, false));
      }
    }

    return {
      films,
      shortlistCount: shortlist.length,
      watchlistCount: user.watchlist.length,
      watchedCount: user.watched.length,
      mode,
    };
  }

  private resolveFilmPayload(
    user: {
      watchlist: Array<{
        id: string;
        title: string;
        year: number | null;
        letterboxdUri: string | null;
        tmdbId: number | null;
      }>;
      watched: IWatchedEntry[];
      deckShortlist?: IDeckShortlistEntry[];
    },
    input: DecisionInput
  ): IDeckShortlistEntry | null {
    const cached = this.tmdb.getCachedMovie(input.film_id);
    if (cached) {
      return {
        id: cached.id,
        title: cached.title,
        originalTitle: cached.originalTitle,
        year: cached.year,
        genres: cached.genres,
        genreIds: cached.genreIds,
        runtime: cached.runtime,
        tmdbRating: cached.tmdbRating,
        overview: cached.overview,
        posterUrl: cached.posterUrl,
        trailerUrl: cached.trailerUrl,
        letterboxdUri: cached.letterboxdUri,
        tmdbId: cached.tmdbId,
        hue: computeHue(cached.id),
        addedAt: new Date(),
      };
    }

    const fromShortlist = (user.deckShortlist || []).find(
      (s) => s.id === input.film_id
    );
    if (fromShortlist) {
      return fromShortlist;
    }

    const fromWatchlist = user.watchlist.find((w) => w.id === input.film_id);
    if (fromWatchlist) {
      return {
        id: fromWatchlist.id,
        title: fromWatchlist.title,
        originalTitle: fromWatchlist.title,
        year: fromWatchlist.year,
        genres: input.film?.genres || [],
        genreIds: input.film?.genreIds || [],
        runtime: input.film?.runtime ?? null,
        tmdbRating: input.film?.tmdbRating ?? null,
        overview: input.film?.overview ?? null,
        posterUrl: input.film?.posterUrl ?? null,
        trailerUrl: input.film?.trailerUrl ?? null,
        letterboxdUri: fromWatchlist.letterboxdUri,
        tmdbId: fromWatchlist.tmdbId,
        hue: computeHue(fromWatchlist.id),
        addedAt: new Date(),
      };
    }

    const fromWatched = user.watched.find((w) => w.id === input.film_id);
    if (fromWatched) {
      return {
        id: fromWatched.id,
        title: fromWatched.title,
        originalTitle: fromWatched.title,
        year: fromWatched.year,
        genres: input.film?.genres || [],
        genreIds: fromWatched.genreIds || input.film?.genreIds || [],
        runtime: input.film?.runtime ?? null,
        tmdbRating: input.film?.tmdbRating ?? null,
        overview: input.film?.overview ?? null,
        posterUrl: input.film?.posterUrl ?? null,
        trailerUrl: input.film?.trailerUrl ?? null,
        letterboxdUri: fromWatched.letterboxdUri,
        tmdbId: fromWatched.tmdbId,
        hue: computeHue(fromWatched.id),
        addedAt: new Date(),
      };
    }

    if (input.film && typeof input.film.title === 'string' && input.film.title.trim()) {
      return {
        id: input.film_id,
        title: input.film.title.trim(),
        originalTitle: input.film.originalTitle ?? null,
        year: input.film.year ?? null,
        genres: Array.isArray(input.film.genres) ? input.film.genres : [],
        genreIds: Array.isArray(input.film.genreIds) ? input.film.genreIds : [],
        runtime: input.film.runtime ?? null,
        tmdbRating: input.film.tmdbRating ?? null,
        overview: input.film.overview ?? null,
        posterUrl: input.film.posterUrl ?? null,
        trailerUrl: input.film.trailerUrl ?? null,
        letterboxdUri: input.film.letterboxdUri ?? null,
        tmdbId: input.film.tmdbId ?? null,
        hue: input.film.hue ?? computeHue(input.film_id),
        addedAt: new Date(),
      };
    }

    return null;
  }

  public async recordDecision(
    telegramId: number,
    input: DecisionInput
  ): Promise<DecisionResponseDto | null> {
    const user = await this.users.findOrCreateUser({ telegramId });

    if (!user.deckShortlist) {
      user.deckShortlist = [];
    }

    if (input.action === 'unwatch') {
      const prevLen = user.watchlist.length;
      user.watchlist = user.watchlist.filter((w) => w.id !== input.film_id);
      if (user.watchlist.length !== prevLen) {
        await user.save();
      }
      return {
        ok: true,
        shortlistCount: user.deckShortlist.length,
        watchlistCount: user.watchlist.length,
        watchedCount: user.watched.length,
      };
    }

    if (input.action === 'unshortlist') {
      const prevLen = user.deckShortlist.length;
      user.deckShortlist = user.deckShortlist.filter((s) => s.id !== input.film_id);
      if (user.deckShortlist.length !== prevLen) {
        await user.save();
      }
      return {
        ok: true,
        shortlistCount: user.deckShortlist.length,
        watchlistCount: user.watchlist.length,
        watchedCount: user.watched.length,
      };
    }

    const resolved = this.resolveFilmPayload(user, input);
    if (!resolved) {
      return null;
    }

    const wasAlreadyWatched = user.watched.some((w) => w.id === resolved.id);
    if (!(input.action === 'seen' && wasAlreadyWatched)) {
      this.users.recordShownInSession(telegramId, resolved.id, resolved.genres);
    }

    if (input.action === 'go') {
      const alreadyInShortlist = user.deckShortlist.some((s) => s.id === resolved.id);
      if (!alreadyInShortlist) {
        user.deckShortlist.push({
          ...resolved,
          addedAt: new Date(),
        });
        await user.save();
        if (resolved.genreIds.length > 0) {
          void this.taste.recordImplicit(telegramId, resolved.genreIds, 0.3);
        }
      }
    } else if (input.action === 'skip') {
      const prevLen = user.deckShortlist.length;
      user.deckShortlist = user.deckShortlist.filter((s) => s.id !== resolved.id);
      if (user.deckShortlist.length !== prevLen) {
        await user.save();
      }
      if (resolved.genreIds.length > 0) {
        void this.taste.recordImplicit(telegramId, resolved.genreIds, -0.1);
      }
    } else if (input.action === 'watch') {
      let modified = false;
      const prevShortlistLen = user.deckShortlist.length;
      user.deckShortlist = user.deckShortlist.filter((s) => s.id !== resolved.id);
      if (user.deckShortlist.length !== prevShortlistLen) {
        modified = true;
      }

      const alreadyWatched = user.watched.some((w) => w.id === resolved.id);
      const alreadyInWatchlist = user.watchlist.some((w) => w.id === resolved.id);

      if (!alreadyWatched && !alreadyInWatchlist) {
        user.watchlist.push({
          id: resolved.id,
          title: resolved.title,
          year: resolved.year,
          letterboxdUri: resolved.letterboxdUri,
          tmdbId: resolved.tmdbId,
          source: 'bot',
        });
        modified = true;
      }

      if (modified) {
        await user.save();
      }
    } else if (input.action === 'seen') {
      user.watchlist = user.watchlist.filter((w) => w.id !== resolved.id);
      user.deckShortlist = user.deckShortlist.filter((s) => s.id !== resolved.id);

      const existingWatched = user.watched.find((w) => w.id === resolved.id);
      if (existingWatched) {
        if (input.reaction !== undefined) {
          existingWatched.reaction = input.reaction;
        }
        if (!existingWatched.tmdbId && resolved.tmdbId) {
          existingWatched.tmdbId = resolved.tmdbId;
        }
        if ((!existingWatched.genreIds || existingWatched.genreIds.length === 0) && resolved.genreIds.length > 0) {
          existingWatched.genreIds = resolved.genreIds;
        }
      } else {
        const entry: IWatchedEntry = {
          id: resolved.id,
          title: resolved.title,
          year: resolved.year,
          letterboxdUri: resolved.letterboxdUri,
          tmdbId: resolved.tmdbId,
          genreIds: resolved.genreIds.length > 0 ? resolved.genreIds : undefined,
          reaction: input.reaction ?? null,
          watchedAt: new Date(),
        };
        user.watched.push(entry);
      }

      await user.save();
      this.taste.refreshInBackground(telegramId);
    }

    return {
      ok: true,
      shortlistCount: user.deckShortlist.length,
      watchlistCount: user.watchlist.length,
      watchedCount: user.watched.length,
    };
  }

  public async getSummary(telegramId: number): Promise<SummaryResponseDto> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const shortlist = [...(user.deckShortlist || [])].reverse();
    const watchlist = [...user.watchlist].reverse().slice(0, 250).map((w) => ({
      id: w.id,
      title: w.title,
      year: w.year,
      letterboxdUri: w.letterboxdUri,
      tmdbId: w.tmdbId,
      source: w.source ?? 'letterboxd',
    }));
    const watched = [...user.watched].reverse().slice(0, 250).map((w) => ({
      id: w.id,
      title: w.title,
      year: w.year,
      letterboxdUri: w.letterboxdUri,
      tmdbId: w.tmdbId,
      reaction: w.reaction,
    }));

    let liked = 0;
    let disliked = 0;
    for (const w of user.watched) {
      if (w.reaction === 'like') liked++;
      else if (w.reaction === 'dislike') disliked++;
    }

    return {
      shortlist,
      watchlist,
      watched,
      counts: {
        shortlist: shortlist.length,
        watchlist: user.watchlist.length,
        watched: user.watched.length,
        liked,
        disliked,
      },
    };
  }

  public async pickWinner(
    telegramId: number,
    filmId?: string,
    telegramApi?: Pick<Api, 'sendMessage' | 'sendPhoto'> | null
  ): Promise<PickWinnerOutcome> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const shortlist = user.deckShortlist || [];

    if (shortlist.length === 0) {
      return { status: 'empty_shortlist' };
    }

    let winner: IDeckShortlistEntry | undefined;
    if (filmId) {
      winner = shortlist.find((s) => s.id === filmId);
      if (!winner) {
        return { status: 'not_found' };
      }
    } else {
      winner = shortlist[Math.floor(Math.random() * shortlist.length)];
    }

    const now = new Date();
    const existingSel = user.selected.find((s) => s.id === winner!.id);
    if (existingSel) {
      existingSel.selectedAt = now;
      existingSel.notificationSent = false;
    } else {
      const newSel: ISelectedEntry = {
        id: winner.id,
        title: winner.title,
        year: winner.year,
        letterboxdUri: winner.letterboxdUri,
        tmdbId: winner.tmdbId,
        selectedAt: now,
        notificationSent: false,
      };
      user.selected.push(newSel);
    }

    await user.save();

    try {
      await this.queue.scheduleFeedbackPrompt({
        telegramId,
        movieId: winner.id,
      });
    } catch (err) {
      logger.warn(
        { err, telegramId, movieId: winner.id },
        'Failed to schedule feedback prompt from Mini App pick'
      );
    }

    if (telegramApi) {
      const cardData: MovieCardData = {
        id: winner.id,
        title: winner.title,
        originalTitle: winner.originalTitle,
        year: winner.year,
        letterboxdUri: winner.letterboxdUri,
        tmdbId: winner.tmdbId,
        overview: winner.overview,
        genres: winner.genres,
        genreIds: winner.genreIds,
        runtime: winner.runtime,
        tmdbRating: winner.tmdbRating,
        posterUrl: winner.posterUrl,
        trailerUrl: winner.trailerUrl,
        tmdbStatus: 'matched',
      };

      const statusBanner =
        '🍿 <b>Выбрано на вечер в Mini App!</b> Через 2 часа спрошу о впечатлениях.';
      const copyTitle = winner.year
        ? `${winner.title} (${winner.year})`
        : winner.title;
      const kb = new SmartKeyboard()
        .copyText('📋 Скопировать название', copyTitle)
        .callback('⬅️ В меню', 'nav:menu')
        .toMarkup();

      try {
        if (winner.trailerUrl) {
          const html = formatMovieCardHtml(cardData, true, null, statusBanner);
          await telegramApi.sendMessage(telegramId, html, {
            parse_mode: 'HTML',
            link_preview_options: {
              is_disabled: false,
              url: winner.trailerUrl,
              prefer_large_media: true,
              show_above_text: true,
            },
            reply_markup: kb,
          });
        } else if (winner.posterUrl) {
          const caption = formatMovieCardHtml(cardData, false, null, statusBanner);
          await telegramApi
            .sendPhoto(telegramId, winner.posterUrl, {
              caption,
              parse_mode: 'HTML',
              reply_markup: kb,
            })
            .catch(() =>
              telegramApi.sendMessage(telegramId, caption, {
                parse_mode: 'HTML',
                link_preview_options: { is_disabled: true },
                reply_markup: kb,
              })
            );
        } else {
          const html = formatMovieCardHtml(cardData, false, null, statusBanner);
          await telegramApi.sendMessage(telegramId, html, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: kb,
          });
        }
      } catch (err) {
        logger.warn({ err, telegramId }, 'Failed to notify Telegram chat on pick');
      }
    }

    return { status: 'ok', winner };
  }

  public async resetDeck(telegramId: number): Promise<{ ok: true }> {
    const user = await this.users.findOrCreateUser({ telegramId });
    user.deckShortlist = [];
    await user.save();
    await this.users.resetSession(telegramId);
    return { ok: true };
  }
}

export const webAppService = new WebAppService();
