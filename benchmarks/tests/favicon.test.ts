import { describe, expect, it, vi } from 'vitest';
import {
  MAX_FAVICON_BYTES,
  MAX_FAVICON_DATA_URL_LENGTH,
  resolveFaviconDataUrl,
  type FaviconFetchResponse,
} from '../../apps/browser/src/main/favicon.ts';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const ICO_BYTES = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10]);
const SVG_BYTES = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg"></svg>',
  'utf8',
);

function makeResponse(
  body: Buffer,
  options?: { ok?: boolean; headers?: Record<string, string> },
): FaviconFetchResponse {
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(options?.headers ?? {})) {
    normalized.set(k.toLowerCase(), v);
  }
  return {
    ok: options?.ok ?? true,
    headers: {
      get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
    },
    arrayBuffer: async () => {
      const ab = new ArrayBuffer(body.byteLength);
      new Uint8Array(ab).set(body);
      return ab;
    },
  };
}

describe('favicon resolver', () => {
  it('fetches PNG and ICO favicons and converts them to base64 data URLs', async () => {
    const pngFetcher = vi.fn(async () =>
      makeResponse(PNG_BYTES, { headers: { 'content-type': 'image/png' } }),
    );
    const pngUrl = await resolveFaviconDataUrl(['https://example.com/icon.png'], pngFetcher);
    expect(pngUrl).toBe(`data:image/png;base64,${PNG_BYTES.toString('base64')}`);

    const icoFetcher = vi.fn(async () =>
      makeResponse(ICO_BYTES, { headers: { 'content-type': 'image/vnd.microsoft.icon' } }),
    );
    const icoUrl = await resolveFaviconDataUrl(['https://example.com/favicon.ico'], icoFetcher);
    expect(icoUrl).toBe(`data:image/x-icon;base64,${ICO_BYTES.toString('base64')}`);
  });

  it('uses magic-byte sniffing to override application/octet-stream and detects SVG', async () => {
    const pngUrl = await resolveFaviconDataUrl(
      ['https://example.com/icon'],
      async () => makeResponse(PNG_BYTES, { headers: { 'content-type': 'application/octet-stream' } }),
    );
    expect(pngUrl).toBe(`data:image/png;base64,${PNG_BYTES.toString('base64')}`);

    const svgUrl = await resolveFaviconDataUrl(
      ['https://example.com/icon.svg'],
      async () => makeResponse(SVG_BYTES, { headers: { 'content-type': 'application/octet-stream' } }),
    );
    expect(svgUrl).toBe(`data:image/svg+xml;base64,${SVG_BYTES.toString('base64')}`);
  });

  it('rejects HTML error pages even if content-type claims image/x-icon', async () => {
    const htmlBytes = Buffer.from('<!doctype html><html><body>Not found</body></html>', 'utf8');
    const result = await resolveFaviconDataUrl(
      ['https://example.com/favicon.ico'],
      async () => makeResponse(htmlBytes, { headers: { 'content-type': 'image/x-icon' } }),
    );
    expect(result).toBeUndefined();
  });

  it('blocks non-HTTP(S) schemes and rejects oversized content-length or body', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/big-header.png')) {
        return makeResponse(PNG_BYTES, {
          headers: {
            'content-type': 'image/png',
            'content-length': String(MAX_FAVICON_BYTES + 1),
          },
        });
      }
      if (url.endsWith('/big-body.png')) {
        return makeResponse(Buffer.alloc(MAX_FAVICON_BYTES + 1, 0x89), {
          headers: { 'content-type': 'image/png' },
        });
      }
      return makeResponse(PNG_BYTES, { headers: { 'content-type': 'image/png' } });
    });

    const blocked = await resolveFaviconDataUrl(
      ['file:///etc/passwd', 'javascript:alert(1)'],
      fetcher,
    );
    expect(blocked).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();

    const oversized = await resolveFaviconDataUrl(
      ['https://example.com/big-header.png', 'https://example.com/big-body.png'],
      fetcher,
    );
    expect(oversized).toBeUndefined();
  });

  it('falls back to the next candidate when the first returns 404 or throws', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/first.ico')) {
        throw new Error('network error');
      }
      if (url.endsWith('/second.ico')) {
        return makeResponse(Buffer.alloc(0), { ok: false });
      }
      return makeResponse(ICO_BYTES, { headers: { 'content-type': 'image/x-icon' } });
    });

    const result = await resolveFaviconDataUrl(
      [
        'https://example.com/first.ico',
        'https://example.com/second.ico',
        'https://example.com/third.ico',
      ],
      fetcher,
    );
    expect(result).toBe(`data:image/x-icon;base64,${ICO_BYTES.toString('base64')}`);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('validates inline data URLs strictly', async () => {
    const fetcher = vi.fn();
    const valid = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;
    expect(await resolveFaviconDataUrl([valid], fetcher)).toBe(valid);
    expect(await resolveFaviconDataUrl(['data:text/html,<script>alert(1)</script>'], fetcher)).toBeUndefined();
    const oversized = `data:image/png;base64,${'A'.repeat(MAX_FAVICON_DATA_URL_LENGTH)}`;
    expect(await resolveFaviconDataUrl([oversized], fetcher)).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('caches resolved favicons per partition prefix', async () => {
    const cache = new Map<string, string>();
    const fetcher = vi.fn(async () =>
      makeResponse(PNG_BYTES, { headers: { 'content-type': 'image/png' } }),
    );
    const url = 'https://example.com/favicon.png';

    const first = await resolveFaviconDataUrl([url], fetcher, {
      cache,
      cacheKeyPrefix: 'persist:intra-browsing',
    });
    const second = await resolveFaviconDataUrl([url], fetcher, {
      cache,
      cacheKeyPrefix: 'persist:intra-browsing',
    });
    const otherPartition = await resolveFaviconDataUrl([url], fetcher, {
      cache,
      cacheKeyPrefix: 'persist:intra-work',
    });

    expect(first).toBe(second);
    expect(otherPartition).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
