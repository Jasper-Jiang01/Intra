export interface FaviconFetchResponse {
  ok: boolean;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type FaviconFetcher = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<FaviconFetchResponse>;

export interface ResolveFaviconOptions {
  timeoutMs?: number;
  maxBytes?: number;
  cache?: Map<string, string>;
  cacheKeyPrefix?: string;
  maxCacheEntries?: number;
}

export const MAX_FAVICON_BYTES = 256 * 1024;
export const MAX_FAVICON_DATA_URL_LENGTH = 350 * 1024;
export const FAVICON_FETCH_TIMEOUT_MS = 5000;
export const MAX_FAVICON_CANDIDATES = 3;
export const DEFAULT_MAX_CACHE_ENTRIES = 128;

const ALLOWED_IMAGE_MIMES = new Map<string, string>([
  ['image/png', 'image/png'],
  ['image/x-icon', 'image/x-icon'],
  ['image/vnd.microsoft.icon', 'image/x-icon'],
  ['image/ico', 'image/x-icon'],
  ['image/icon', 'image/x-icon'],
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/gif', 'image/gif'],
  ['image/webp', 'image/webp'],
  ['image/avif', 'image/avif'],
  ['image/svg+xml', 'image/svg+xml'],
  ['image/bmp', 'image/bmp'],
]);

const DATA_IMAGE_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(;[a-z0-9=._+-]+)*,/i;

export function normalizeImageMimeType(contentType: string | null): string | null {
  if (!contentType) return null;
  const semiIdx = contentType.indexOf(';');
  const rawMime = (semiIdx === -1 ? contentType : contentType.slice(0, semiIdx))
    .trim()
    .toLowerCase();
  return ALLOWED_IMAGE_MIMES.get(rawMime) ?? null;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function decodeLeadingText(bytes: Uint8Array, maxLen = 512): string {
  const slice = bytes.subarray(0, Math.min(bytes.length, maxLen));
  const text = Buffer.from(slice).toString('utf8');
  return text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
}

export function sniffImageMimeType(bytes: Uint8Array): string | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // ICO (00 00 01 00) / CUR (00 00 02 00)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    (bytes[2] === 0x01 || bytes[2] === 0x02) &&
    bytes[3] === 0x00
  ) {
    return 'image/x-icon';
  }

  // GIF87a / GIF89a
  if (asciiAt(bytes, 0, 'GIF87a') || asciiAt(bytes, 0, 'GIF89a')) {
    return 'image/gif';
  }

  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // WebP: RIFF....WEBP
  if (bytes.length >= 12 && asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) {
    return 'image/webp';
  }

  // BMP: BM
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }

  // SVG
  const head = decodeLeadingText(bytes, 512);
  if (
    head.startsWith('<svg') ||
    ((head.startsWith('<?xml') || head.startsWith('<!--')) && head.includes('<svg'))
  ) {
    return 'image/svg+xml';
  }

  return null;
}

export function validateInlineDataImageUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_FAVICON_DATA_URL_LENGTH) return null;
  const match = DATA_IMAGE_URL_RE.exec(trimmed);
  if (!match) return null;
  return normalizeImageMimeType(match[1] ?? null) !== null ? trimmed : null;
}

function isLikelyHtml(bytes: Uint8Array): boolean {
  const head = decodeLeadingText(bytes, 256);
  return head.startsWith('<!doctype') || head.startsWith('<html');
}

export async function resolveFaviconDataUrl(
  candidates: readonly string[],
  fetcher: FaviconFetcher,
  options?: ResolveFaviconOptions,
): Promise<string | undefined> {
  const timeoutMs = options?.timeoutMs ?? FAVICON_FETCH_TIMEOUT_MS;
  const maxBytes = options?.maxBytes ?? MAX_FAVICON_BYTES;
  const cache = options?.cache;
  const cacheKeyPrefix = options?.cacheKeyPrefix ?? '';
  const maxCacheEntries = options?.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;

  const seen = new Set<string>();
  const uniqueCandidates: string[] = [];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    uniqueCandidates.push(trimmed);
    if (uniqueCandidates.length >= MAX_FAVICON_CANDIDATES) break;
  }

  for (const candidate of uniqueCandidates) {
    if (candidate.toLowerCase().startsWith('data:')) {
      const valid = validateInlineDataImageUrl(candidate);
      if (valid) return valid;
      continue;
    }

    if (!candidate.startsWith('https://') && !candidate.startsWith('http://')) {
      continue;
    }

    const cacheKey = `${cacheKeyPrefix}\0${candidate}`;
    const cached = cache?.get(cacheKey);
    if (cached) return cached;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetcher(candidate, { signal: controller.signal });
      if (!res.ok) continue;

      const contentLengthHeader = res.headers.get('content-length');
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader.trim());
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          continue;
        }
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > maxBytes) continue;

      let mime = sniffImageMimeType(buf);
      if (!mime) {
        if (isLikelyHtml(buf)) continue;
        mime = normalizeImageMimeType(res.headers.get('content-type'));
      }
      if (!mime) continue;

      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      if (cache) {
        if (cache.size >= maxCacheEntries && !cache.has(cacheKey)) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(cacheKey, dataUrl);
      }
      return dataUrl;
    } catch {
      // Try next favicon candidate
    } finally {
      clearTimeout(timer);
    }
  }

  return undefined;
}
