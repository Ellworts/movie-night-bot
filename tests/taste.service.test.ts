import { IWatchedEntry } from '../src/models/User';
import { TasteService } from '../src/services/taste.service';

describe('TasteService', () => {
  const now = new Date('2026-12-01T00:00:00Z');

  const makeEntry = (
    id: string,
    genreIds: number[],
    reaction: 'like' | 'dislike' | null,
    daysAgo: number = 0,
    tmdbId: number | null = null
  ): IWatchedEntry => ({
    id,
    title: `Movie ${id}`,
    year: 2020,
    letterboxdUri: null,
    tmdbId,
    genreIds,
    reaction,
    watchedAt: new Date(now.getTime() - daysAgo * 86_400_000),
  });

  describe('computeProfile', () => {
    it('assigns positive weight to liked genres (18=драма) and negative weight to disliked genres (27=ужасы)', () => {
      const watched: IWatchedEntry[] = [
        makeEntry('1', [18], 'like', 1, 101),
        makeEntry('2', [18, 53], 'like', 2, 102),
        makeEntry('3', [27], 'dislike', 1, 103),
      ];

      const profile = TasteService.computeProfile(watched, {}, now);
      const wDrama = profile.genreWeights.find((g) => g.id === 18)?.w ?? 0;
      const wHorror = profile.genreWeights.find((g) => g.id === 27)?.w ?? 0;

      expect(profile.ratedCount).toBe(3);
      expect(wDrama).toBeGreaterThan(0);
      expect(wHorror).toBeLessThan(0);
      expect(profile.seedTmdbIds).toEqual([101, 102]);
    });

    it('gives older ratings less weight than recent ratings via time decay', () => {
      const recentOnly = TasteService.computeProfile(
        [makeEntry('1', [18], 'like', 1)],
        {},
        now
      );
      const oldOnly = TasteService.computeProfile(
        [makeEntry('2', [18], 'like', 360)],
        {},
        now
      );

      const recentW = recentOnly.genreWeights.find((g) => g.id === 18)!.w;
      const oldW = oldOnly.genreWeights.find((g) => g.id === 18)!.w;

      expect(recentW).toBeGreaterThan(oldW);
    });
  });

  describe('scoreCandidate', () => {
    it('ranks drama higher than horror when user likes drama and dislikes horror', () => {
      const profile = TasteService.computeProfile(
        [
          makeEntry('1', [18], 'like', 1),
          makeEntry('2', [18], 'like', 2),
          makeEntry('3', [27], 'dislike', 1),
        ],
        {},
        now
      );

      const dramaScore = TasteService.scoreCandidate([18], 7.0, profile);
      const horrorScore = TasteService.scoreCandidate([27], 7.0, profile);

      expect(dramaScore).toBeGreaterThan(horrorScore);
    });
  });

  describe('weightedPick', () => {
    it('returns the sole item when array has length 1', () => {
      const picked = TasteService.weightedPick([{ item: 'only', score: 0.5 }]);
      expect(picked).toBe('only');
    });

    it('returns the highest-scoring item when randomFn returns 0', () => {
      const picked = TasteService.weightedPick(
        [
          { item: 'low', score: -0.5 },
          { item: 'best', score: 0.9 },
          { item: 'mid', score: 0.2 },
        ],
        () => 0
      );
      expect(picked).toBe('best');
    });
  });

  describe('explain', () => {
    it('returns a Russian explanation mentioning драма when drama weight is >= 0.15', () => {
      const profile = TasteService.computeProfile(
        [
          makeEntry('1', [18], 'like', 1),
          makeEntry('2', [18], 'like', 2),
          makeEntry('3', [18], 'like', 3),
        ],
        {},
        now
      );

      const explanation = TasteService.explain([18], profile);
      expect(explanation).not.toBeNull();
      expect(explanation).toContain('драма');
    });
  });
});
