import { createHash } from 'node:crypto';

export interface CapturedPage {
  sourceId: string;
  sanitizedUrl: string;
  title: string;
  documentVersion: string;
  visibleText: string;
  contentHash: string;
  capturedAt: string;
}

export interface QuoteMatch {
  found: boolean;
  startIndex: number;
  endIndex: number;
  prefix: string;
  exactText: string;
  suffix: string;
}

export interface BrowserEngine {
  captureVisibleText(sourceId: string, signal?: AbortSignal): Promise<CapturedPage>;
  findQuote(sourceId: string, exactText: string): Promise<QuoteMatch>;
  focusSource(sourceId: string, exactText?: string): Promise<boolean>;
}

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'key',
  'api_key',
  'apikey',
  'auth',
  'session',
  'session_id',
  'code',
  'secret',
  'password',
]);

/**
 * Strips sensitive query parameters and fragments from a URL before persistence or model dispatch.
 */
export function sanitizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Strips scripts, styles, and form inputs (<input>, <textarea>, <select>) from HTML
 * and returns normalized visible text.
 */
export function extractVisibleTextFromHtml(html: string): { title: string; visibleText: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() ?? 'Untitled';

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<input[^>]*>/gi, ' ')
    .replace(/<textarea[\s\S]*?<\/textarea>/gi, ' ')
    .replace(/<select[\s\S]*?<\/select>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

  return { title, visibleText: stripped };
}

export function locateQuoteInText(visibleText: string, exactText: string): QuoteMatch {
  const idx = visibleText.indexOf(exactText);
  if (idx === -1 || exactText.length === 0) {
    return {
      found: false,
      startIndex: -1,
      endIndex: -1,
      prefix: '',
      exactText,
      suffix: '',
    };
  }
  const endIndex = idx + exactText.length;
  return {
    found: true,
    startIndex: idx,
    endIndex,
    prefix: visibleText.slice(Math.max(0, idx - 20), idx),
    exactText,
    suffix: visibleText.slice(endIndex, Math.min(visibleText.length, endIndex + 20)),
  };
}

export interface FixturePageInput {
  sourceId: string;
  url: string;
  html: string;
  documentVersion: string;
  failTimes?: number; // Simulate transient timeout/failure (T04)
  delayMs?: number;
}

/**
 * Offline HTML fixture implementation of BrowserEngine for deterministic testing and benchmarks.
 */
export class OfflineFixtureBrowserEngine implements BrowserEngine {
  private readonly pages = new Map<string, FixturePageInput>();
  private readonly attempts = new Map<string, number>();
  public readonly focusedHistory: Array<{ sourceId: string; exactText?: string }> = [];

  registerPage(page: FixturePageInput): void {
    this.pages.set(page.sourceId, { ...page });
    this.attempts.set(page.sourceId, 0);
  }

  updatePage(sourceId: string, html: string, newDocumentVersion: string, url?: string): void {
    const existing = this.pages.get(sourceId);
    if (!existing) throw new Error(`Unknown sourceId: ${sourceId}`);
    this.pages.set(sourceId, {
      ...existing,
      html,
      documentVersion: newDocumentVersion,
      url: url ?? existing.url,
    });
  }

  getDocumentVersion(sourceId: string): string {
    const page = this.pages.get(sourceId);
    if (!page) throw new Error(`Unknown sourceId: ${sourceId}`);
    return page.documentVersion;
  }

  async captureVisibleText(sourceId: string, signal?: AbortSignal): Promise<CapturedPage> {
    const page = this.pages.get(sourceId);
    if (!page) {
      throw new Error(`Page not found: ${sourceId}`);
    }

    if (signal?.aborted) {
      throw new Error('ABORTED');
    }

    if (page.delayMs && page.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, page.delayMs);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new Error('ABORTED'));
          },
          { once: true },
        );
      });
    }

    const attempt = (this.attempts.get(sourceId) ?? 0) + 1;
    this.attempts.set(sourceId, attempt);

    if (page.failTimes && attempt <= page.failTimes) {
      const err = new Error(`Transient page capture timeout for ${sourceId}`);
      err.name = 'TransientError';
      throw err;
    }

    const { title, visibleText } = extractVisibleTextFromHtml(page.html);
    const contentHash = createHash('sha256').update(visibleText).digest('hex').slice(0, 16);

    return {
      sourceId,
      sanitizedUrl: sanitizeUrl(page.url),
      title,
      documentVersion: page.documentVersion,
      visibleText,
      contentHash,
      capturedAt: new Date().toISOString(),
    };
  }

  async findQuote(sourceId: string, exactText: string): Promise<QuoteMatch> {
    const page = this.pages.get(sourceId);
    if (!page) {
      return { found: false, startIndex: -1, endIndex: -1, prefix: '', exactText, suffix: '' };
    }
    const { visibleText } = extractVisibleTextFromHtml(page.html);
    return locateQuoteInText(visibleText, exactText);
  }

  async focusSource(sourceId: string, exactText?: string): Promise<boolean> {
    if (!this.pages.has(sourceId)) return false;
    this.focusedHistory.push({ sourceId, exactText });
    return true;
  }
}

export * from './dom-scripts.ts';
