import { createHash } from 'node:crypto';
import { redactSensitiveText } from './dom-scripts.ts';
import { sanitizeUrl } from './index.ts';

export interface ErrorFieldRule {
  key: string;
  label: string;
  selectors: string[];
  dataFieldAttr?: string;
  required?: boolean;
  maxLength?: number;
}

export interface ErrorExtractorProfile {
  profileId: string;
  name: string;
  tenantSelectors: string[];
  projectSelectors: string[];
  recordIdSelectors: string[];
  fields: ErrorFieldRule[];
  defaultExcludedCategories: string[];
}

export const DEFAULT_ERROR_EXTRACTOR_PROFILE: ErrorExtractorProfile = {
  profileId: 'internal_error_console.v1',
  name: '企业自研监控报错详情模板 (含 APM Dashboard & 内部抽屉台)',
  tenantSelectors: ['[data-intra-tenant]', '#ctx-tenant'],
  projectSelectors: ['[data-intra-project]', '#ctx-project'],
  recordIdSelectors: [
    '[data-testid="issue-id"]',
    '[data-intra-record-id]',
    '[data-intra-field="recordId"]',
    '#field-record-id',
  ],
  fields: [
    {
      key: 'errorType',
      label: '错误类型',
      selectors: ['.exception-type', '[data-intra-field="errorType"]', '#field-error-type'],
      dataFieldAttr: 'errorType',
      required: true,
      maxLength: 400,
    },
    {
      key: 'errorMessage',
      label: '异常信息',
      selectors: ['.exception-message'],
      required: false,
      maxLength: 500,
    },
    {
      key: 'occurredAt',
      label: '发生时间',
      selectors: ['[data-intra-field="occurredAt"]', '#field-occurred-at'],
      dataFieldAttr: 'occurredAt',
      required: false,
      maxLength: 160,
    },
    {
      key: 'releaseVersion',
      label: '发布版本',
      selectors: ['[data-intra-field="releaseVersion"]', '#field-release-version'],
      dataFieldAttr: 'releaseVersion',
      required: false,
      maxLength: 240,
    },
    {
      key: 'envMetrics',
      label: '环境与指标',
      selectors: ['[data-intra-field="envMetrics"]'],
      required: false,
      maxLength: 240,
    },
    {
      key: 'endpointStatus',
      label: '接口与状态',
      selectors: ['[data-intra-field="endpointStatus"]'],
      required: false,
      maxLength: 240,
    },
    {
      key: 'stackSummary',
      label: '堆栈摘要',
      selectors: ['[data-intra-field="stackSummary"]', '#field-stack-summary'],
      dataFieldAttr: 'stackSummary',
      required: true,
      maxLength: 2400,
    },
    {
      key: 'breadcrumbsSummary',
      label: '关键链路',
      selectors: ['[data-intra-field="breadcrumbsSummary"]'],
      required: false,
      maxLength: 800,
    },
    {
      key: 'traceId',
      label: '链路标识',
      selectors: ['[data-intra-field="traceId"]', '#field-trace-id'],
      dataFieldAttr: 'traceId',
      required: false,
      maxLength: 160,
    },
  ],
  defaultExcludedCategories: [
    '用户邮箱',
    '手机号',
    '请求头(Authorization/X-API-Key)',
    'Cookie',
    '原始请求体与未保存草稿',
  ],
};

export interface RecordIdentityAnchor {
  accountOrTenant: string;
  project: string;
  recordId: string;
  sanitizedUrl: string;
  documentVersion: string;
  domHash: string;
}

export interface SanitizedFieldEntry {
  key: string;
  label: string;
  value: string;
  truncated: boolean;
}

export type ExtractionFailureCode =
  | 'AUTH_WALL_PAUSED'
  | 'ASYNC_LOADING_INCOMPLETE'
  | 'MISSING_IDENTITY_ANCHOR'
  | 'MISSING_REQUIRED_FIELDS'
  | 'TAB_UNAVAILABLE';

export interface ErrorRecordExtractionSuccess {
  ok: true;
  profileId: string;
  sourceLabel: string;
  anchor: RecordIdentityAnchor;
  fields: SanitizedFieldEntry[];
  missingFields: string[];
  truncatedFields: string[];
  excludedCategories: string[];
  quoteAnchorText: string;
  capturedAt: string;
}

export interface ErrorRecordExtractionFailure {
  ok: false;
  errorCode: ExtractionFailureCode;
  message: string;
  authWallDetected?: boolean;
}

export type ErrorRecordExtractionResult =
  | ErrorRecordExtractionSuccess
  | ErrorRecordExtractionFailure;

export interface RawDomErrorCandidate {
  authWallDetected: boolean;
  asyncLoadingDetected?: boolean;
  accountOrTenant: string;
  project: string;
  recordId: string;
  pageTitle?: string;
  selectedText?: string;
  quoteAnchorHint?: string;
  rawFields: Record<string, string>;
}

/**
 * Second-pass value-level sensitive data scrubber (`PayloadSanitizer`).
 * Scrubs emails, mobile phone numbers, raw JSON card/password payloads,
 * Authorization/Cookie/X-API-Key headers, JWTs, PATs, and inline URL query tokens.
 */
export function sanitizePayloadValue(rawValue: string): string {
  if (!rawValue) return '';
  let text = redactSensitiveText(rawValue);

  text = text.replace(
    /\{[^{}\n]*(?:"(?:cvv|cardPan|pan|card_number|password|client_secret)"\s*:)[^{}\n]*\}/gi,
    '[REDACTED_RAW_BODY]',
  );

  text = text.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED_EMAIL]',
  );

  text = text.replace(
    /(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}\b/g,
    '[REDACTED_PHONE]',
  );

  return text.trim();
}

/**
 * Builds the in-page DOM extraction script executed inside `WebContentsView` (or `happy-dom`).
 * Supports both `[data-intra-*]` custom consoles and Sentry/Internal APM `[data-testid="issue-detail-root"]` layouts.
 * Never reads `<textarea>`, `<input>`, `<nav class="sidebar">`, or `[data-testid="request-section"]` secret tables.
 */
export function buildDomErrorExtractScript(
  profile: ErrorExtractorProfile = DEFAULT_ERROR_EXTRACTOR_PROFILE,
): string {
  const serializedProfile = JSON.stringify(profile);
  return `(() => {
    const profile = ${serializedProfile};

    function isHidden(el) {
      if (!el || el.nodeType !== 1) return true;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      const st = window.getComputedStyle(el);
      return st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0';
    }

    function readFirst(selectors, attrPreference) {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && !isHidden(el)) {
          if (attrPreference && el.getAttribute(attrPreference)) {
            return (el.getAttribute(attrPreference) || '').trim();
          }
          return (el.textContent || '').replace(/[ \\t]+/g, ' ').trim();
        }
      }
      return '';
    }

    // Extract Tags map from .tags-grid .tag if present (APM dashboard pattern)
    const tagsMap = {};
    document.querySelectorAll('[data-testid="tags-section"] .tag, .tags-grid .tag').forEach((tagEl) => {
      if (isHidden(tagEl)) return;
      const k = (tagEl.querySelector('.k')?.textContent || '').trim();
      const v = (tagEl.querySelector('.v')?.textContent || '').trim();
      if (k && v) tagsMap[k] = v;
    });

    // Extract Breadcrumbs summary & tenant/trace identifiers if present
    const crumbRows = [];
    let detectedTenantFromCrumb = '';
    let detectedTraceFromCrumb = '';
    document.querySelectorAll('[data-testid="breadcrumbs-section"] tbody tr').forEach((tr) => {
      if (isHidden(tr)) return;
      const cells = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent || '').replace(/\\s+/g, ' ').trim());
      if (cells.length >= 3) {
        const msg = cells[2] || '';
        crumbRows.push(cells.join(' | '));
        const tenantM = msg.match(/\\btenant_id=([A-Za-z0-9_-]+)/i);
        if (tenantM && tenantM[1]) detectedTenantFromCrumb = tenantM[1];
        const traceM = msg.match(/\\btrace_id=([A-Za-z0-9_-]+)/i);
        if (traceM && traceM[1]) detectedTraceFromCrumb = traceM[1];
      }
    });

    const recordId = readFirst(profile.recordIdSelectors, 'data-intra-record-id');
    const accountOrTenant =
      readFirst(profile.tenantSelectors, 'data-intra-tenant') ||
      detectedTenantFromCrumb ||
      tagsMap['tenant'] ||
      (document.querySelector('[data-testid="issue-detail-root"]') ? 'internal-apm-workspace' : '');
    const project =
      readFirst(profile.projectSelectors, 'data-intra-project') ||
      tagsMap['service'] ||
      '';

    const rawFields = {};
    for (const f of profile.fields) {
      let val = '';
      for (const sel of f.selectors) {
        const el = document.querySelector(sel);
        if (el && !isHidden(el)) {
          val = el.tagName === 'PRE'
            ? (el.textContent || '').replace(/\\r\\n/g, '\\n').trim()
            : (el.textContent || '').replace(/\\s+/g, ' ').trim();
          if (val) break;
        }
      }
      if (val) rawFields[f.key] = val;
    }

    // APM Dashboard composite allowlisted fields
    if (!rawFields['releaseVersion'] && tagsMap['release']) {
      rawFields['releaseVersion'] = tagsMap['release'];
    }
    if (!rawFields['envMetrics'] && (tagsMap['environment'] || tagsMap['release'])) {
      const eventsCount = readFirst(['[data-testid="events-count"]']);
      const usersCount = readFirst(['[data-testid="users-count"]']);
      const parts = [];
      if (tagsMap['environment']) parts.push('environment: ' + tagsMap['environment']);
      if (tagsMap['release']) parts.push('release: ' + tagsMap['release']);
      if (eventsCount) parts.push('events: ' + eventsCount);
      if (usersCount) parts.push('users: ' + usersCount);
      rawFields['envMetrics'] = parts.join(' | ');
    }

    if (!rawFields['endpointStatus'] && (tagsMap['endpoint'] || tagsMap['http.status_code'])) {
      const parts = [];
      if (tagsMap['endpoint']) parts.push(tagsMap['endpoint']);
      if (tagsMap['http.status_code']) parts.push('status_code: ' + tagsMap['http.status_code']);
      rawFields['endpointStatus'] = parts.join(' | ');
    }

    if (!rawFields['stackSummary']) {
      const inAppFrames = Array.from(
        document.querySelectorAll('[data-testid="stacktrace-section"] details.frame[data-in-app="true"]')
      ).filter((el) => !isHidden(el));
      if (inAppFrames.length > 0) {
        const frameSummaries = inAppFrames.map((frame) => {
          const sum = (frame.querySelector('summary')?.textContent || '').replace(/\\s+/g, ' ').trim();
          const errLine = (frame.querySelector('.code-line-err')?.textContent || '').replace(/\\s+/g, ' ').trim();
          return errLine ? sum + '\\n  ' + errLine : sum;
        });
        rawFields['stackSummary'] = frameSummaries.join('\\n');
      }
    }

    if (!rawFields['breadcrumbsSummary'] && crumbRows.length > 0) {
      const lastRow = crumbRows[crumbRows.length - 1];
      rawFields['breadcrumbsSummary'] = 'count: ' + crumbRows.length + ' | latest: ' + lastRow;
    }

    if (!rawFields['traceId'] && detectedTraceFromCrumb) {
      rawFields['traceId'] = detectedTraceFromCrumb;
    }

    // Auth wall check: only trigger when on an auth URL OR when password input appears WITHOUT an authenticated error record
    const hasVisiblePassword = Array.from(document.querySelectorAll('input[type="password"]')).some(
      (inp) => !isHidden(inp)
    );
    const bodyTextLen = ((document.body && document.body.textContent) || '').trim().length;
    const locHref = (window.location && window.location.href) || '';
    const isAuthUrl = /\\/(sso|login|signin|oauth|auth|2fa|mfa)(\\/|\\?|$)/i.test(locHref);
    const authWallDetected = Boolean(isAuthUrl || (hasVisiblePassword && !recordId && bodyTextLen < 800));

    const busyNode = document.querySelector(
      'main [aria-busy="true"], [data-testid="stacktrace-section"][aria-busy="true"], [data-loading="true"], .skeleton-loading'
    );
    const asyncLoadingDetected = Boolean(busyNode && !isHidden(busyNode));

    // Read explicit user mouse selection as safe fallback when page doesn't match a preset template
    let selectedText = '';
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        const anchorNode = sel.anchorNode;
        const anchorEl = anchorNode && anchorNode.nodeType === 1 ? anchorNode : anchorNode?.parentElement;
        const tag = anchorEl?.tagName || '';
        const inForbiddenInput =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          Boolean(anchorEl?.closest && anchorEl.closest('textarea, input, [data-secret], [data-sensitive]'));
        if (!inForbiddenInput) {
          selectedText = sel.toString().replace(/\\r\\n/g, '\\n').trim();
        }
      }
    } catch (_e) {}

    return {
      authWallDetected,
      asyncLoadingDetected,
      accountOrTenant,
      project,
      recordId,
      pageTitle: (document.title || '').trim(),
      selectedText,
      quoteAnchorHint: rawFields['errorMessage'] || recordId,
      rawFields
    };
  })()`;
}

/**
 * Deterministic offline HTML parser matching `buildDomErrorExtractScript` for fixture testing.
 */
export function parseRawCandidateFromHtml(
  html: string,
  url: string,
  profile: ErrorExtractorProfile = DEFAULT_ERROR_EXTRACTOR_PROFILE,
): RawDomErrorCandidate {
  const cleanHtml = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(
      /<([a-z0-9]+)\b[^>]*(?:hidden\b|aria-hidden=['"]true['"]|display\s*:\s*none|visibility\s*:\s*hidden)[^>]*>[\s\S]*?<\/\1>/gi,
      '',
    );

  const decodeEntities = (s: string) =>
    s
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&rarr;|→/g, '→')
      .replace(/[ \t]+/g, ' ')
      .trim();

  const matchAttrOrText = (attrName: string, idOrTestIdFallback?: string): string => {
    const attrRe = new RegExp(`${attrName}=['"]([^'"]+)['"]`, 'i');
    const attrM = cleanHtml.match(attrRe);
    if (attrM?.[1]?.trim()) return attrM[1].trim();
    if (idOrTestIdFallback) {
      const idRe = new RegExp(
        `<([a-z0-9]+)\\b[^>]*(?:id|data-testid)=['"]${idOrTestIdFallback}['"][^>]*>([\\s\\S]*?)<\\/\\1>`,
        'i',
      );
      const idM = cleanHtml.match(idRe);
      if (idM?.[2]) return decodeEntities(idM[2]);
    }
    return '';
  };

  // Parse APM `.tag` pairs (`<span class="k">...</span><span class="v">...</span>`)
  const tagsMap: Record<string, string> = {};
  const tagRegex =
    /<div\s+class=['"]tag['"][^>]*>\s*<span\s+class=['"]k['"][^>]*>([\s\S]*?)<\/span>\s*<span\s+class=['"]v['"][^>]*>([\s\S]*?)<\/span>\s*<\/div>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(cleanHtml)) !== null) {
    const k = decodeEntities(tagMatch[1] ?? '');
    const v = decodeEntities(tagMatch[2] ?? '');
    if (k && v) tagsMap[k] = v;
  }

  // Parse APM breadcrumbs table rows
  const crumbRows: string[] = [];
  let detectedTenantFromCrumb = '';
  let detectedTraceFromCrumb = '';
  const crumbSectionMatch = cleanHtml.match(
    /<section\b[^>]*data-testid=['"]breadcrumbs-section['"][^>]*>([\s\S]*?)<\/section>/i,
  );
  if (crumbSectionMatch?.[1]) {
    const tbodyMatch = crumbSectionMatch[1].match(/<tbody>([\s\S]*?)<\/tbody>/i);
    if (tbodyMatch?.[1]) {
      const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let trM: RegExpExecArray | null;
      while ((trM = trRegex.exec(tbodyMatch[1])) !== null) {
        const cells: string[] = [];
        const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
        let tdM: RegExpExecArray | null;
        while ((tdM = tdRegex.exec(trM[1] ?? '')) !== null) {
          cells.push(decodeEntities(tdM[1] ?? ''));
        }
        if (cells.length >= 3) {
          crumbRows.push(cells.join(' | '));
          const msg = cells[2] ?? '';
          const tM = msg.match(/\btenant_id=([A-Za-z0-9_-]+)/i);
          if (tM?.[1]) detectedTenantFromCrumb = tM[1];
          const trcM = msg.match(/\btrace_id=([A-Za-z0-9_-]+)/i);
          if (trcM?.[1]) detectedTraceFromCrumb = trcM[1];
        }
      }
    }
  }

  const recordId =
    matchAttrOrText('data-intra-record-id', 'issue-id') ||
    matchAttrOrText('data-intra-record-id', 'field-record-id') ||
    (() => {
      const m = cleanHtml.match(
        /<([a-z0-9]+)\b[^>]*data-intra-field=['"]recordId['"][^>]*>([\s\S]*?)<\/\1>/i,
      );
      return m?.[2] ? decodeEntities(m[2]) : '';
    })();

  const isApmRoot = /data-testid=['"]issue-detail-root['"]/i.test(cleanHtml);
  const accountOrTenant =
    matchAttrOrText('data-intra-tenant', 'ctx-tenant') ||
    detectedTenantFromCrumb ||
    tagsMap['tenant'] ||
    (isApmRoot ? 'internal-apm-workspace' : '');
  const project =
    matchAttrOrText('data-intra-project', 'ctx-project') || tagsMap['service'] || '';

  const rawFields: Record<string, string> = {};
  for (const field of profile.fields) {
    if (field.dataFieldAttr) {
      const re = new RegExp(
        `<([a-z0-9]+)\\b[^>]*data-intra-field=['"]${field.dataFieldAttr}['"][^>]*>([\\s\\S]*?)<\\/\\1>`,
        'i',
      );
      const m = cleanHtml.match(re);
      if (m?.[2]) {
        const isPre = m[1]?.toUpperCase() === 'PRE';
        const val = isPre
          ? m[2]
              .replace(/<[^>]+>/g, '')
              .replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .trim()
          : decodeEntities(m[2]);
        rawFields[field.key] = val;
      }
    }
  }

  // Class-based APM exception type & message
  if (!rawFields['errorType']) {
    const m = cleanHtml.match(/<span\s+class=['"]exception-type['"][^>]*>([\s\S]*?)<\/span>/i);
    if (m?.[1]) rawFields['errorType'] = decodeEntities(m[1]);
  }
  if (!rawFields['errorMessage']) {
    const m = cleanHtml.match(/<span\s+class=['"]exception-message['"][^>]*>([\s\S]*?)<\/span>/i);
    if (m?.[1]) rawFields['errorMessage'] = decodeEntities(m[1]);
  }

  if (!rawFields['releaseVersion'] && tagsMap['release']) {
    rawFields['releaseVersion'] = tagsMap['release'];
  }
  if (!rawFields['envMetrics'] && (tagsMap['environment'] || tagsMap['release'])) {
    const eventsCount = matchAttrOrText('data-unused-ev', 'events-count');
    const usersCount = matchAttrOrText('data-unused-usr', 'users-count');
    const parts: string[] = [];
    if (tagsMap['environment']) parts.push(`environment: ${tagsMap['environment']}`);
    if (tagsMap['release']) parts.push(`release: ${tagsMap['release']}`);
    if (eventsCount) parts.push(`events: ${eventsCount}`);
    if (usersCount) parts.push(`users: ${usersCount}`);
    rawFields['envMetrics'] = parts.join(' | ');
  }

  if (!rawFields['endpointStatus'] && (tagsMap['endpoint'] || tagsMap['http.status_code'])) {
    const parts: string[] = [];
    if (tagsMap['endpoint']) parts.push(tagsMap['endpoint']);
    if (tagsMap['http.status_code']) parts.push(`status_code: ${tagsMap['http.status_code']}`);
    rawFields['endpointStatus'] = parts.join(' | ');
  }

  if (!rawFields['stackSummary']) {
    const frameRe =
      /<details\b[^>]*data-in-app=['"]true['"][^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
    const frames: string[] = [];
    let fM: RegExpExecArray | null;
    while ((fM = frameRe.exec(cleanHtml)) !== null) {
      const sum = decodeEntities(fM[1] ?? '');
      const errLineM = (fM[2] ?? '').match(
        /<span\s+class=['"]code-line-err['"][^>]*>([\s\S]*?)<\/span>/i,
      );
      const errLine = errLineM?.[1] ? decodeEntities(errLineM[1]) : '';
      frames.push(errLine ? `${sum}\n  ${errLine}` : sum);
    }
    if (frames.length > 0) {
      rawFields['stackSummary'] = frames.join('\n');
    }
  }

  if (!rawFields['breadcrumbsSummary'] && crumbRows.length > 0) {
    rawFields['breadcrumbsSummary'] = `count: ${crumbRows.length} | latest: ${crumbRows[crumbRows.length - 1]}`;
  }

  if (!rawFields['traceId'] && detectedTraceFromCrumb) {
    rawFields['traceId'] = detectedTraceFromCrumb;
  }

  const hasPasswordInput = /<input\b[^>]*type=['"]?password['"]?[^>]*>/i.test(cleanHtml);
  const isAuthUrl = /\/(sso|login|signin|oauth|auth|2fa|mfa)(\/|\?|$)/i.test(url);
  const plainLen = decodeEntities(cleanHtml).length;
  const authWallDetected = Boolean(isAuthUrl || (hasPasswordInput && !recordId && plainLen < 800));
  const asyncLoadingDetected =
    /\b(?:aria-busy=['"]true['"]|data-loading=['"]true['"]|class=['"][^'"]*skeleton-loading[^'"]*['"])/i.test(
      cleanHtml,
    );

  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleM?.[1] ? decodeEntities(titleM[1]) : '';

  return {
    authWallDetected,
    asyncLoadingDetected,
    accountOrTenant,
    project,
    recordId,
    pageTitle,
    quoteAnchorHint: rawFields['errorMessage'] || recordId,
    rawFields,
  };
}

/**
 * Validates identity anchors (`fail-closed`), applies allowlist filtering, length truncation,
 * and second-pass `PayloadSanitizer` across all extracted values and source metadata.
 */
export function finalizeErrorRecordExtraction(input: {
  raw: RawDomErrorCandidate;
  url: string;
  documentVersion: string;
  profile?: ErrorExtractorProfile;
}): ErrorRecordExtractionResult {
  const profile = input.profile ?? DEFAULT_ERROR_EXTRACTOR_PROFILE;
  const { raw } = input;

  if (raw.authWallDetected) {
    return {
      ok: false,
      errorCode: 'AUTH_WALL_PAUSED',
      authWallDetected: true,
      message: '当前页面处于登录或二次验证界面，已暂停采集，请先在 Intra 窗口完成人工登录。',
    };
  }

  if (raw.asyncLoadingDetected) {
    return {
      ok: false,
      errorCode: 'ASYNC_LOADING_INCOMPLETE',
      message: '目标报错详情或堆栈仍在异步加载中，已暂停提取以避免截断漏字，请待加载完成后刷新预览。',
    };
  }

  const accountOrTenant = sanitizePayloadValue(raw.accountOrTenant);
  const project = sanitizePayloadValue(raw.project);
  const recordId = sanitizePayloadValue(raw.recordId);

  const cleanUrl = sanitizeUrl(input.url);

  // Fallback Mode: User explicitly highlighted a specific snippet with their mouse on an unadapted page
  if ((!accountOrTenant || !project || !recordId) && raw.selectedText && raw.selectedText.trim().length >= 4) {
    let host = 'local-page';
    try {
      host = new URL(cleanUrl).host || 'local-page';
    } catch {
      host = 'local-page';
    }

    let sanitizedExcerpt = sanitizePayloadValue(raw.selectedText);
    let truncated = false;
    const truncatedFields: string[] = [];
    if (sanitizedExcerpt.length > 3200) {
      sanitizedExcerpt = `${sanitizedExcerpt.slice(0, 3200)}\n...[已截断超长内容]`;
      truncated = true;
      truncatedFields.push('划选片段');
    }

    const selHash = createHash('sha256').update(sanitizedExcerpt).digest('hex').slice(0, 8);
    const selRecordId = `SEL-${selHash}`;
    const cleanTitle = sanitizePayloadValue(raw.pageTitle || host) || host;

    const selFields: SanitizedFieldEntry[] = [
      { key: 'pageTitle', label: '页面标题', value: cleanTitle, truncated: false },
      { key: 'selectedExcerpt', label: '划选片段', value: sanitizedExcerpt, truncated },
    ];

    const domHash = createHash('sha256')
      .update(JSON.stringify({ host, cleanTitle, selRecordId, sanitizedExcerpt }))
      .digest('hex')
      .slice(0, 16);

    const firstCleanLine =
      sanitizedExcerpt
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length >= 4 && !l.includes('[REDACTED')) ?? cleanTitle;

    return {
      ok: true,
      profileId: 'manual_selection.v1',
      sourceLabel: `手动划选 / ${cleanTitle} / ${selRecordId}`,
      anchor: {
        accountOrTenant: `origin:${host}`,
        project: cleanTitle,
        recordId: selRecordId,
        sanitizedUrl: cleanUrl,
        documentVersion: input.documentVersion,
        domHash,
      },
      fields: selFields,
      missingFields: [],
      truncatedFields,
      excludedCategories: [...profile.defaultExcludedCategories, '划选区外的整页未授权内容'],
      quoteAnchorText: firstCleanLine.slice(0, 90),
      capturedAt: new Date().toISOString(),
    };
  }

  if (!accountOrTenant || !project || !recordId) {
    return {
      ok: false,
      errorCode: 'MISSING_IDENTITY_ANCHOR',
      message:
        '当前页面未匹配预设报错模板（已阻止整页盲抓）。请在左侧网页中用鼠标划选需要交给 Agent 的报错或日志片段，再点击右侧「提取划选内容预览」。',
    };
  }
  const fields: SanitizedFieldEntry[] = [];
  const missingFields: string[] = [];
  const truncatedFields: string[] = [];

  for (const rule of profile.fields) {
    const rawVal = raw.rawFields[rule.key]?.trim() ?? '';
    if (!rawVal) {
      if (rule.required) {
        missingFields.push(rule.label);
        return {
          ok: false,
          errorCode: 'MISSING_REQUIRED_FIELDS',
          message: `目标报错记录缺少必要白名单字段「${rule.label}」，已阻断不完整交付。`,
        };
      }
      continue;
    }

    let sanitized = sanitizePayloadValue(rawVal);
    const maxLen = rule.maxLength ?? 2000;
    let truncated = false;
    if (sanitized.length > maxLen) {
      sanitized = `${sanitized.slice(0, maxLen)}\n...[已截断超长内容]`;
      truncated = true;
      truncatedFields.push(rule.label);
    }

    fields.push({
      key: rule.key,
      label: rule.label,
      value: sanitized,
      truncated,
    });
  }

  const domHash = createHash('sha256')
    .update(
      JSON.stringify({
        accountOrTenant,
        project,
        recordId,
        fields: fields.map((f) => [f.key, f.value]),
      }),
    )
    .digest('hex')
    .slice(0, 16);

  const sourceLabel = sanitizePayloadValue(`内部监控 / ${project} / 记录 ${recordId}`);
  const quoteAnchorText = raw.quoteAnchorHint || recordId;

  return {
    ok: true,
    profileId: profile.profileId,
    sourceLabel,
    anchor: {
      accountOrTenant,
      project,
      recordId,
      sanitizedUrl: cleanUrl,
      documentVersion: input.documentVersion,
      domHash,
    },
    fields,
    missingFields,
    truncatedFields,
    excludedCategories: [...profile.defaultExcludedCategories],
    quoteAnchorText,
    capturedAt: new Date().toISOString(),
  };
}
