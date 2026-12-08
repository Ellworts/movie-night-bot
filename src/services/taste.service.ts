import {
  IGenreWeight,
  ITasteProfile,
  IUser,
  IWatchedEntry,
  UserModel,
} from '../models/User';
import { TmdbService, TMDB_ID_TO_GENRE_NAME, tmdbService } from './tmdb.service';
import { logger } from '../utils/logger';

export const MIN_RATED_FOR_PERSONALIZATION = 5;

const HALF_LIFE_DAYS = 180;
const MIN_DECAY = 0.25;
const SMOOTHING_K = 3;
const MAX_SEEDS = 10;
const IMPLICIT_CLAMP = 3;
const IMPLICIT_FACTOR = 0.5;
const EXPLAIN_THRESHOLD = 0.15;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function normalizeImplicitMap(
  raw?: Map<string, number> | Record<string, number> | null
): Record<string, number> {
  const result: Record<string, number> = {};
  if (!raw) {
    return result;
  }
  const entries: Array<[string, number]> =
    raw instanceof Map ? Array.from(raw.entries()) : Object.entries(raw);

  for (const [k, v] of entries) {
    if (typeof v === 'number' && Number.isFinite(v) && v !== 0) {
      result[k] = clamp(v, -IMPLICIT_CLAMP, IMPLICIT_CLAMP);
    }
  }
  return result;
}

export class TasteService {
  private readonly tmdb: TmdbService;
  private readonly inFlightRefreshes = new Set<number>();

  constructor(tmdb: TmdbService = tmdbService) {
    this.tmdb = tmdb;
  }

  /**
   * Computes a taste profile from watched/rated entries and implicit feedback weights.
   */
  public static computeProfile(
    watched: IWatchedEntry[],
    implicitRaw: Map<string, number> | Record<string, number> = {},
    now: Date = new Date()
  ): ITasteProfile {
    const implicit = normalizeImplicitMap(implicitRaw);
    const sums = new Map<number, number>();
    const counts = new Map<number, number>();

    let ratedCount = 0;
    const likedWithTmdb: Array<{ tmdbId: number; watchedAtMs: number }> = [];

    for (const entry of watched) {
      if (entry.reaction === null) {
        continue;
      }
      ratedCount++;

      const watchedAtMs = entry.watchedAt ? new Date(entry.watchedAt).getTime() : now.getTime();
      if (entry.reaction === 'like' && entry.tmdbId) {
        likedWithTmdb.push({ tmdbId: entry.tmdbId, watchedAtMs });
      }

      if (!entry.genreIds || entry.genreIds.length === 0) {
        continue;
      }

      const sign = entry.reaction === 'like' ? 1 : -1.2;
      const ageDays = Math.max(0, (now.getTime() - watchedAtMs) / 86_400_000);
      const decay = Math.max(MIN_DECAY, Math.pow(0.5, ageDays / HALF_LIFE_DAYS));
      const contribution = sign * decay;

      for (const genreId of entry.genreIds) {
        sums.set(genreId, (sums.get(genreId) ?? 0) + contribution);
        counts.set(genreId, (counts.get(genreId) ?? 0) + 1);
      }
    }

    const allGenreIds = new Set<number>(sums.keys());
    for (const key of Object.keys(implicit)) {
      const id = Number(key);
      if (Number.isInteger(id) && id > 0) {
        allGenreIds.add(id);
      }
    }

    const genreWeights: IGenreWeight[] = [];
    for (const id of allGenreIds) {
      const sum = sums.get(id) ?? 0;
      const n = counts.get(id) ?? 0;
      const explicitW = sum / (n + SMOOTHING_K);
      const implicitW = (implicit[String(id)] ?? 0) * IMPLICIT_FACTOR;
      const w = Math.round(clamp(explicitW + implicitW, -1, 1) * 1000) / 1000;
      genreWeights.push({ id, w });
    }

    genreWeights.sort((a, b) => b.w - a.w);

    likedWithTmdb.sort((a, b) => b.watchedAtMs - a.watchedAtMs);
    const seedTmdbIds: number[] = [];
    const seenSeeds = new Set<number>();
    for (const item of likedWithTmdb) {
      if (!seenSeeds.has(item.tmdbId)) {
        seenSeeds.add(item.tmdbId);
        seedTmdbIds.push(item.tmdbId);
        if (seedTmdbIds.length >= MAX_SEEDS) {
          break;
        }
      }
    }

    return {
      genreWeights,
      seedTmdbIds,
      ratedCount,
      computedAt: now,
      implicit,
    };
  }

  /**
   * Computes average genre affinity score for a movie.
   */
  public static scoreGenres(genreIds: number[], profile: ITasteProfile): number {
    if (!genreIds || genreIds.length === 0) {
      return 0;
    }
    const weightMap = new Map<number, number>();
    for (const gw of profile.genreWeights) {
      weightMap.set(gw.id, gw.w);
    }

    let total = 0;
    for (const id of genreIds) {
      total += weightMap.get(id) ?? 0;
    }
    return total / genreIds.length;
  }

  /**
   * Scores a candidate movie by combining genre affinity and TMDB rating quality bonus.
   */
  public static scoreCandidate(
    genreIds: number[],
    tmdbRating: number | null,
    profile: ITasteProfile
  ): number {
    const genreScore = TasteService.scoreGenres(genreIds, profile);
    const ratingBonus = tmdbRating !== null ? (tmdbRating - 6.5) * 0.05 : 0;
    return genreScore + ratingBonus;
  }

  /**
   * Picks an item using softmax probabilities over the top-K highest-scoring items.
   */
  public static weightedPick<T>(
    items: Array<{ item: T; score: number }>,
    randomFn: () => number = Math.random,
    topK: number = 8,
    temperature: number = 0.35
  ): T {
    if (items.length === 0) {
      throw new Error('weightedPick requires at least one item');
    }
    if (items.length === 1) {
      return items[0].item;
    }

    const sorted = [...items].sort((a, b) => b.score - a.score).slice(0, topK);
    const maxScore = sorted[0].score;
    const temp = Math.max(0.05, temperature);

    const exps = sorted.map((entry) => Math.exp((entry.score - maxScore) / temp));
    const sumExp = exps.reduce((acc, v) => acc + v, 0);

    const target = randomFn() * sumExp;
    let cumulative = 0;
    for (let i = 0; i < sorted.length; i++) {
      cumulative += exps[i];
      if (target <= cumulative) {
        return sorted[i].item;
      }
    }

    return sorted[0].item;
  }

  /**
   * Returns a human-readable Russian explanation of why a movie fits the user's taste, or null.
   */
  public static explain(genreIds: number[], profile: ITasteProfile): string | null {
    if (!genreIds || genreIds.length === 0) {
      return null;
    }

    const weightMap = new Map<number, number>();
    for (const gw of profile.genreWeights) {
      weightMap.set(gw.id, gw.w);
    }

    const matchedNames = genreIds
      .map((id) => ({
        id,
        w: weightMap.get(id) ?? 0,
        name: TMDB_ID_TO_GENRE_NAME[id],
      }))
      .filter((g): g is { id: number; w: number; name: string } => Boolean(g.name) && g.w >= EXPLAIN_THRESHOLD)
      .sort((a, b) => b.w - a.w)
      .slice(0, 2)
      .map((g) => g.name);

    if (matchedNames.length === 0) {
      return null;
    }
    if (matchedNames.length === 1) {
      return `вам нравится ${matchedNames[0]}`;
    }
    return `вам нравятся ${matchedNames[0]} и ${matchedNames[1]}`;
  }

  /**
   * Returns stored taste profile if present, otherwise computes it on the fly.
   */
  public getProfile(user: Pick<IUser, 'tasteProfile' | 'watched'>): ITasteProfile {
    if (user.tasteProfile && user.tasteProfile.computedAt) {
      return user.tasteProfile;
    }
    return TasteService.computeProfile(
      user.watched || [],
      user.tasteProfile?.implicit ?? {}
    );
  }

  /**
   * Lazily enriches up to `enrichLimit` rated watched entries with TMDB genreIds/tmdbId,
   * then recomputes and atomically saves `tasteProfile`.
   */
  public async refresh(
    telegramId: number,
    enrichLimit: number = 30
  ): Promise<ITasteProfile | null> {
    const user = await UserModel.findOne({ telegramId }).lean();
    if (!user) {
      return null;
    }

    const watchedList: IWatchedEntry[] = (user.watched || []).map((w) => ({ ...w }));

    const toEnrich = watchedList
      .filter((w) => w.reaction !== null && w.genreIds === undefined)
      .sort(
        (a, b) =>
          new Date(b.watchedAt || 0).getTime() - new Date(a.watchedAt || 0).getTime()
      )
      .slice(0, enrichLimit);

    for (const entry of toEnrich) {
      try {
        const meta = entry.tmdbId
          ? await this.tmdb.fetchDetailsById(entry.tmdbId)
          : await this.tmdb.fetchMetadata(entry.title, entry.year);

        const resolvedGenreIds = meta?.genreIds ?? [];
        const resolvedTmdbId = meta?.tmdbId ?? entry.tmdbId ?? null;

        entry.genreIds = resolvedGenreIds;
        if (resolvedTmdbId !== null) {
          entry.tmdbId = resolvedTmdbId;
        }

        const setPayload: Record<string, unknown> = {
          'watched.$.genreIds': resolvedGenreIds,
        };
        if (resolvedTmdbId !== null && resolvedTmdbId !== undefined) {
          setPayload['watched.$.tmdbId'] = resolvedTmdbId;
        }

        await UserModel.updateOne(
          { telegramId, 'watched.id': entry.id },
          { $set: setPayload }
        );
      } catch (err) {
        logger.warn(
          { err, telegramId, movieId: entry.id, title: entry.title },
          'Failed to enrich watched movie metadata for taste profile'
        );
      }
    }

    const existingImplicit = normalizeImplicitMap(
      user.tasteProfile?.implicit as Map<string, number> | Record<string, number> | undefined
    );
    const computed = TasteService.computeProfile(watchedList, existingImplicit);

    await UserModel.updateOne(
      { telegramId },
      {
        $set: {
          tasteProfile: {
            genreWeights: computed.genreWeights,
            seedTmdbIds: computed.seedTmdbIds,
            ratedCount: computed.ratedCount,
            computedAt: computed.computedAt,
            implicit: existingImplicit,
          },
        },
      }
    );

    return computed;
  }

  /**
   * Triggers a non-blocking background refresh deduplicated per user.
   */
  public refreshInBackground(telegramId: number): void {
    if (this.inFlightRefreshes.has(telegramId)) {
      return;
    }
    this.inFlightRefreshes.add(telegramId);
    void this.refresh(telegramId)
      .catch((err) => {
        logger.warn({ err, telegramId }, 'Background taste profile refresh failed');
      })
      .finally(() => {
        this.inFlightRefreshes.delete(telegramId);
      });
  }

  /**
   * Atomically adjusts implicit genre weights on user's tasteProfile.
   */
  public async recordImplicit(
    telegramId: number,
    genreIds: number[],
    delta: number
  ): Promise<void> {
    if (!genreIds || genreIds.length === 0 || delta === 0) {
      return;
    }

    const uniqueIds = Array.from(new Set(genreIds.filter((id) => Number.isInteger(id) && id > 0)));
    if (uniqueIds.length === 0) {
      return;
    }

    const incFields: Record<string, number> = {};
    for (const id of uniqueIds) {
      incFields[`tasteProfile.implicit.${id}`] = delta;
    }

    try {
      await UserModel.updateOne({ telegramId }, { $inc: incFields });
    } catch (err) {
      logger.warn({ err, telegramId }, 'Failed to record implicit taste signal');
    }
  }
}

export const tasteService = new TasteService();
