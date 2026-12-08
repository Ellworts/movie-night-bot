import fs from 'fs/promises';
import http from 'http';
import path from 'path';
import { Api } from 'grammy';
import { z } from 'zod';
import { env } from '../config/env';
import { RecommendationMode } from '../services/recommendation.service';
import { WebAppService, webAppService } from '../services/webapp.service';
import {
  extractInitDataFromHeader,
  verifyTelegramWebAppInitData,
  WebAppAuthError,
} from './auth';
import { logger } from '../utils/logger';

const MAX_JSON_BODY_BYTES = 64 * 1024;
const WEBAPP_HTML_PATH = path.resolve(__dirname, '../../public/webapp.html');

const decisionSchema = z.object({
  film_id: z.string().min(1),
  action: z.enum(['go', 'skip', 'seen', 'watch', 'unwatch', 'unshortlist']),
  reaction: z.enum(['like', 'dislike']).nullable().optional(),
  film: z
    .object({
      id: z.string().optional(),
      title: z.string().min(1).optional(),
      originalTitle: z.string().nullable().optional(),
      year: z.number().nullable().optional(),
      genres: z.array(z.string()).optional(),
      genreIds: z.array(z.number()).optional(),
      runtime: z.number().nullable().optional(),
      tmdbRating: z.number().nullable().optional(),
      overview: z.string().nullable().optional(),
      posterUrl: z.string().nullable().optional(),
      trailerUrl: z.string().nullable().optional(),
      letterboxdUri: z.string().nullable().optional(),
      tmdbId: z.number().nullable().optional(),
      hue: z.number().optional(),
    })
    .optional(),
});

const pickSchema = z.object({
  film_id: z.string().min(1).optional(),
});

export interface WebAppRouterDeps {
  webAppSvc?: WebAppService;
  botToken?: string;
  telegramApi?: Pick<Api, 'sendMessage' | 'sendPhoto'> | null;
}

class PayloadTooLargeError extends Error {}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new PayloadTooLargeError('Request body too large');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
}

/**
 * Handles Telegram Mini App HTTP routes (`/app` and `/api/*`).
 * Returns `true` if the request was handled, `false` otherwise.
 */
export async function handleWebAppRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: WebAppRouterDeps = {}
): Promise<boolean> {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const pathname = urlObj.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (pathname === '/app' || pathname === '/app/') {
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return true;
    }

    try {
      const html = await fs.readFile(WEBAPP_HTML_PATH, 'utf-8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(html);
    } catch (err) {
      logger.error({ err, path: WEBAPP_HTML_PATH }, 'Failed to read webapp.html');
      sendJson(res, 500, { error: 'Mini App HTML unavailable' });
    }
    return true;
  }

  if (!pathname.startsWith('/api/')) {
    return false;
  }

  const service = deps.webAppSvc ?? webAppService;
  const botToken = deps.botToken ?? env.BOT_TOKEN;

  let verifiedUser;
  try {
    const initData = extractInitDataFromHeader(req.headers.authorization);
    if (!initData) {
      throw new WebAppAuthError('Missing Authorization header');
    }
    verifiedUser = verifyTelegramWebAppInitData(initData, botToken);
  } catch (err) {
    const msg = err instanceof WebAppAuthError ? err.message : 'Unauthorized';
    sendJson(res, 401, { error: msg });
    return true;
  }

  const telegramId = verifiedUser.telegramId;

  try {
    if (pathname === '/api/deck' && method === 'GET') {
      const modeParam = urlObj.searchParams.get('mode');
      const mode: RecommendationMode =
        modeParam === 'watchlist' || modeParam === 'random' || modeParam === 'smart'
          ? modeParam
          : 'smart';

      const limitParam = Number(urlObj.searchParams.get('limit') || '8');
      const limit = Number.isFinite(limitParam) ? limitParam : 8;

      const excludeParam = urlObj.searchParams.get('exclude') || '';
      const excludeIds = excludeParam
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const deck = await service.getDeck(telegramId, mode, limit, excludeIds);
      sendJson(res, 200, deck);
      return true;
    }

    if (pathname === '/api/decision' && method === 'POST') {
      const rawBody = await readJsonBody(req);
      const parsed = decisionSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(res, 400, { error: 'Invalid decision payload' });
        return true;
      }

      const result = await service.recordDecision(telegramId, parsed.data);
      if (!result) {
        sendJson(res, 404, { error: 'Film not found' });
        return true;
      }

      sendJson(res, 200, result);
      return true;
    }

    if (pathname === '/api/summary' && method === 'GET') {
      const summary = await service.getSummary(telegramId);
      sendJson(res, 200, summary);
      return true;
    }

    if (pathname === '/api/pick' && method === 'POST') {
      const rawBody = await readJsonBody(req);
      const parsed = pickSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(res, 400, { error: 'Invalid pick payload' });
        return true;
      }

      const outcome = await service.pickWinner(
        telegramId,
        parsed.data.film_id,
        deps.telegramApi
      );
      if (outcome.status === 'empty_shortlist') {
        sendJson(res, 400, { error: 'Shortlist is empty' });
        return true;
      }
      if (outcome.status === 'not_found') {
        sendJson(res, 404, { error: 'Film not found in shortlist' });
        return true;
      }

      sendJson(res, 200, { winner: outcome.winner });
      return true;
    }

    if (pathname === '/api/reset' && method === 'POST') {
      const result = await service.resetDeck(telegramId);
      sendJson(res, 200, result);
      return true;
    }

    sendJson(res, 404, { error: 'Not Found' });
    return true;
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      sendJson(res, 413, { error: 'Payload Too Large' });
      return true;
    }
    if (err instanceof SyntaxError) {
      sendJson(res, 400, { error: 'Invalid JSON' });
      return true;
    }
    logger.error({ err, pathname, telegramId }, 'Unhandled error in WebApp API');
    sendJson(res, 500, { error: 'Internal Server Error' });
    return true;
  }
}
