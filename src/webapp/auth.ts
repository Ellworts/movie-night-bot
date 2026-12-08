import crypto from 'crypto';

export class WebAppAuthError extends Error {
  public readonly statusCode = 401;

  constructor(message: string = 'Unauthorized') {
    super(message);
    this.name = 'WebAppAuthError';
  }
}

export interface VerifiedWebAppUser {
  telegramId: number;
  firstName?: string;
  username?: string;
}

/**
 * Extracts raw Telegram WebApp initData from `Authorization: tma <initData>` header.
 */
export function extractInitDataFromHeader(
  headerValue?: string | string[]
): string | null {
  if (!headerValue) {
    return null;
  }
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) {
    return null;
  }
  const match = raw.trim().match(/^tma\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Verifies Telegram Mini App `initData` using HMAC-SHA256 as specified by Telegram Bot API:
 * secret_key = HMAC_SHA256("WebAppData", bot_token)
 * check_hash = HMAC_SHA256(secret_key, data_check_string)
 */
export function verifyTelegramWebAppInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds: number = 86_400,
  nowUnix: number = Math.floor(Date.now() / 1000)
): VerifiedWebAppUser {
  if (!initData || !botToken) {
    throw new WebAppAuthError('Missing initData or botToken');
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const authDateRaw = params.get('auth_date');
  const userRaw = params.get('user');

  if (!hash || !authDateRaw || !userRaw) {
    throw new WebAppAuthError('Missing required initData parameters');
  }

  if (!/^[a-f0-9]{64}$/i.test(hash)) {
    throw new WebAppAuthError('Invalid hash format');
  }

  const authDate = Number(authDateRaw);
  if (!Number.isInteger(authDate) || authDate <= 0) {
    throw new WebAppAuthError('Invalid auth_date');
  }

  if (nowUnix - authDate > maxAgeSeconds || authDate - nowUnix > 300) {
    throw new WebAppAuthError('Expired auth_date');
  }

  const pairs: Array<[string, string]> = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      pairs.push([key, value]);
    }
  });

  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const computed = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest();

  const received = Buffer.from(hash, 'hex');
  if (computed.length !== received.length || !crypto.timingSafeEqual(computed, received)) {
    throw new WebAppAuthError('Invalid initData signature');
  }

  let parsedUser: unknown;
  try {
    parsedUser = JSON.parse(userRaw);
  } catch {
    throw new WebAppAuthError('Invalid user JSON in initData');
  }

  if (
    !parsedUser ||
    typeof parsedUser !== 'object' ||
    typeof (parsedUser as { id?: unknown }).id !== 'number' ||
    !Number.isInteger((parsedUser as { id: number }).id) ||
    (parsedUser as { id: number }).id <= 0
  ) {
    throw new WebAppAuthError('Invalid user id in initData');
  }

  const u = parsedUser as { id: number; first_name?: string; username?: string };
  return {
    telegramId: u.id,
    firstName: typeof u.first_name === 'string' ? u.first_name : undefined,
    username: typeof u.username === 'string' ? u.username : undefined,
  };
}

/**
 * Helper to generate signed Telegram WebApp initData (primarily for testing).
 */
export function signTelegramWebAppInitData(
  user: { id: number; first_name?: string; username?: string },
  botToken: string,
  authDateUnix: number = Math.floor(Date.now() / 1000)
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDateUnix));
  params.set('query_id', 'AAHdF6IQAAAAAN0XohDhrOrc');
  params.set('user', JSON.stringify(user));

  const pairs: Array<[string, string]> = [];
  params.forEach((value, key) => {
    pairs.push([key, value]);
  });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const hash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  params.set('hash', hash);
  return params.toString();
}
