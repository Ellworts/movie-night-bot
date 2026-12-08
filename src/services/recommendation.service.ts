import {
  buildMovieId,
  ISelectedEntry,
  IWatchedEntry,
  UserSettings,
} from '../models/User';
import { UserService, userService } from './user.service';
import {
  MIN_RATED_FOR_PERSONALIZATION,
  TasteService,
  tasteService,
} from './taste.service';
import {
  MovieCardData,
  TmdbDiscoverCandidate,
  TmdbService,
  tmdbService,
  TMDB_GENRE_NAME_TO_ID,
  TMDB_ID_TO_GENRE_NAME,
} from './tmdb.service';

export type RecommendationMode = 'watchlist' | 'random' | 'smart';

export type RecommendationOutcome =
  | {
      status: 'ok';
      movie: MovieCardData;
      mode: RecommendationMode;
      reason?: string | null;
      inWatchlist?: boolean;
    }
  | { status: 'empty_watchlist' }
  | { status: 'no_matching_movies' }
  | { status: 'session_exhausted'; totalMatching: number }
  | { status: 'cold_start'; needMore: number };

export class RecommendationService {
  private readonly users: UserService;
  private readonly tmdb: TmdbService;
  private readonly taste: TasteService;

  constructor(
    users: UserService = userService,
    tmdb: TmdbService = tmdbService,
    taste: TasteService = tasteService
  ) {
    this.users = users;
    this.tmdb = tmdb;
    this.taste = taste;
  }

  /**
   * Pure predicate checking whether a movie satisfies user settings.
   */
  public static matchesSettings(
    movie: Pick<
      MovieCardData,
      'year' | 'genres' | 'runtime' | 'tmdbRating' | 'tmdbStatus'
    >,
    settings: UserSettings
  ): boolean {
    if (settings.excludedGenres.length > 0 && movie.genres.length > 0) {
      const excludedLower = new Set(settings.excludedGenres.map((g) => g.toLowerCase()));
      const hasExcluded = movie.genres.some((g) => excludedLower.has(g.toLowerCase()));
      if (hasExcluded) {
        return false;
      }
    }

    if (settings.maxRuntime !== null && settings.maxRuntime > 0) {
      if (movie.runtime !== null && movie.runtime > settings.maxRuntime) {
        return false;
      }
    }

    if (settings.releaseYearFrom !== null) {
      if (movie.year === null || movie.year < settings.releaseYearFrom) {
        return false;
      }
    }
    if (settings.releaseYearTo !== null) {
      if (movie.year === null || movie.year > settings.releaseYearTo) {
        return false;
      }
    }

    if (settings.minRating !== null && settings.minRating > 0) {
      if (movie.tmdbRating !== null && movie.tmdbRating < settings.minRating) {
        return false;
      }
      if (movie.tmdbStatus === 'matched' && movie.tmdbRating === null) {
        return false;
      }
    }

    return true;
  }

  /**
   * Applies genre diversity to narrow down candidates when consecutive recommendations occur.
   */
  public static filterForGenreDiversity<T extends { genres: string[] }>(
    candidates: T[],
    lastGenres: string[],
    enableDiversity: boolean
  ): T[] {
    if (!enableDiversity || lastGenres.length === 0 || candidates.length <= 1) {
      return candidates;
    }

    const lastGenresLower = new Set(lastGenres.map((g) => g.toLowerCase()));

    const completelyDifferent = candidates.filter((movie) => {
      if (!movie.genres || movie.genres.length === 0) {
        return true;
      }
      return !movie.genres.some((g) => lastGenresLower.has(g.toLowerCase()));
    });

    if (completelyDifferent.length > 0) {
      return completelyDifferent;
    }

    const scored = candidates.map((movie) => {
      if (!movie.genres || movie.genres.length === 0) {
        return { movie, ratio: 0 };
      }
      const overlap = movie.genres.filter((g) => lastGenresLower.has(g.toLowerCase())).length;
      const unionSize = new Set([
        ...lastGenresLower,
        ...movie.genres.map((g) => g.toLowerCase()),
      ]).size;
      const ratio = unionSize > 0 ? overlap / unionSize : 0;
      return { movie, ratio };
    });

    const minRatio = Math.min(...scored.map((s) => s.ratio));
    const leastSimilar = scored.filter((s) => s.ratio <= minRatio + 0.01).map((s) => s.movie);

    return leastSimilar.length > 0 ? leastSimilar : candidates;
  }

  /**
   * Picks a random movie from the user's Letterboxd Watchlist.
   */
  public async getRecommendation(
    telegramId: number,
    randomFn: () => number = Math.random
  ): Promise<RecommendationOutcome> {
    const user = await this.users.findOrCreateUser({ telegramId });

    if (user.watchlist.length === 0) {
      return { status: 'empty_watchlist' };
    }

    const watchedIdSet = new Set(user.watched.map((w) => w.id));
    const unwatchedEntries = user.watchlist.filter((w) => !watchedIdSet.has(w.id));

    if (unwatchedEntries.length === 0) {
      return { status: 'no_matching_movies' };
    }

    // Filter by releaseYearFrom / releaseYearTo first before calling TMDB
    const yearFiltered = unwatchedEntries.filter((entry) => {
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
    });

    if (yearFiltered.length === 0) {
      return { status: 'no_matching_movies' };
    }

    const session = this.users.getSession(telegramId);
    const sessionCandidates = yearFiltered.filter(
      (entry) => !session.shownIds.has(entry.id)
    );

    if (sessionCandidates.length === 0) {
      return {
        status: 'session_exhausted',
        totalMatching: yearFiltered.length,
      };
    }

    const profile = this.taste.getProfile(user);
    const isPersonalized = profile.ratedCount >= MIN_RATED_FOR_PERSONALIZATION;

    // Try up to 6 candidates to find one matching TMDB settings (genres, runtime, rating)
    const remaining = [...sessionCandidates];
    let fallbackCard: MovieCardData | null = null;
    const personalizedPool: MovieCardData[] = [];

    const maxAttempts = Math.min(remaining.length, 6);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const idx = Math.floor(randomFn() * remaining.length);
      const [entry] = remaining.splice(idx, 1);

      const card = await this.tmdb.resolveWatchlistMovie(entry);
      if (!RecommendationService.matchesSettings(card, user.settings)) {
        session.shownIds.add(card.id);
        continue;
      }

      if (isPersonalized) {
        personalizedPool.push(card);
        if (personalizedPool.length >= 4) {
          break;
        }
        continue;
      }

      // Check genre diversity if we have more candidates to try
      if (
        user.settings.genreDiversity &&
        session.lastGenres.length > 0 &&
        remaining.length > 0 &&
        attempt < maxAttempts - 1
      ) {
        const diverse = RecommendationService.filterForGenreDiversity(
          [card, { genres: [] }],
          session.lastGenres,
          true
        );
        if (!diverse.includes(card)) {
          fallbackCard = card;
          continue;
        }
      }

      this.users.recordShownInSession(telegramId, card.id, card.genres);
      return { status: 'ok', movie: card, mode: 'watchlist', inWatchlist: true };
    }

    if (isPersonalized && personalizedPool.length > 0) {
      const chosen = TasteService.weightedPick(
        personalizedPool.map((card) => ({
          item: card,
          score: TasteService.scoreCandidate(card.genreIds, card.tmdbRating, profile),
        })),
        randomFn
      );
      this.users.recordShownInSession(telegramId, chosen.id, chosen.genres);
      const reason = TasteService.explain(chosen.genreIds, profile);
      return { status: 'ok', movie: chosen, mode: 'watchlist', reason, inWatchlist: true };
    }

    if (fallbackCard) {
      this.users.recordShownInSession(telegramId, fallbackCard.id, fallbackCard.genres);
      return { status: 'ok', movie: fallbackCard, mode: 'watchlist', inWatchlist: true };
    }

    return { status: 'no_matching_movies' };
  }

  /**
   * Picks a random movie outside the user's Watchlist via TMDB Discover.
   */
  public async getDiscoverRecommendation(
    telegramId: number,
    randomFn: () => number = Math.random
  ): Promise<RecommendationOutcome> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const session = this.users.getSession(telegramId);
    const profile = this.taste.getProfile(user);
    const isPersonalized = profile.ratedCount >= MIN_RATED_FOR_PERSONALIZATION;

    const excludedIds = new Set<string>([
      ...user.watched.map((w) => w.id),
      ...user.watchlist.map((w) => w.id),
      ...session.shownIds,
    ]);

    const candidates = await this.tmdb.discoverCandidates(user.settings, randomFn);
    if (candidates.length === 0) {
      return { status: 'no_matching_movies' };
    }

    const availableCandidates = candidates.filter((c) => {
      const id1 = buildMovieId(c.title, c.year);
      if (excludedIds.has(id1)) {
        return false;
      }
      if (c.originalTitle) {
        const id2 = buildMovieId(c.originalTitle, c.year);
        if (excludedIds.has(id2)) {
          return false;
        }
      }
      return true;
    });

    if (availableCandidates.length === 0) {
      return { status: 'no_matching_movies' };
    }

    const candidatesWithGenres = availableCandidates.map((c) => ({
      ...c,
      genres: c.genreIds
        .map((id) => TMDB_ID_TO_GENRE_NAME[id])
        .filter((g): g is string => Boolean(g)),
    }));

    const diversePool = RecommendationService.filterForGenreDiversity(
      candidatesWithGenres,
      session.lastGenres,
      user.settings.genreDiversity
    );

    const chosen = isPersonalized
      ? TasteService.weightedPick(
          diversePool.map((c) => ({
            item: c,
            score: TasteService.scoreCandidate(c.genreIds, null, profile),
          })),
          randomFn,
          8,
          0.6
        )
      : diversePool[Math.floor(randomFn() * diversePool.length)];
    const card = await this.tmdb.resolveDiscoverMovie(chosen);

    this.users.recordShownInSession(telegramId, card.id, card.genres);
    const reason = isPersonalized ? TasteService.explain(card.genreIds, profile) : null;
    return { status: 'ok', movie: card, mode: 'random', reason, inWatchlist: false };
  }

  /**
   * Picks a personalized movie using TMDB seed recommendations and top genre weights.
   */
  public async getSmartRecommendation(
    telegramId: number,
    randomFn: () => number = Math.random
  ): Promise<RecommendationOutcome> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const session = this.users.getSession(telegramId);
    const profile = this.taste.getProfile(user);

    if (profile.ratedCount < MIN_RATED_FOR_PERSONALIZATION) {
      const needMore = MIN_RATED_FOR_PERSONALIZATION - profile.ratedCount;
      const fallback = await this.getDiscoverRecommendation(telegramId, randomFn);
      if (fallback.status === 'ok') {
        return {
          ...fallback,
          mode: 'smart',
          reason: `Оцените ещё ${needMore} фильмов — и подборка станет персональной`,
        };
      }
      return fallback;
    }

    // Pick up to 3 random seeds from seedTmdbIds
    const seedsPool = [...profile.seedTmdbIds];
    const pickedSeeds: number[] = [];
    while (seedsPool.length > 0 && pickedSeeds.length < 3) {
      const idx = Math.floor(randomFn() * seedsPool.length);
      pickedSeeds.push(seedsPool.splice(idx, 1)[0]);
    }

    const topPositiveGenreIds = profile.genreWeights
      .filter((g) => g.w > 0.1)
      .slice(0, 3)
      .map((g) => g.id);

    const [seedResultsList, discoverList] = await Promise.all([
      Promise.all(
        pickedSeeds.map(async (seedId) => ({
          seedId,
          items: await this.tmdb.fetchRecommendations(seedId),
        }))
      ),
      this.tmdb.discoverCandidates(user.settings, randomFn, topPositiveGenreIds),
    ]);

    type SmartCandidate = TmdbDiscoverCandidate & { fromSeedId?: number };
    const candidateByTmdbId = new Map<number, SmartCandidate>();

    for (const seedGroup of seedResultsList) {
      for (const item of seedGroup.items) {
        if (!candidateByTmdbId.has(item.tmdbId)) {
          candidateByTmdbId.set(item.tmdbId, {
            ...item,
            fromSeedId: seedGroup.seedId,
          });
        }
      }
    }

    for (const item of discoverList) {
      if (!candidateByTmdbId.has(item.tmdbId)) {
        candidateByTmdbId.set(item.tmdbId, item);
      }
    }

    const watchedIdSet = new Set<string>(user.watched.map((w) => w.id));
    const watchedTmdbIdSet = new Set<number>(
      user.watched.map((w) => w.tmdbId).filter((id): id is number => id !== null)
    );
    const excludedGenreIdSet = new Set<number>(
      user.settings.excludedGenres
        .map((g) => TMDB_GENRE_NAME_TO_ID[g.toLowerCase()])
        .filter((id): id is number => Boolean(id))
    );

    const filteredCandidates = Array.from(candidateByTmdbId.values()).filter((c) => {
      if (watchedTmdbIdSet.has(c.tmdbId)) {
        return false;
      }
      const id1 = buildMovieId(c.title, c.year);
      if (watchedIdSet.has(id1) || session.shownIds.has(id1)) {
        return false;
      }
      if (c.originalTitle) {
        const id2 = buildMovieId(c.originalTitle, c.year);
        if (watchedIdSet.has(id2) || session.shownIds.has(id2)) {
          return false;
        }
      }
      if (excludedGenreIdSet.size > 0 && c.genreIds.some((gid) => excludedGenreIdSet.has(gid))) {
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

    if (filteredCandidates.length === 0) {
      return { status: 'no_matching_movies' };
    }

    let scoredPool = filteredCandidates.map((candidate) => ({
      item: candidate,
      score:
        TasteService.scoreCandidate(candidate.genreIds, null, profile) +
        (candidate.fromSeedId ? 0.15 : 0),
    }));

    const maxResolveAttempts = Math.min(3, scoredPool.length);
    for (let attempt = 0; attempt < maxResolveAttempts; attempt++) {
      const chosen = TasteService.weightedPick(scoredPool, randomFn, 8, 0.35);
      scoredPool = scoredPool.filter((entry) => entry.item.tmdbId !== chosen.tmdbId);

      const card = await this.tmdb.resolveDiscoverMovie(chosen);
      if (!RecommendationService.matchesSettings(card, user.settings)) {
        continue;
      }

      this.users.recordShownInSession(telegramId, card.id, card.genres);

      let reason: string | null = null;
      if (chosen.fromSeedId) {
        const seedEntry = user.watched.find((w) => w.tmdbId === chosen.fromSeedId);
        if (seedEntry) {
          reason = `Похоже на «${seedEntry.title}», который вам понравился`;
        }
      }
      if (!reason) {
        reason = TasteService.explain(card.genreIds, profile);
      }

      const inWatchlist = user.watchlist.some((w) => w.id === card.id);
      return { status: 'ok', movie: card, mode: 'smart', reason, inWatchlist };
    }

    return { status: 'no_matching_movies' };
  }

  private resolveKnownMovie(
    user: { watchlist: Array<{ id: string; title: string; year: number | null; letterboxdUri: string | null; tmdbId: number | null }> },
    movieId: string
  ): MovieCardData | null {
    const cached = this.tmdb.getCachedMovie(movieId);
    if (cached) {
      return cached;
    }

    const wl = user.watchlist.find((w) => w.id === movieId);
    if (wl) {
      return {
        id: wl.id,
        title: wl.title,
        originalTitle: wl.title,
        year: wl.year,
        letterboxdUri: wl.letterboxdUri,
        tmdbId: wl.tmdbId,
        overview: null,
        genres: [],
        genreIds: [],
        runtime: null,
        tmdbRating: null,
        posterUrl: null,
        trailerUrl: null,
        tmdbStatus: 'not_found',
      };
    }

    return null;
  }

  /**
   * Handles the user clicking «А давай!» on a recommended movie.
   */
  public async acceptRecommendation(
    telegramId: number,
    movieId: string
  ): Promise<{ selection: ISelectedEntry; movie: MovieCardData } | null> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const movie = this.resolveKnownMovie(user, movieId);
    if (!movie) {
      return null;
    }

    const now = new Date();
    let existing = user.selected.find((s) => s.id === movie.id);
    if (existing) {
      existing.selectedAt = now;
      existing.notificationSent = false;
    } else {
      existing = {
        id: movie.id,
        title: movie.title,
        year: movie.year,
        letterboxdUri: movie.letterboxdUri,
        tmdbId: movie.tmdbId,
        selectedAt: now,
        notificationSent: false,
      };
      user.selected.push(existing);
    }

    await user.save();
    return { selection: existing, movie };
  }

  /**
   * Handles the user clicking «Уже смотрел(а)» on a recommended movie.
   */
  public async markAlreadyWatched(
    telegramId: number,
    movieId: string
  ): Promise<{ watchedEntry: IWatchedEntry; movie: MovieCardData } | null> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const movie = this.resolveKnownMovie(user, movieId);
    if (!movie) {
      return null;
    }

    // Remove from watchlist
    user.watchlist = user.watchlist.filter((w) => w.id !== movie.id);

    let entry = user.watched.find((w) => w.id === movie.id);
    if (!entry) {
      entry = {
        id: movie.id,
        title: movie.title,
        year: movie.year,
        letterboxdUri: movie.letterboxdUri,
        tmdbId: movie.tmdbId,
        reaction: null,
        watchedAt: new Date(),
      };
      user.watched.push(entry);
    }

    await user.save();
    return { watchedEntry: entry, movie };
  }

  /**
   * Adds a recommended movie to the user's personal Watchlist.
   */
  public async addToWatchlist(
    telegramId: number,
    movieId: string
  ): Promise<{ movie: MovieCardData; alreadyInWatchlist: boolean } | null> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const movie = this.resolveKnownMovie(user, movieId);
    if (!movie) {
      return null;
    }

    const exists = user.watchlist.some((w) => w.id === movie.id);
    if (exists) {
      return { movie, alreadyInWatchlist: true };
    }

    user.watchlist.push({
      id: movie.id,
      title: movie.title,
      year: movie.year,
      letterboxdUri: movie.letterboxdUri,
      tmdbId: movie.tmdbId,
    });
    await user.save();

    return { movie, alreadyInWatchlist: false };
  }

  /**
   * Removes a movie from the user's personal Watchlist.
   */
  public async removeFromWatchlist(
    telegramId: number,
    movieId: string
  ): Promise<{ movie: MovieCardData; removed: boolean } | null> {
    const user = await this.users.findOrCreateUser({ telegramId });
    const movie = this.resolveKnownMovie(user, movieId);
    if (!movie) {
      return null;
    }

    const beforeLen = user.watchlist.length;
    user.watchlist = user.watchlist.filter((w) => w.id !== movie.id);
    const removed = user.watchlist.length < beforeLen;

    if (removed) {
      await user.save();
    }

    return { movie, removed };
  }
}

export const recommendationService = new RecommendationService();
