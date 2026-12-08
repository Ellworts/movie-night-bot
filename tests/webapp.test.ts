import {
  signTelegramWebAppInitData,
  verifyTelegramWebAppInitData,
  WebAppAuthError,
} from '../src/webapp/auth';
import { KeepAliveService } from '../src/services/keepAlive.service';
import { WebAppService } from '../src/services/webapp.service';
import { UserService } from '../src/services/user.service';
import { TmdbService } from '../src/services/tmdb.service';
import { TasteService } from '../src/services/taste.service';
import { FeedbackQueueManager } from '../src/queues/feedback.queue';

describe('Telegram Mini App Auth & HTTP API', () => {
  const TEST_BOT_TOKEN = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';

  describe('verifyTelegramWebAppInitData', () => {
    it('verifies a valid signature and extracts user id', () => {
      const now = Math.floor(Date.now() / 1000);
      const initData = signTelegramWebAppInitData(
        { id: 987654321, first_name: 'Misha', username: 'misha' },
        TEST_BOT_TOKEN,
        now
      );

      const verified = verifyTelegramWebAppInitData(
        initData,
        TEST_BOT_TOKEN,
        86400,
        now + 10
      );

      expect(verified).toEqual({
        telegramId: 987654321,
        firstName: 'Misha',
        username: 'misha',
      });
    });

    it('rejects tampered user.id with WebAppAuthError (401)', () => {
      const now = Math.floor(Date.now() / 1000);
      const initData = signTelegramWebAppInitData(
        { id: 111111, first_name: 'Alice' },
        TEST_BOT_TOKEN,
        now
      );
      const tampered = initData.replace('111111', '999999');

      expect(() =>
        verifyTelegramWebAppInitData(tampered, TEST_BOT_TOKEN, 86400, now)
      ).toThrow(WebAppAuthError);
    });

    it('rejects wrong bot token', () => {
      const now = Math.floor(Date.now() / 1000);
      const initData = signTelegramWebAppInitData({ id: 555 }, TEST_BOT_TOKEN, now);

      expect(() =>
        verifyTelegramWebAppInitData(initData, '999999:WRONG-TOKEN', 86400, now)
      ).toThrow(WebAppAuthError);
    });

    it('rejects expired auth_date older than 24 hours', () => {
      const now = Math.floor(Date.now() / 1000);
      const oldDate = now - 86_405;
      const initData = signTelegramWebAppInitData({ id: 555 }, TEST_BOT_TOKEN, oldDate);

      expect(() =>
        verifyTelegramWebAppInitData(initData, TEST_BOT_TOKEN, 86_400, now)
      ).toThrow(WebAppAuthError);
    });
  });

  describe('HTTP server endpoints (/health, /app, /api/*)', () => {
    let keepAlive: KeepAliveService;
    let baseUrl: string;
    let fakeUser: any;
    let mockTelegramApi: { sendMessage: jest.Mock; sendPhoto: jest.Mock };

    beforeEach(async () => {
      fakeUser = {
        telegramId: 777001,
        settings: {
          excludedGenres: [],
          maxRuntime: null,
          releaseYearFrom: null,
          releaseYearTo: null,
          minRating: null,
          genreDiversity: true,
        },
        watchlist: [
          {
            id: 'wl1234567890',
            title: 'Stalker',
            year: 1979,
            letterboxdUri: 'https://letterboxd.com/film/stalker/',
            tmdbId: 1398,
            source: 'letterboxd',
          },
        ],
        watched: [],
        selected: [],
        deckShortlist: [],
        save: jest.fn(async () => undefined),
      };

      const usrSvc = new UserService();
      jest.spyOn(usrSvc, 'findOrCreateUser').mockResolvedValue(fakeUser);

      const mockTmdb = {
        getCachedMovie: jest.fn((id: string) =>
          id === 'wl1234567890'
            ? {
                id: 'wl1234567890',
                title: 'Stalker',
                originalTitle: 'Сталкер',
                year: 1979,
                letterboxdUri: 'https://letterboxd.com/film/stalker/',
                tmdbId: 1398,
                overview: 'A guide leads two men through an area known as the Zone.',
                genres: ['Фантастика', 'Драма'],
                genreIds: [878, 18],
                runtime: 163,
                tmdbRating: 8.2,
                posterUrl: null,
                trailerUrl: null,
                tmdbStatus: 'matched' as const,
              }
            : undefined
        ),
        resolveWatchlistMovie: jest.fn(async (entry: any) => ({
          id: entry.id,
          title: entry.title,
          originalTitle: 'Сталкер',
          year: entry.year,
          letterboxdUri: entry.letterboxdUri,
          tmdbId: entry.tmdbId,
          overview: 'A guide leads two men through an area known as the Zone.',
          genres: ['Фантастика', 'Драма'],
          genreIds: [878, 18],
          runtime: 163,
          tmdbRating: 8.2,
          posterUrl: null,
          trailerUrl: null,
          tmdbStatus: 'matched' as const,
        })),
        discoverCandidates: jest.fn(async () => []),
        fetchRecommendations: jest.fn(async () => []),
        resolveDiscoverMovie: jest.fn(),
      } as unknown as TmdbService;

      const mockTaste = {
        getProfile: jest.fn(() => ({
          genreWeights: [],
          seedTmdbIds: [],
          ratedCount: 0,
          computedAt: new Date(),
          implicit: {},
        })),
        recordImplicit: jest.fn(async () => undefined),
        refreshInBackground: jest.fn(),
      } as unknown as TasteService;

      const mockQueue = {
        scheduleFeedbackPrompt: jest.fn(async () => undefined),
      } as unknown as FeedbackQueueManager;

      const webAppSvc = new WebAppService(usrSvc, mockTmdb, mockTaste, mockQueue);
      mockTelegramApi = {
        sendMessage: jest.fn(async () => ({})),
        sendPhoto: jest.fn(async () => ({})),
      };

      keepAlive = new KeepAliveService();
      keepAlive.setTelegramApi(mockTelegramApi as any);
      keepAlive.start(0, '', {
        webAppSvc,
        botToken: TEST_BOT_TOKEN,
      });
      const port = await keepAlive.waitForReady();
      baseUrl = `http://127.0.0.1:${port}`;
    });

    afterEach(async () => {
      await keepAlive.stop();
    });

    it('serves /health (200 JSON) and /app (200 HTML with telegram-web-app.js)', async () => {
      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { status: string };
      expect(healthJson.status).toBe('ok');

      const appRes = await fetch(`${baseUrl}/app`);
      expect(appRes.status).toBe(200);
      expect(appRes.headers.get('content-type')).toContain('text/html');
      const html = await appRes.text();
      expect(html).toContain('https://telegram.org/js/telegram-web-app.js');
      expect(html).toContain('Watchlist');
      expect(html).toContain('<svg');
      expect(html.toLowerCase()).not.toContain('вотчлист');
    });

    it('returns 401 when Authorization header is missing on /api/deck', async () => {
      const res = await fetch(`${baseUrl}/api/deck`);
      expect(res.status).toBe(401);
    });

    it('supports full /api/deck -> idempotent /api/decision -> /api/summary -> /api/pick -> /api/reset flow', async () => {
      const initData = signTelegramWebAppInitData(
        { id: 777001, first_name: 'Misha' },
        TEST_BOT_TOKEN
      );
      const authHeaders = {
        Authorization: `tma ${initData}`,
        'Content-Type': 'application/json',
      };

      // 1. GET /api/deck?mode=watchlist
      const deckRes = await fetch(`${baseUrl}/api/deck?mode=watchlist&limit=5`, {
        headers: authHeaders,
      });
      expect(deckRes.status).toBe(200);
      const deckJson = (await deckRes.json()) as any;
      expect(deckJson.films).toHaveLength(1);
      expect(deckJson.films[0].id).toBe('wl1234567890');

      // 2. POST /api/decision (go) twice -> idempotent shortlistCount = 1
      const d1 = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ film_id: 'wl1234567890', action: 'go' }),
      });
      expect(d1.status).toBe(200);
      expect(((await d1.json()) as any).shortlistCount).toBe(1);

      const d2 = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ film_id: 'wl1234567890', action: 'go' }),
      });
      expect(d2.status).toBe(200);
      expect(((await d2.json()) as any).shortlistCount).toBe(1);

      // 3. GET /api/summary
      const sumRes = await fetch(`${baseUrl}/api/summary`, { headers: authHeaders });
      expect(sumRes.status).toBe(200);
      const sumJson = (await sumRes.json()) as any;
      expect(sumJson.counts.shortlist).toBe(1);
      expect(sumJson.shortlist[0].title).toBe('Stalker');

      // 4. POST /api/pick -> picks winner & notifies Telegram chat
      const pickRes = await fetch(`${baseUrl}/api/pick`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      expect(pickRes.status).toBe(200);
      const pickJson = (await pickRes.json()) as any;
      expect(pickJson.winner.id).toBe('wl1234567890');
      expect(mockTelegramApi.sendMessage).toHaveBeenCalledTimes(1);

      // 5. POST /api/decision (seen + reaction: like)
      const seenRes = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          film_id: 'wl1234567890',
          action: 'seen',
          reaction: 'like',
        }),
      });
      expect(seenRes.status).toBe(200);
      const seenJson = (await seenRes.json()) as any;
      expect(seenJson.watchedCount).toBe(1);
      expect(seenJson.shortlistCount).toBe(0);
      expect(fakeUser.watched[0].reaction).toBe('like');

      // 6. POST /api/reset
      const resetRes = await fetch(`${baseUrl}/api/reset`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      expect(resetRes.status).toBe(200);
      expect(((await resetRes.json()) as any).ok).toBe(true);
      expect(fakeUser.deckShortlist).toEqual([]);
    });

    it('supports unwatch, unshortlist, and re-rating watched films without TMDB cache', async () => {
      const initData = signTelegramWebAppInitData(
        { id: 777001, first_name: 'Misha' },
        TEST_BOT_TOKEN
      );
      const authHeaders = {
        Authorization: `tma ${initData}`,
        'Content-Type': 'application/json',
      };

      // Seed an older watched movie NOT in mockTmdb.getCachedMovie
      fakeUser.watched.push({
        id: 'old_watched_01',
        title: 'Solaris',
        year: 1972,
        letterboxdUri: 'https://letterboxd.com/film/solaris/',
        tmdbId: 593,
        genreIds: [18, 878],
        reaction: 'like',
        watchedAt: new Date('2025-01-01T00:00:00Z'),
      });

      // Seed an extra shortlist item for unshortlist
      fakeUser.deckShortlist.push({
        id: 'short_01',
        title: 'Mirror',
        originalTitle: null,
        year: 1975,
        genres: ['Драма'],
        genreIds: [18],
        runtime: 107,
        tmdbRating: 8.1,
        overview: null,
        posterUrl: null,
        trailerUrl: null,
        letterboxdUri: null,
        tmdbId: 1396,
        hue: 120,
        addedAt: new Date(),
      });

      // 1. Remove item from Watchlist ('unwatch') and verify idempotency
      const unwatch1 = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ film_id: 'wl1234567890', action: 'unwatch' }),
      });
      expect(unwatch1.status).toBe(200);
      expect(((await unwatch1.json()) as any).watchlistCount).toBe(0);
      expect(fakeUser.watchlist).toHaveLength(0);

      const unwatch2 = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ film_id: 'wl1234567890', action: 'unwatch' }),
      });
      expect(unwatch2.status).toBe(200);
      expect(((await unwatch2.json()) as any).watchlistCount).toBe(0);

      // 2. Remove item from shortlist ('unshortlist')
      const unshort = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ film_id: 'short_01', action: 'unshortlist' }),
      });
      expect(unshort.status).toBe(200);
      expect(((await unshort.json()) as any).shortlistCount).toBe(0);

      // 3. Re-rate watched movie: 'like' -> 'dislike' -> null
      const toDislike = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          film_id: 'old_watched_01',
          action: 'seen',
          reaction: 'dislike',
        }),
      });
      expect(toDislike.status).toBe(200);
      expect(fakeUser.watched[0].reaction).toBe('dislike');

      const sumDislike = await (
        await fetch(`${baseUrl}/api/summary`, { headers: authHeaders })
      ).json() as any;
      expect(sumDislike.counts.liked).toBe(0);
      expect(sumDislike.counts.disliked).toBe(1);

      const toUnrated = await fetch(`${baseUrl}/api/decision`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          film_id: 'old_watched_01',
          action: 'seen',
          reaction: null,
        }),
      });
      expect(toUnrated.status).toBe(200);
      expect(fakeUser.watched[0].reaction).toBeNull();

      const sumUnrated = await (
        await fetch(`${baseUrl}/api/summary`, { headers: authHeaders })
      ).json() as any;
      expect(sumUnrated.counts.liked).toBe(0);
      expect(sumUnrated.counts.disliked).toBe(0);
      expect(sumUnrated.counts.watched).toBe(1);
    });
  });
});
