import { createHash } from 'node:crypto';
import { redactSensitiveText } from './dom-scripts.ts';
import {
  DEFAULT_ERROR_EXTRACTOR_PROFILE,
  finalizeErrorRecordExtraction,
  parseRawCandidateFromHtml,
  sanitizePayloadValue,
  type ErrorExtractorProfile,
  type ErrorRecordExtractionResult,
} from './error-extractor.ts';
import {
  classifyInteractiveRefLock,
  type InteractiveRefEntry,
  type ObservationRegion,
  type RefBinding,
} from './page-ref-registry.ts';
import { extractSemanticLandmarkFromHtml } from './profile-registry.ts';

export interface CapturedPage {
  sourceId: string;
  sanitizedUrl: string;
  title: string;
  documentVersion: string;
  visibleText: string;
  contentHash: string;
  capturedAt: string;
  authWallDetected?: boolean;
}

export interface ControlledTabSummary {
  tabId: string;
  title: string;
  sanitizedUrl: string;
  documentVersion: string;
  isActive: boolean;
  isLeasedByAgent?: boolean;
}

export interface QuoteMatch {
  found: boolean;
  startIndex: number;
  endIndex: number;
  prefix: string;
  exactText: string;
  suffix: string;
}

export interface ObservedPageSnapshot {
  region?: ObservationRegion;
  /** Host-only DOM identities. Removed before projecting observations. */
  nodeTokens?: Record<string, string>;
  delta?: { added: string[]; changed: string[]; removed: string[]; textChanged?: boolean };
  tabId: string;
  title: string;
  sanitizedUrl: string;
  stateFingerprint: string;
  visibleText: string;
  refs: InteractiveRefEntry[];
  authWallDetected: boolean;
}

export interface BrowserEngine {
  captureVisibleText(sourceId: string, signal?: AbortSignal): Promise<CapturedPage>;
  findQuote(sourceId: string, exactText: string): Promise<QuoteMatch>;
  focusSource(sourceId: string, exactText?: string): Promise<boolean>;
  listControlledTabs?(): ControlledTabSummary[];
  openControlledTab?(
    url: string,
    options?: { activate?: boolean },
  ): Promise<ControlledTabSummary> | ControlledTabSummary;
  getActiveTabId?(): string | null;
  /** Ephemeral binding for explicit task handoff. No body or draft values, null if unavailable. */
  getTaskIdentity?(sourceId: string, requireAnchor?: boolean): Promise<string | null>;
  observePage?(sourceId: string, region?: ObservationRegion): Promise<ObservedPageSnapshot>;
  navigateControlled?(
    sourceId: string,
    url: string,
    options?: { allowFile?: boolean },
  ): Promise<{ tabId: string; sanitizedUrl: string; title: string; documentVersion: string }>;
  clickRef?(
    sourceId: string,
    refNumber: number,
    actorLabel?: string,
    checkAccess?: () => void,
    binding?: RefBinding,
  ): Promise<{ ok: boolean; label?: string; error?: string }>;
  fillRef?(
    sourceId: string,
    refNumber: number,
    value: string,
    actorLabel?: string,
    checkAccess?: () => void,
    binding?: RefBinding,
  ): Promise<{ ok: boolean; label?: string; error?: string }>;
  scrollPage?(
    sourceId: string,
    direction: 'down' | 'up' | 'top' | 'bottom',
    amount?: number,
    actorLabel?: string,
  ): Promise<{ ok: boolean }>;
  clearAgentCursor?(sourceId: string): Promise<void>;
  acquireTabLease?(sourceId: string, agentId: string): void;
  releaseTabLease?(sourceId: string, agentId: string): void;
  extractErrorRecord?(
    sourceId: string,
    profile?: ErrorExtractorProfile,
  ): Promise<ErrorRecordExtractionResult>;
  extractSemanticLandmark?(sourceId: string): Promise<ErrorRecordExtractionResult>;
  getSessionTaints?(sourceId: string): Promise<string[]> | string[];
}

const DEFAULT_ALLOWED_QUERY_KEYS = new Set([
  'env',
  'environment',
  'page',
  'per_page',
  'limit',
  'offset',
  'sort',
  'order',
  'tab',
  'view',
  'lang',
  'locale',
  'region',
  'project',
  'service',
  'release',
  'plan',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'sso_token',
  'key',
  'api_key',
  'apikey',
  'x_api_key',
  'x-api-key',
  'auth',
  'authz',
  'session',
  'session_id',
  'sid',
  'code',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'jwt',
  'sig',
  'signature',
  'credential',
  'ticket',
  'st',
]);

/**
 * Allowlist-first URL sanitizer.
 * Strips embedded credentials (`user:pass@`), fragments, and every query parameter not in
 * the explicit allowlist (or whose value triggers `redactSensitiveText`).
 */
export function sanitizeUrl(
  rawUrl: string,
  options?: { allowedQueryKeys?: Iterable<string> },
): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';

    const allowed = new Set(DEFAULT_ALLOWED_QUERY_KEYS);
    if (options?.allowedQueryKeys) {
      for (const k of options.allowedQueryKeys) {
        const lower = k.toLowerCase();
        if (!SENSITIVE_QUERY_KEYS.has(lower)) {
          allowed.add(lower);
        }
      }
    }

    for (const [key, val] of [...parsed.searchParams.entries()]) {
      const lower = key.toLowerCase();
      if (
        SENSITIVE_QUERY_KEYS.has(lower) ||
        !allowed.has(lower) ||
        redactSensitiveText(val) !== val
      ) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Strips scripts, styles, hidden blocks, nav trees, and form inputs (<input>, <textarea>, <select>),
 * then redacts inline secrets/headers and returns normalized visible text.
 */
export function extractVisibleTextFromHtml(
  html: string,
  url = '',
): { title: string; visibleText: string; authWallDetected: boolean } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() ?? 'Untitled';

  const hasPasswordInput = /<input\b[^>]*type=['"]?password['"]?[^>]*>/i.test(html);
  const isAuthUrl = /\/(sso|login|signin|oauth|auth|2fa|mfa)(\/|\?|$)/i.test(url);

  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<textarea[\s\S]*?<\/textarea>/gi, ' ')
    .replace(/<select[\s\S]*?<\/select>/gi, ' ')
    .replace(/<button[\s\S]*?<\/button>/gi, ' ')
    .replace(/<input[^>]*>/gi, ' ')
    .replace(/<([a-z0-9]+)\b[^>]*(?:hidden\b|aria-hidden=['"]true['"]|display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0\b)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|pre|details|summary|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

  const visibleText = redactSensitiveText(stripped);
  const authWallDetected = Boolean(isAuthUrl || (hasPasswordInput && visibleText.length < 600));

  return { title, visibleText, authWallDetected };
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
  selectedText?: string;
  failTimes?: number; // Simulate transient timeout/failure (T04)
  delayMs?: number;
}

/**
 * Offline HTML fixture implementation of BrowserEngine for deterministic testing and benchmarks.
 */
export class OfflineFixtureBrowserEngine implements BrowserEngine {
  private readonly pages = new Map<string, FixturePageInput>();
  private readonly attempts = new Map<string, number>();
  private readonly leases = new Map<string, Set<string>>();
  private readonly sessionTaints = new Map<string, string[]>();
  private readonly mockRefsByTab = new Map<string, InteractiveRefEntry[]>();
  private activeSourceId: string | null = null;
  private tabCounter = 0;
  public readonly focusedHistory: Array<{ sourceId: string; exactText?: string }> = [];
  public readonly actionHistory: Array<{
    type: 'navigate' | 'click' | 'fill' | 'scroll';
    sourceId: string;
    detail: string;
  }> = [];

  registerPage(page: FixturePageInput): void {
    this.pages.set(page.sourceId, { ...page });
    this.attempts.set(page.sourceId, 0);
    if (!this.activeSourceId) {
      this.activeSourceId = page.sourceId;
    }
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

  setUserSelection(sourceId: string, selectedText: string): void {
    const existing = this.pages.get(sourceId);
    if (!existing) throw new Error(`Unknown sourceId: ${sourceId}`);
    this.pages.set(sourceId, {
      ...existing,
      selectedText,
    });
  }

  setSessionTaints(sourceId: string, taints: string[]): void {
    this.sessionTaints.set(sourceId, [...taints]);
  }

  getSessionTaints(sourceId: string): string[] {
    return [...(this.sessionTaints.get(sourceId) ?? [])];
  }

  getDocumentVersion(sourceId: string): string {
    const page = this.pages.get(sourceId);
    if (!page) throw new Error(`Unknown sourceId: ${sourceId}`);
    return page.documentVersion;
  }

  async getTaskIdentity(sourceId: string, requireAnchor = false): Promise<string | null> {
    const page = this.pages.get(sourceId);
    if (!page || !/^https?:\/\//i.test(page.url)) return null;
    const raw = parseRawCandidateFromHtml(page.html, page.url, DEFAULT_ERROR_EXTRACTOR_PROFILE);
    if (
      (requireAnchor && !raw.recordId && !raw.accountOrTenant && !raw.project &&
        !/<main\b|role=["']main["']/i.test(page.html)) ||
      raw.authWallDetected ||
      raw.asyncLoadingDetected ||
      /<input\b[^>]*autocomplete=['"]?(?:current-password|one-time-code)\b/i.test(page.html) ||
      extractVisibleTextFromHtml(page.html, page.url).authWallDetected
    ) return null;
    return createHash('sha256').update(JSON.stringify([
      sourceId, page.documentVersion, page.url, raw.accountOrTenant, raw.project, raw.recordId,
    ])).digest('hex');
  }

  listControlledTabs(): ControlledTabSummary[] {
    return [...this.pages.values()].map((p) => {
      const { title } = extractVisibleTextFromHtml(p.html, p.url);
      return {
        tabId: p.sourceId,
        title,
        sanitizedUrl: sanitizeUrl(p.url),
        documentVersion: p.documentVersion,
        isActive: this.activeSourceId === p.sourceId,
        isLeasedByAgent: (this.leases.get(p.sourceId)?.size ?? 0) > 0,
      };
    });
  }

  openControlledTab(
    url: string,
    options?: { activate?: boolean },
  ): ControlledTabSummary {
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      throw new Error('Only http(s):// URLs are permitted in controlled browser container.');
    }
    this.tabCounter += 1;
    const sourceId = `tab_ext_${this.tabCounter}`;
    this.registerPage({
      sourceId,
      url,
      html: `<!DOCTYPE html><html><head><title>${sanitizeUrl(url)}</title></head><body></body></html>`,
      documentVersion: 'doc_v1',
    });
    if (options?.activate !== false) {
      this.activeSourceId = sourceId;
    }
    return this.listControlledTabs().find((t) => t.tabId === sourceId)!;
  }

  acquireTabLease(sourceId: string, agentId: string): void {
    const holders = this.leases.get(sourceId) ?? new Set<string>();
    holders.add(agentId);
    this.leases.set(sourceId, holders);
  }

  releaseTabLease(sourceId: string, agentId: string): void {
    const holders = this.leases.get(sourceId);
    if (!holders) return;
    holders.delete(agentId);
    if (holders.size === 0) {
      this.leases.delete(sourceId);
    }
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

    const { title, visibleText, authWallDetected } = extractVisibleTextFromHtml(
      page.html,
      page.url,
    );
    const contentHash = createHash('sha256').update(visibleText).digest('hex').slice(0, 16);

    return {
      sourceId,
      sanitizedUrl: sanitizeUrl(page.url),
      title,
      documentVersion: page.documentVersion,
      visibleText,
      contentHash,
      capturedAt: new Date().toISOString(),
      authWallDetected,
    };
  }

  async findQuote(sourceId: string, exactText: string): Promise<QuoteMatch> {
    const page = this.pages.get(sourceId);
    if (!page) {
      return { found: false, startIndex: -1, endIndex: -1, prefix: '', exactText, suffix: '' };
    }
    const { visibleText } = extractVisibleTextFromHtml(page.html, page.url);
    return locateQuoteInText(visibleText, exactText);
  }

  async focusSource(sourceId: string, exactText?: string): Promise<boolean> {
    if (!this.pages.has(sourceId)) return false;
    this.activeSourceId = sourceId;
    this.focusedHistory.push({ sourceId, exactText });
    return true;
  }

  getActiveTabId(): string | null {
    return this.activeSourceId;
  }

  setMockRefs(sourceId: string, refs: InteractiveRefEntry[]): void {
    this.mockRefsByTab.set(sourceId, refs.map((r) => ({ ...r })));
  }

  private extractFixtureRefs(html: string): InteractiveRefEntry[] {
    const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, ' ');
    const refs: InteractiveRefEntry[] = [];
    const tagRe = /<(button|input|textarea|select|a)\b([^>]*)>([\s\S]*?)<\/\1>|<input\b([^>]*)\/?>/gi;
    let seq = 0;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(cleanHtml)) !== null) {
      const tag = (m[1] ?? 'input').toLowerCase();
      const attrs = m[2] ?? m[4] ?? '';
      const inner = (m[3] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const typeM = attrs.match(/\btype=['"]([^'"]+)['"]/i);
      const inputType = tag === 'input' ? (typeM?.[1] ?? 'text').toLowerCase() : undefined;
      const ariaM = attrs.match(/\baria-label=['"]([^'"]+)['"]/i);
      const placeholderM = attrs.match(/\bplaceholder=['"]([^'"]+)['"]/i);
      const titleM = attrs.match(/\btitle=['"]([^'"]+)['"]/i);
      const nameM = attrs.match(/\bname=['"]([^'"]+)['"]/i);
      const idM = attrs.match(/\bid=['"]([^'"]+)['"]/i);
      const isFormField = tag === 'input' || tag === 'textarea' || tag === 'select';
      const label = (
        ariaM?.[1] ??
        placeholderM?.[1] ??
        titleM?.[1] ??
        nameM?.[1] ??
        (isFormField ? (idM?.[1] ?? '') : inner)
      )
        .trim()
        .slice(0, 80);
      const role =
        tag === 'button' || inputType === 'submit'
          ? 'button'
          : tag === 'a'
            ? 'link'
            : tag === 'select'
              ? 'combobox'
              : 'textbox';
      const isSecret = /\b(?:data-secret|data-sensitive|data-masked)\b/i.test(attrs);
      const lock = classifyInteractiveRefLock({
        tag,
        role,
        name: label,
        inputType,
        isSecret,
      });
      seq += 1;
      refs.push({
        ref: `@${seq}`,
        role,
        name: inputType === 'password' ? '[REDACTED_PASSWORD_FIELD]' : label,
        tag,
        ...(inputType ? { inputType } : {}),
        locked: lock.locked,
        ...(lock.lockReason ? { lockReason: lock.lockReason } : {}),
      });
    }
    return refs;
  }

  async observePage(sourceId: string, region: ObservationRegion = 'full'): Promise<ObservedPageSnapshot> {
    if (region !== 'full') {
      throw Object.assign(new Error('This engine has no live DOM layout.'), { code: 'REGION_UNAVAILABLE' });
    }
    const page = this.pages.get(sourceId);
    if (!page) {
      throw new Error(`Page not found: ${sourceId}`);
    }
    const { title, visibleText, authWallDetected } = extractVisibleTextFromHtml(
      page.html,
      page.url,
    );
    const taints = await this.getSessionTaints(sourceId);
    const scrubbedText = sanitizePayloadValue(visibleText, { sessionTaints: taints });
    const contentHash = createHash('sha256').update(scrubbedText).digest('hex').slice(0, 16);
    const refs = this.mockRefsByTab.get(sourceId) ?? this.extractFixtureRefs(page.html);
    return {
      tabId: sourceId,
      title,
      sanitizedUrl: sanitizeUrl(page.url),
      stateFingerprint: `${page.documentVersion}:${contentHash}`,
      visibleText: scrubbedText,
      refs: refs.map((r) => ({
        ...r,
        name:
          r.inputType === 'password'
            ? '[REDACTED_PASSWORD_FIELD]'
            : sanitizePayloadValue(r.name, { sessionTaints: taints }),
      })),
      authWallDetected,
    };
  }

  async navigateControlled(
    sourceId: string,
    url: string,
  ): Promise<{ tabId: string; sanitizedUrl: string; title: string; documentVersion: string }> {
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      throw new Error('Only http(s):// URLs are permitted.');
    }
    const existing = this.pages.get(sourceId);
    const nextVer = existing
      ? `doc_v${Number((existing.documentVersion.match(/\d+/)?.[0] ?? '1')) + 1}`
      : 'doc_v1';
    if (existing) {
      this.pages.set(sourceId, { ...existing, url, documentVersion: nextVer });
    } else {
      this.registerPage({
        sourceId,
        url,
        html: `<!DOCTYPE html><html><head><title>${sanitizeUrl(url)}</title></head><body><main><p>Loaded ${sanitizeUrl(url)}</p></main></body></html>`,
        documentVersion: nextVer,
      });
    }
    this.activeSourceId = sourceId;
    this.actionHistory.push({ type: 'navigate', sourceId, detail: sanitizeUrl(url) });
    const { title } = extractVisibleTextFromHtml(this.pages.get(sourceId)!.html, url);
    return {
      tabId: sourceId,
      sanitizedUrl: sanitizeUrl(url),
      title,
      documentVersion: nextVer,
    };
  }

  async clickRef(
    sourceId: string,
    refNumber: number,
  ): Promise<{ ok: boolean; label?: string; error?: string }> {
    const page = this.pages.get(sourceId);
    if (!page) return { ok: false, error: 'PAGE_NOT_FOUND' };
    const refs = this.mockRefsByTab.get(sourceId) ?? this.extractFixtureRefs(page.html);
    const target = refs.find((r) => r.ref === `@${refNumber}`);
    if (!target) return { ok: false, error: 'REF_NOT_FOUND' };
    if (target.locked) return { ok: false, error: 'REF_LOCKED_HUMAN_ONLY' };
    this.actionHistory.push({ type: 'click', sourceId, detail: target.ref });
    return { ok: true, label: target.name || target.ref };
  }

  async fillRef(
    sourceId: string,
    refNumber: number,
    value: string,
  ): Promise<{ ok: boolean; label?: string; error?: string }> {
    const page = this.pages.get(sourceId);
    if (!page) return { ok: false, error: 'PAGE_NOT_FOUND' };
    const refs = this.mockRefsByTab.get(sourceId) ?? this.extractFixtureRefs(page.html);
    const target = refs.find((r) => r.ref === `@${refNumber}`);
    if (!target) return { ok: false, error: 'REF_NOT_FOUND' };
    if (target.locked) return { ok: false, error: 'REF_LOCKED_HUMAN_ONLY' };
    this.actionHistory.push({ type: 'fill', sourceId, detail: `${target.ref}=${value}` });
    return { ok: true, label: target.name || target.ref };
  }

  async scrollPage(
    sourceId: string,
    direction: 'down' | 'up' | 'top' | 'bottom',
    amount?: number,
  ): Promise<{ ok: boolean }> {
    if (!this.pages.has(sourceId)) return { ok: false };
    this.actionHistory.push({ type: 'scroll', sourceId, detail: `${direction}:${amount ?? 520}` });
    return { ok: true };
  }

  async extractErrorRecord(
    sourceId: string,
    profile: ErrorExtractorProfile = DEFAULT_ERROR_EXTRACTOR_PROFILE,
  ): Promise<ErrorRecordExtractionResult> {
    const page = this.pages.get(sourceId);
    if (!page) {
      return {
        ok: false,
        errorCode: 'TAB_UNAVAILABLE',
        message: `目标页面不存在或已关闭 (${sourceId})`,
      };
    }
    const raw = parseRawCandidateFromHtml(page.html, page.url, profile);
    if (page.selectedText !== undefined) {
      raw.selectedText = page.selectedText;
    }
    return finalizeErrorRecordExtraction({
      raw,
      url: page.url,
      documentVersion: page.documentVersion,
      profile,
      sessionTaints: await this.getSessionTaints(sourceId),
    });
  }

  async extractSemanticLandmark(sourceId: string): Promise<ErrorRecordExtractionResult> {
    const page = this.pages.get(sourceId);
    if (!page) {
      return {
        ok: false,
        errorCode: 'TAB_UNAVAILABLE',
        message: `目标页面不存在或已关闭 (${sourceId})`,
      };
    }
    return extractSemanticLandmarkFromHtml({
      html: page.html,
      url: page.url,
      documentVersion: page.documentVersion,
      sessionTaints: await this.getSessionTaints(sourceId),
    });
  }
}

export * from './dom-scripts.ts';
export * from './error-extractor.ts';
export * from './profile-registry.ts';
export * from './element-resolver.ts';
export * from './page-ref-registry.ts';
export * from './action-scripts.ts';
