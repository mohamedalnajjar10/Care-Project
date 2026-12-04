import { createHmac } from 'node:crypto';

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN_SERVERS: readonly IceServerEntry[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

const ICE_URI_PATTERN = /^(?:stuns?|turns?):[^\s,]+$/i;
const TURN_URI_PATTERN = /^turns?:[^\s,]+$/i;
const PLACEHOLDER_SECRET_PATTERN =
  /placeholder|development|local-only|changeme/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateIceUrl(raw: unknown, turnOnly = false): string {
  if (typeof raw !== 'string') {
    throw new Error('ICE server URL entries must be non-empty strings.');
  }
  const url = raw.trim();
  const pattern = turnOnly ? TURN_URI_PATTERN : ICE_URI_PATTERN;
  if (!pattern.test(url)) {
    throw new Error(
      turnOnly
        ? `Invalid TURN server URL "${url}". Expected turn: or turns: URI.`
        : `Invalid ICE server URL "${url}". Expected stun:, stuns:, turn:, or turns: URI.`,
    );
  }
  return url;
}

export function parseIceServersJson(raw: string): IceServerEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('CALLS_ICE_SERVERS_JSON must be valid JSON.');
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(
      'CALLS_ICE_SERVERS_JSON must be a non-empty JSON array of ICE servers.',
    );
  }

  return parsed.map((item, index) => {
    if (!isRecord(item)) {
      throw new Error(
        `CALLS_ICE_SERVERS_JSON[${index}] must be an ICE server object.`,
      );
    }

    let urls: string | string[];
    if (typeof item.urls === 'string') {
      urls = validateIceUrl(item.urls);
    } else if (Array.isArray(item.urls) && item.urls.length > 0) {
      urls = item.urls.map((entry) => validateIceUrl(entry));
    } else {
      throw new Error(
        `CALLS_ICE_SERVERS_JSON[${index}].urls must be a URI string or non-empty URI array.`,
      );
    }

    const entry: IceServerEntry = { urls };
    if (item.username !== undefined) {
      if (typeof item.username !== 'string' || !item.username.trim()) {
        throw new Error(
          `CALLS_ICE_SERVERS_JSON[${index}].username must be a non-empty string.`,
        );
      }
      entry.username = item.username.trim();
    }
    if (item.credential !== undefined) {
      if (typeof item.credential !== 'string' || !item.credential.trim()) {
        throw new Error(
          `CALLS_ICE_SERVERS_JSON[${index}].credential must be a non-empty string.`,
        );
      }
      entry.credential = item.credential.trim();
    }
    return entry;
  });
}

export function parseTurnUrls(raw: string): string[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error(
      'CALLS_TURN_URLS must contain at least one turn:/turns: URI.',
    );
  }
  return parts.map((part) => validateIceUrl(part, true));
}

export function validateCallsIceConfig(env: Record<string, unknown>): void {
  const iceJson = readOptionalTrimmed(env.CALLS_ICE_SERVERS_JSON);
  if (
    env.CALLS_ICE_SERVERS_JSON !== undefined &&
    typeof env.CALLS_ICE_SERVERS_JSON !== 'string'
  ) {
    throw new Error('CALLS_ICE_SERVERS_JSON must be a JSON string.');
  }
  if (iceJson) {
    parseIceServersJson(iceJson);
  }

  const turnUrls = readOptionalTrimmed(env.CALLS_TURN_URLS);
  const turnSecret = readOptionalTrimmed(env.CALLS_TURN_SECRET);
  if (
    (env.CALLS_TURN_URLS !== undefined &&
      typeof env.CALLS_TURN_URLS !== 'string') ||
    (env.CALLS_TURN_SECRET !== undefined &&
      typeof env.CALLS_TURN_SECRET !== 'string')
  ) {
    throw new Error('CALLS_TURN_URLS and CALLS_TURN_SECRET must be strings.');
  }
  if ((turnUrls && !turnSecret) || (!turnUrls && turnSecret)) {
    throw new Error(
      'CALLS_TURN_URLS and CALLS_TURN_SECRET must be set together.',
    );
  }
  if (turnUrls && turnSecret) {
    parseTurnUrls(turnUrls);
    if (
      env.NODE_ENV === 'production' &&
      (turnSecret.length < 16 || PLACEHOLDER_SECRET_PATTERN.test(turnSecret))
    ) {
      throw new Error(
        'CALLS_TURN_SECRET requires a non-placeholder production secret of at least 16 characters.',
      );
    }
  }
}

export function hasTurnEntry(servers: readonly IceServerEntry[]): boolean {
  return servers.some((entry) => {
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    return urls.some((url) => TURN_URI_PATTERN.test(url));
  });
}

export function mintDynamicTurnServer(options: {
  turnUrls?: string;
  turnSecret?: string;
  userId: string;
  expSec: number;
}): IceServerEntry | null {
  const rawUrls = readOptionalTrimmed(options.turnUrls);
  const secret = readOptionalTrimmed(options.turnSecret);
  if (!rawUrls || !secret) return null;

  const urls = parseTurnUrls(rawUrls);
  const username = `${options.expSec}:${options.userId}`;
  const credential = createHmac('sha1', secret)
    .update(username)
    .digest('base64');

  return {
    urls: urls.length === 1 ? urls[0] : urls,
    username,
    credential,
  };
}

export function buildWebRtcIceServers(options: {
  iceServersJson?: string;
  turnUrls?: string;
  turnSecret?: string;
  userId: string;
  expSec: number;
  onWarning?: (message: string) => void;
}): { iceServers: IceServerEntry[]; turnConfigured: boolean } {
  const servers: IceServerEntry[] = [];

  const dynamicTurn = (() => {
    try {
      return mintDynamicTurnServer({
        turnUrls: options.turnUrls,
        turnSecret: options.turnSecret,
        userId: options.userId,
        expSec: options.expSec,
      });
    } catch {
      options.onWarning?.('Ignoring invalid CALLS_TURN_URLS configuration.');
      return null;
    }
  })();

  if (dynamicTurn) {
    servers.push(dynamicTurn);
  }

  const customIce = readOptionalTrimmed(options.iceServersJson);
  if (customIce) {
    try {
      servers.push(...parseIceServersJson(customIce));
    } catch {
      options.onWarning?.('Ignoring invalid CALLS_ICE_SERVERS_JSON value.');
    }
  }

  if (servers.length === 0 || (!customIce && dynamicTurn)) {
    servers.push(...DEFAULT_STUN_SERVERS);
  }

  return {
    iceServers: servers,
    turnConfigured: hasTurnEntry(servers),
  };
}
