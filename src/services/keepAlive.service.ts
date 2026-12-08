import http from 'http';
import { Api } from 'grammy';
import { env } from '../config/env';
import { handleWebAppRequest, WebAppRouterDeps } from '../webapp/api.router';
import { logger } from '../utils/logger';

const SELF_PING_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes (Render free tier sleeps after 15 mins)

export class KeepAliveService {
  private server: http.Server | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private telegramApi: Pick<Api, 'sendMessage' | 'sendPhoto'> | null = null;
  private listenPromise: Promise<number> | null = null;

  public setTelegramApi(api: Pick<Api, 'sendMessage' | 'sendPhoto'>): void {
    this.telegramApi = api;
  }

  public getPort(): number | null {
    const addr = this.server?.address();
    if (addr && typeof addr === 'object') {
      return addr.port;
    }
    return null;
  }

  public async waitForReady(): Promise<number> {
    if (!this.listenPromise) {
      throw new Error('Server has not been started');
    }
    return this.listenPromise;
  }

  /**
   * Starts the HTTP server on `0.0.0.0:PORT` (health checks + Telegram Mini App routes)
   * and schedules an automatic self-ping every 10 minutes if a public URL is configured.
   */
  public start(
    port: number = env.PORT,
    externalUrl: string = env.RENDER_EXTERNAL_URL || env.PUBLIC_URL,
    routerDeps?: Omit<WebAppRouterDeps, 'telegramApi'>
  ): void {
    this.server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/' || urlPath === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'movie-night-bot',
            uptimeSeconds: Math.floor(process.uptime()),
            timestamp: new Date().toISOString(),
          })
        );
        return;
      }

      void handleWebAppRequest(req, res, {
        ...routerDeps,
        telegramApi: this.telegramApi,
      })
        .then((handled) => {
          if (!handled && !res.writableEnded) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
          }
        })
        .catch((err) => {
          logger.error({ err, url: req.url }, 'Unexpected HTTP server error');
          if (!res.writableEnded) {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Internal Server Error');
          }
        });
    });

    this.listenPromise = new Promise<number>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '0.0.0.0', () => {
        const boundPort = this.getPort() ?? port;
        logger.info({ port: boundPort }, 'HTTP health & Mini App server listening');
        resolve(boundPort);
      });
    });

    const trimmedUrl = externalUrl.trim().replace(/\/+$/, '');
    if (trimmedUrl) {
      const healthUrl = `${trimmedUrl}/health`;
      logger.info(
        { healthUrl, intervalMinutes: SELF_PING_INTERVAL_MS / 60000 },
        'Self-ping keep-alive enabled'
      );

      this.pingTimer = setInterval(() => {
        void this.pingSelf(healthUrl);
      }, SELF_PING_INTERVAL_MS);
    }
  }

  private async pingSelf(healthUrl: string): Promise<void> {
    try {
      const response = await fetch(healthUrl, {
        method: 'GET',
        headers: {
          'Cache-Control': 'no-cache',
          'User-Agent': 'MovieNightBot-KeepAlive/1.0',
        },
      });
      logger.debug({ status: response.status, healthUrl }, 'Self-ping completed');
    } catch (err) {
      logger.warn({ err, healthUrl }, 'Self-ping request failed');
    }
  }

  public async stop(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server?.close(() => resolve());
      });
      this.server = null;
    }
    this.listenPromise = null;
  }
}

export const keepAliveService = new KeepAliveService();
