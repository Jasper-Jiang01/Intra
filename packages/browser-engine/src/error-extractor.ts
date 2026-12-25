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
  allowedQueryKeys?: string[];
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

export interface SuspiciousSpan {
  fieldKey: string;
  fieldLabel: string;
  maskedPreview: string;
  reason: 'high_entropy_token' | 'sensitive_keyword_context';
  entropy?: number;
}

export type RedactionDiffCategory =
  | 'authorization'
  | 'cookie'
  | 'api_key'
  | 'email'
  | 'phone'
  | 'jwt'
  | 'card'
  | 'private_key'
  | 'url_credential'
  | 'sensitive_json'
  | 'session_taint'
  | 'excluded_zone';

export interface RedactionDiffEntry {
  id: string;
  category: RedactionDiffCategory;
  label: string;
  fieldKey?: string;
  fieldLabel?: string;
  maskedBefore: string;
  after: string;
  source: 'inline_value' | 'excluded_zone';
}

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
  suspiciousSpans?: SuspiciousSpan[];
  redactionDiffs?: RedactionDiffEntry[];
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

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

const RAW_BODY_SECRET_KEY_RE =
  /(?:\\"|")(?:\s*)(?:cvv|cardPan|pan|card_number|cardNumber|password|passwd|client_secret|clientSecret)(?:\s*)(?:\\"|")\s*:/i;

const JSON_KV_SECRET_RE =
  /((?:\\"|")(?:password|passwd|client_secret|clientSecret|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|api_key|apiKey|secret_key|secretKey|private_key|privateKey|authorization|cookie|cardPan|card_number|cardNumber|cvv)(?:\\"|")\s*:\s*)(?:\\"(?!\[REDACTED)[^\\"]+\\"|"(?!\[REDACTED)[^"]+")/gi;

export function stripZeroWidthChars(raw: string): string {
  return raw.replace(ZERO_WIDTH_RE, '');
}

/**
 * Redacts balanced single-line and multi-line `{ ... }` JSON-like blocks that contain
 * sensitive raw-body keys (e.g. `cardPan`, `cvv`, `password`, `client_secret`), as well as
 * standalone sensitive JSON key-value pairs (both normal and `\"`-escaped).
 */
function redactMultiLineSensitiveJson(text: string): string {
  if (!text.includes('{') && !text.includes(':')) return text;

  let result = text;

  // Innermost-first balanced brace scan so outer log envelopes are preserved while raw sensitive bodies vanish.
  if (result.includes('{') && result.includes('}')) {
    const stack: number[] = [];
    const replacements: Array<{ start: number; end: number }> = [];

    for (let i = 0; i < result.length; i += 1) {
      const ch = result[i];
      if (ch === '{') {
        stack.push(i);
      } else if (ch === '}' && stack.length > 0) {
        const start = stack.pop()!;
        const end = i + 1;
        // Skip if already fully inside a queued replacement
        if (replacements.some((r) => start >= r.start && end <= r.end)) {
          continue;
        }
        const snippet = result.slice(start, end);
        // Ignore outer objects whose only sensitive match is inside a nested block we already replaced
        let residual = snippet;
        const innerMatches = replacements.filter((r) => r.start >= start && r.end <= end);
        for (let k = innerMatches.length - 1; k >= 0; k -= 1) {
          const m = innerMatches[k]!;
          residual =
            residual.slice(0, m.start - start) +
            '[REDACTED_RAW_BODY]' +
            residual.slice(m.end - start);
        }
        if (RAW_BODY_SECRET_KEY_RE.test(residual)) {
          // Drop any inner replacements superseded by this enclosing object
          for (let k = replacements.length - 1; k >= 0; k -= 1) {
            const m = replacements[k]!;
            if (m.start >= start && m.end <= end) {
              replacements.splice(k, 1);
            }
          }
          replacements.push({ start, end });
        }
      }
    }

    if (replacements.length > 0) {
      replacements.sort((a, b) => b.start - a.start);
      for (const r of replacements) {
        result = result.slice(0, r.start) + '[REDACTED_RAW_BODY]' + result.slice(r.end);
      }
    }
  }

  result = result.replace(JSON_KV_SECRET_RE, (_m, prefix: string) => {
    const isEscaped = prefix.trimStart().startsWith('\\"');
    return isEscaped ? `${prefix}\\"[REDACTED]\\"` : `${prefix}"[REDACTED]"`;
  });

  return result;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function redactPaymentCardNumbers(text: string): string {
  return text.replace(/(?<![A-Za-z0-9_])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9_])/g, (match) => {
    const digits = match.replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) return match;
    if (digits.length >= 16) {
      if (passesLuhn(digits) || digits.startsWith('62')) {
        return '[REDACTED_CARD]';
      }
      return match;
    }
    // For 13-15 digits, avoid redacting bare Unix millisecond timestamps
    const hasSeparator = /[ -]/.test(match);
    const isLikelyCardPrefix = /^(?:4|3[47]|5[1-5])/.test(digits);
    if (passesLuhn(digits) && (hasSeparator || isLikelyCardPrefix)) {
      return '[REDACTED_CARD]';
    }
    return match;
  });
}

function expandTaintVariants(sessionTaints?: readonly string[]): string[] {
  if (!sessionTaints || sessionTaints.length === 0) return [];
  const variants = new Set<string>();
  for (const raw of sessionTaints) {
    const clean = raw.trim();
    if (clean.length < 8) continue;
    variants.add(clean);
    const urlEnc = encodeURIComponent(clean);
    if (urlEnc.length >= 8 && urlEnc !== clean) {
      variants.add(urlEnc);
    }
    if (clean.length >= 10) {
      const b64 = Buffer.from(clean, 'utf8').toString('base64');
      variants.add(b64);
      const b64NoPad = b64.replace(/=+$/, '');
      if (b64NoPad.length >= 10 && b64NoPad !== b64) {
        variants.add(b64NoPad);
      }
    }
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

function redactSessionTaints(text: string, sessionTaints?: readonly string[]): string {
  const variants = expandTaintVariants(sessionTaints);
  if (variants.length === 0 || !text) return text;
  let result = text;
  for (const v of variants) {
    if (result.includes(v)) {
      result = result.split(v).join('[REDACTED_SESSION_SECRET]');
    }
  }
  return result;
}

function redactPercentEncodedSecrets(text: string, sessionTaints?: readonly string[]): string {
  if (!text.includes('%')) return text;
  return text.replace(/[^\s"'<>|]+/g, (chunk) => {
    if (!/%[0-9A-Fa-f]{2}/.test(chunk)) return chunk;
    let decoded: string;
    try {
      decoded = decodeURIComponent(chunk);
    } catch {
      return chunk;
    }
    if (decoded === chunk) return chunk;
    if (
      redactSessionTaints(decoded, sessionTaints) !== decoded ||
      redactSensitiveText(decoded) !== decoded ||
      redactMultiLineSensitiveJson(decoded) !== decoded
    ) {
      return '[REDACTED_ENCODED_SECRET]';
    }
    return chunk;
  });
}

function shannonEntropy(str: string): number {
  const freq = new Map<string, number>();
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i]!;
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Flags high-entropy unknown tokens in sanitized output so human reviewers can inspect them
 * in the approval preview. Stores ONLY a masked preview — never the full secret value.
 */
export function detectSuspiciousSpans(fields: readonly SanitizedFieldEntry[]): SuspiciousSpan[] {
  const spans: SuspiciousSpan[] = [];
  const seen = new Set<string>();
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const fileExtRe = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|java|rs|json|html|css|yml|yaml|sql|log)$/i;
  const pureIdentRe = /^[A-Za-z._]+$/;

  for (const field of fields) {
    const parts = field.value.split(/[\s,;:'"()\[\]{}=|<>]+/);
    for (const rawTok of parts) {
      const tok = rawTok.replace(/^[.`]+|[.`]+$/g, '');
      if (tok.length < 20) continue;
      if (tok.startsWith('[REDACTED') || tok.includes('[REDACTED')) continue;
      if (tok.includes('/') || tok.includes('\\')) continue;
      if (/^https?:\/\//i.test(tok)) continue;
      if (uuidRe.test(tok)) continue;
      if (fileExtRe.test(tok)) continue;
      if (pureIdentRe.test(tok)) continue;

      const hasDigit = /\d/.test(tok);
      const hasUpper = /[A-Z]/.test(tok);
      const hasLower = /[a-z]/.test(tok);
      const hasSymbol = /[^A-Za-z0-9]/.test(tok);
      if (!hasDigit || !((hasUpper && hasLower) || hasSymbol)) continue;

      const entropy = Number(shannonEntropy(tok).toFixed(2));
      if (entropy < 4.0) continue;

      const maskedPreview = `${tok.slice(0, 4)}…${tok.slice(-3)}`;
      const dedupeKey = `${field.key}:${maskedPreview}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      spans.push({
        fieldKey: field.key,
        fieldLabel: field.label,
        maskedPreview,
        reason: 'high_entropy_token',
        entropy,
      });
    }
  }
  return spans;
}

const MAX_REDACTION_DIFFS = 12;

function maskTokenPrefix(token: string): string {
  if (/^github_pat_/i.test(token)) return 'github_pat_••••••';
  if (/^(ghp|gho|ghu|ghs|ghr)_/i.test(token)) return `${token.slice(0, 4)}••••••`;
  if (/^sk[-_]/i.test(token)) return 'sk-••••••';
  if (/^AKIA/i.test(token)) return 'AKIA••••••';
  if (/^xox[baprs]-/i.test(token)) return `${token.slice(0, 5)}••••••`;
  return '••••••';
}

function maskEmailPreview(rawEmail: string): string {
  const atIdx = rawEmail.indexOf('@');
  if (atIdx <= 0) return '•••@••••••';
  const local = rawEmail.slice(0, atIdx);
  const domain = rawEmail.slice(atIdx + 1);
  if (local.length <= 1) return `•@${domain}`;
  return `${local[0]}•••@${domain}`;
}

function maskPhonePreview(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 11) return '••• •••• ••••';
  const core = digits.slice(-11);
  return `${core.slice(0, 3)}••••${core.slice(-2)}`;
}

/**
 * Extracts strictly masked before/after redaction diffs from raw text for local preview UI.
 * Never returns or persists unmasked raw secret values.
 */
export function extractMaskedRedactionDiffs(
  rawValue: string,
  options?: {
    fieldKey?: string;
    fieldLabel?: string;
    sessionTaints?: readonly string[];
  },
): RedactionDiffEntry[] {
  if (!rawValue) return [];
  const text = stripZeroWidthChars(rawValue);
  const entries: RedactionDiffEntry[] = [];
  const seen = new Set<string>();
  const rawSecrets: string[] = [];

  const pushDiff = (
    category: RedactionDiffCategory,
    label: string,
    maskedBeforeRaw: string,
    after: string,
    rawSecret?: string,
  ) => {
    if (entries.length >= MAX_REDACTION_DIFFS) return;
    if (rawSecret && rawSecret.trim().length >= 6) {
      rawSecrets.push(rawSecret.trim());
    }
    let maskedBefore = maskedBeforeRaw;
    if (rawSecret && rawSecret.trim().length >= 6 && maskedBefore.includes(rawSecret.trim())) {
      maskedBefore = `${label}: ••••••••••`;
    }
    const dedupeKey = `${category}:${label}:${maskedBefore}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    entries.push({
      id: `diff_${entries.length + 1}_${category}`,
      category,
      label,
      ...(options?.fieldKey ? { fieldKey: options.fieldKey } : {}),
      ...(options?.fieldLabel ? { fieldLabel: options.fieldLabel } : {}),
      maskedBefore,
      after,
      source: 'inline_value',
    });
  };

  // 1. Authorization / Proxy-Authorization headers (track ranges so standalone Bearer does not duplicate)
  const authRanges: Array<[number, number]> = [];
  const authHeaderRe =
    /\b(Authorization|Proxy-Authorization)\s*(?:[:=]|\|)\s*(Bearer|Basic|Token|Digest)?\s*([^\s,;'"|\n]+)/gi;
  for (const m of text.matchAll(authHeaderRe)) {
    const header = m[1] ?? 'Authorization';
    const scheme = m[2] ? `${m[2]} ` : '';
    const secretVal = m[3] ?? '';
    if (!secretVal || secretVal.includes('[REDACTED')) continue;
    const start = m.index ?? 0;
    authRanges.push([start, start + m[0].length]);
    pushDiff(
      'authorization',
      header,
      `${header}: ${scheme}••••••••••`,
      `${header}: [REDACTED]`,
      secretVal,
    );
  }

  // 2. Standalone Bearer tokens outside Authorization header matches
  const bearerRe = /\bBearer\s+([A-Za-z0-9._\-~+/=]{8,})\b/g;
  for (const m of text.matchAll(bearerRe)) {
    const start = m.index ?? 0;
    if (authRanges.some(([s, e]) => start >= s && start < e)) continue;
    const secretVal = m[1] ?? '';
    if (!secretVal || secretVal.includes('[REDACTED')) continue;
    pushDiff('authorization', 'Bearer', 'Bearer ••••••••••', 'Bearer [REDACTED]', secretVal);
  }

  // 3. Cookie / Set-Cookie headers
  const cookieRe = /\b(Cookie|Set-Cookie)\s*(?:[:=]|\|)\s*([^\n]+)/gi;
  for (const m of text.matchAll(cookieRe)) {
    const header = m[1] ?? 'Cookie';
    const secretVal = (m[2] ?? '').trim();
    if (!secretVal || secretVal.includes('[REDACTED')) continue;
    pushDiff('cookie', header, `${header}: ••••••••••`, `${header}: [REDACTED]`, secretVal);
  }

  // 4. PEM private key blocks
  const pemRe = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
  for (const m of text.matchAll(pemRe)) {
    const keyHeader = m[1] ?? 'PRIVATE KEY';
    pushDiff(
      'private_key',
      'Private Key',
      `-----BEGIN ${keyHeader}----- ••••••`,
      '[REDACTED_PRIVATE_KEY]',
      m[0],
    );
  }

  // 5. Embedded URL / DSN credentials
  const urlCredRe =
    /\b((?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|ftp):\/\/)([^\/\s:@'"]+):([^\/\s@'"]+)@/gi;
  for (const m of text.matchAll(urlCredRe)) {
    const scheme = m[1] ?? 'https://';
    const user = m[2] ?? 'user';
    const pass = m[3] ?? '';
    if (!pass || pass.includes('[REDACTED')) continue;
    const safeUser = user.length > 16 ? `${user.slice(0, 4)}•••` : user;
    pushDiff(
      'url_credential',
      'URL Credential',
      `${scheme}${safeUser}:••••••@`,
      `${scheme}${safeUser}:[REDACTED]@`,
      pass,
    );
  }

  // 6. Explicit API key / token / secret / password assignments
  const kvSecretRe =
    /\b(X-API-Key|X-Auth-Token|X-Access-Token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|secret[-_]?key|private[-_]?key|session[-_]?id|csrf(?:[-_]?token)?|password|passwd)\s*(?:[:=]|\|)\s*['"]?([A-Za-z0-9_\-./+=]{6,})['"]?/gi;
  for (const m of text.matchAll(kvSecretRe)) {
    const key = m[1] ?? 'API Key';
    const secretVal = m[2] ?? '';
    if (!secretVal || secretVal.includes('[REDACTED')) continue;
    pushDiff('api_key', key, `${key}: ••••••••••`, `${key}: [REDACTED]`, secretVal);
  }

  // 7. Sensitive JSON raw-body keys
  const jsonKeyRe =
    /(?:\\"|")(password|passwd|client_secret|clientSecret|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|api_key|apiKey|secret_key|secretKey|private_key|privateKey|authorization|cookie|cardPan|card_number|cardNumber|cvv)(?:\\"|")\s*:\s*(?:\\"([^\\"]+)\\"|"([^"]+)")/gi;
  for (const m of text.matchAll(jsonKeyRe)) {
    const key = m[1] ?? 'secret';
    const secretVal = m[2] ?? m[3] ?? '';
    if (!secretVal || secretVal.includes('[REDACTED')) continue;
    pushDiff(
      'sensitive_json',
      key,
      `"${key}": "••••••••"`,
      `"${key}": "[REDACTED]"`,
      secretVal,
    );
  }

  // 8. JWT tokens
  const jwtRe = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
  for (const m of text.matchAll(jwtRe)) {
    pushDiff('jwt', 'JWT', 'eyJ••••••.••••••.••••••', '[REDACTED_JWT]', m[0]);
  }

  // 9. High-entropy known token prefixes (GitHub PAT, OpenAI/Anthropic/Stripe/AWS/Slack)
  const knownTokenRe =
    /\b(?:github_pat_[A-Za-z0-9_]{20,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|sk[-_](?:proj[-_]|ant[-_]|live[-_]|test[-_])?[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g;
  for (const m of text.matchAll(knownTokenRe)) {
    const tok = m[0];
    const isGh = /^gh|^github_pat_/i.test(tok);
    pushDiff(
      'api_key',
      isGh ? 'Token' : 'API Key',
      maskTokenPrefix(tok),
      isGh ? '[REDACTED_TOKEN]' : '[REDACTED_KEY]',
      tok,
    );
  }

  // 10. Luhn payment card numbers
  const cardRe = /(?<![A-Za-z0-9_])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9_])/g;
  for (const m of text.matchAll(cardRe)) {
    const match = m[0];
    const digits = match.replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    const isCard =
      digits.length >= 16
        ? passesLuhn(digits) || digits.startsWith('62')
        : passesLuhn(digits) &&
          (/[ -]/.test(match) || /^(?:4|3[47]|5[1-5])/.test(digits));
    if (!isCard) continue;
    pushDiff('card', 'Card', `•••• •••• •••• ${digits.slice(-4)}`, '[REDACTED_CARD]', match);
  }

  // 11. Emails
  const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  for (const m of text.matchAll(emailRe)) {
    const rawEmail = m[0];
    pushDiff('email', 'Email', `Email: ${maskEmailPreview(rawEmail)}`, 'Email: [REDACTED_EMAIL]', rawEmail);
  }

  // 12. Phone numbers
  const phoneRe = /(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}\b/g;
  for (const m of text.matchAll(phoneRe)) {
    const rawPhone = m[0];
    pushDiff('phone', 'Phone', `Phone: ${maskPhonePreview(rawPhone)}`, 'Phone: [REDACTED_PHONE]', rawPhone);
  }

  // 13. Active session taint hits
  const taintVariants = expandTaintVariants(options?.sessionTaints);
  for (const variant of taintVariants) {
    if (text.includes(variant)) {
      pushDiff(
        'session_taint',
        'Session Secret',
        'Session Secret: ••••••••••',
        '[REDACTED_SESSION_TAINT]',
        variant,
      );
      break;
    }
  }

  // Final defense-in-depth scrub: ensure no raw secret substring ever leaks into maskedBefore
  return entries.map((entry) => {
    for (const secret of rawSecrets) {
      if (secret.length >= 6 && entry.maskedBefore.includes(secret)) {
        return {
          ...entry,
          maskedBefore: `${entry.label}: ••••••••••`,
        };
      }
    }
    return entry;
  });
}

/**
 * Synthesizes masked excluded-zone diff items for default high-risk categories blocked
 * before field extraction (so reviewers can see what Intra protected at the DOM boundary).
 */
export function buildExcludedZoneRedactionDiffs(
  excludedCategories: readonly string[],
  existingDiffs: readonly RedactionDiffEntry[],
): RedactionDiffEntry[] {
  const existingCats = new Set(existingDiffs.map((d) => d.category));
  const out: RedactionDiffEntry[] = [];
  const added = new Set<string>();

  const pushZone = (
    key: string,
    category: RedactionDiffCategory,
    label: string,
    maskedBefore: string,
    after: string,
  ) => {
    if (added.has(key)) return;
    added.add(key);
    out.push({
      id: `zone_${out.length + 1}_${key}`,
      category,
      label,
      maskedBefore,
      after,
      source: 'excluded_zone',
    });
  };

  for (const rawCat of excludedCategories) {
    const cat = rawCat.toLowerCase();
    if (
      (cat.includes('authorization') || cat.includes('x-api-key') || rawCat.includes('请求头')) &&
      !existingCats.has('authorization') &&
      !existingCats.has('api_key')
    ) {
      pushZone(
        'authorization',
        'authorization',
        'Authorization',
        'Authorization: Bearer ••••••••••',
        'Authorization: [REDACTED]',
      );
    } else if (cat.includes('cookie') && !existingCats.has('cookie')) {
      pushZone('cookie', 'cookie', 'Cookie', 'Cookie: ••••••••••', 'Cookie: [REDACTED]');
    } else if ((rawCat.includes('邮箱') || cat.includes('email')) && !existingCats.has('email')) {
      pushZone('email', 'email', 'Email', 'Email: •••@••••••', 'Email: [REDACTED_EMAIL]');
    } else if ((rawCat.includes('手机') || cat.includes('phone')) && !existingCats.has('phone')) {
      pushZone('phone', 'phone', 'Phone', 'Phone: ••• •••• ••••', 'Phone: [REDACTED_PHONE]');
    } else if (
      (rawCat.includes('原始请求体') || rawCat.includes('草稿') || cat.includes('raw body')) &&
      !existingCats.has('sensitive_json')
    ) {
      pushZone(
        'raw_body',
        'excluded_zone',
        'Raw Body / Draft',
        'Request Body / Draft: ••••••••',
        'Request Body / Draft: [REDACTED]',
      );
    }
  }

  return out;
}

/**
 * Second-pass value-level sensitive data scrubber (`PayloadSanitizer`).
 * Strips zero-width obfuscation characters, runs up to 2 fixpoint iterations of:
 * active session taint matching, credential/PEM/DSN/URL-encoded regex scrubbing,
 * balanced multi-line JSON body redaction, Luhn payment card scrubbing, emails, phones,
 * and percent-encoded secret checks.
 */
export function sanitizePayloadValue(
  rawValue: string,
  options?: { sessionTaints?: readonly string[] },
): string {
  if (!rawValue) return '';
  let text = stripZeroWidthChars(rawValue);
  const taints = options?.sessionTaints;

  for (let i = 0; i < 2; i += 1) {
    const prev = text;
    text = redactSessionTaints(text, taints);
    text = redactSensitiveText(text);
    text = redactMultiLineSensitiveJson(text);
    text = redactPaymentCardNumbers(text);
    text = text.replace(
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      '[REDACTED_EMAIL]',
    );
    text = text.replace(
      /(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}\b/g,
      '[REDACTED_PHONE]',
    );
    text = redactPercentEncodedSecrets(text, taints);
    if (text === prev) break;
  }

  return text.trim();
}

/**
 * Fail-closed Egress Invariant Gate executed immediately before returning a frozen
 * single-use snapshot to an external MCP client.
 */
export function scanForSecretLeak(input: {
  serializedJson: string;
  leafStrings: readonly string[];
  sessionTaints?: readonly string[];
  pairedTokens?: readonly string[];
}): { leaked: boolean; reason?: string } {
  if (/\bintra_pair_[0-9a-f]{16,}\b/i.test(input.serializedJson)) {
    return { leaked: true, reason: 'paired_token_leak' };
  }
  if (input.pairedTokens) {
    for (const tok of input.pairedTokens) {
      if (tok && tok.length >= 8 && input.serializedJson.includes(tok)) {
        return { leaked: true, reason: 'paired_token_leak' };
      }
    }
  }

  const taintVariants = expandTaintVariants(input.sessionTaints);
  for (const variant of taintVariants) {
    if (input.serializedJson.includes(variant)) {
      return { leaked: true, reason: 'session_taint_leak' };
    }
  }

  for (const val of input.leafStrings) {
    if (!val) continue;
    const trimmed = val.trim();
    if (sanitizePayloadValue(trimmed, { sessionTaints: input.sessionTaints }) !== trimmed) {
      return { leaked: true, reason: 'egress_sanitizer_invariant_failed' };
    }
  }

  return { leaked: false };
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

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'INPUT', 'TEXTAREA', 'SELECT']);

    function isHidden(el) {
      if (!el || el.nodeType !== 1) return true;
      if (SKIP_TAGS.has(el.tagName)) return true;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      if (
        el.hasAttribute('data-secret') ||
        el.hasAttribute('data-sensitive') ||
        el.hasAttribute('data-masked')
      ) {
        return true;
      }
      const st = window.getComputedStyle(el);
      if (
        st.display === 'none' ||
        st.visibility === 'hidden' ||
        st.opacity === '0' ||
        st.fontSize === '0px' ||
        st.clip === 'rect(0px, 0px, 0px, 0px)' ||
        st.clipPath === 'inset(50%)'
      ) {
        return true;
      }
      if (
        st.color &&
        st.backgroundColor &&
        st.color === st.backgroundColor &&
        st.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        st.backgroundColor !== 'transparent'
      ) {
        return true;
      }
      return false;
    }

    function readVisibleText(node, preserveNewlines) {
      if (!node) return '';
      if (node.nodeType === 3) {
        return node.nodeValue || '';
      }
      if (node.nodeType !== 1) return '';
      if (isHidden(node)) return '';
      if (node.tagName === 'BR') return preserveNewlines ? '\\n' : ' ';
      let out = '';
      for (const child of node.childNodes) {
        out += readVisibleText(child, preserveNewlines);
      }
      return out;
    }

    function readFirst(selectors, attrPreference) {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && !isHidden(el)) {
          if (attrPreference && el.getAttribute(attrPreference)) {
            return (el.getAttribute(attrPreference) || '').trim();
          }
          return readVisibleText(el, false).replace(/[ \\t]+/g, ' ').trim();
        }
      }
      return '';
    }

    // Extract Tags map from .tags-grid .tag if present (APM dashboard pattern)
    const tagsMap = {};
    document.querySelectorAll('[data-testid="tags-section"] .tag, .tags-grid .tag').forEach((tagEl) => {
      if (isHidden(tagEl)) return;
      const kEl = tagEl.querySelector('.k');
      const vEl = tagEl.querySelector('.v');
      const k = kEl ? readVisibleText(kEl, false).trim() : '';
      const v = vEl ? readVisibleText(vEl, false).trim() : '';
      if (k && v) tagsMap[k] = v;
    });

    // Extract Breadcrumbs summary & tenant/trace identifiers if present
    const crumbRows = [];
    let detectedTenantFromCrumb = '';
    let detectedTraceFromCrumb = '';
    document.querySelectorAll('[data-testid="breadcrumbs-section"] tbody tr').forEach((tr) => {
      if (isHidden(tr)) return;
      const cells = Array.from(tr.querySelectorAll('td')).map((td) => readVisibleText(td, false).replace(/\\s+/g, ' ').trim());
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
            ? readVisibleText(el, true).replace(/\\r\\n/g, '\\n').trim()
            : readVisibleText(el, false).replace(/\\s+/g, ' ').trim();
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
          const sumEl = frame.querySelector('summary');
          const errEl = frame.querySelector('.code-line-err');
          const sum = sumEl ? readVisibleText(sumEl, false).replace(/\\s+/g, ' ').trim() : '';
          const errLine = errEl ? readVisibleText(errEl, false).replace(/\\s+/g, ' ').trim() : '';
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
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<textarea[\s\S]*?<\/textarea>/gi, '')
    .replace(/<input\b[^>]*>/gi, '')
    .replace(
      /<([a-z0-9]+)\b[^>]*(?:hidden\b|aria-hidden=['"]true['"]|data-secret\b|data-sensitive\b|data-masked\b|display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0\b|font-size\s*:\s*0(?:px|em|rem|%)?|clip\s*:\s*rect\(\s*0(?:px)?\s*,\s*0(?:px)?\s*,\s*0(?:px)?\s*,\s*0(?:px)?\s*\)|clip-path\s*:\s*inset\(\s*50%\s*\)|color\s*:\s*([^;"']+)\s*;[^"']*background(?:-color)?\s*:\s*\2)[^>]*>[\s\S]*?<\/\1>/gi,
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
  sessionTaints?: readonly string[];
}): ErrorRecordExtractionResult {
  const profile = input.profile ?? DEFAULT_ERROR_EXTRACTOR_PROFILE;
  const { raw } = input;
  const sanitizeOpts = input.sessionTaints ? { sessionTaints: input.sessionTaints } : undefined;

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

  const accountOrTenant = sanitizePayloadValue(raw.accountOrTenant, sanitizeOpts);
  const project = sanitizePayloadValue(raw.project, sanitizeOpts);
  const recordId = sanitizePayloadValue(raw.recordId, sanitizeOpts);

  const cleanUrl = sanitizeUrl(input.url, { allowedQueryKeys: profile.allowedQueryKeys });

  // Fallback Mode: User explicitly highlighted a specific snippet with their mouse on an unadapted page
  if ((!accountOrTenant || !project || !recordId) && raw.selectedText && raw.selectedText.trim().length >= 4) {
    let host = 'local-page';
    try {
      host = new URL(cleanUrl).host || 'local-page';
    } catch {
      host = 'local-page';
    }

    let sanitizedExcerpt = sanitizePayloadValue(raw.selectedText, sanitizeOpts);
    let truncated = false;
    const truncatedFields: string[] = [];
    if (sanitizedExcerpt.length > 3200) {
      sanitizedExcerpt = `${sanitizedExcerpt.slice(0, 3200)}\n...[已截断超长内容]`;
      truncated = true;
      truncatedFields.push('划选片段');
    }

    const selHash = createHash('sha256').update(sanitizedExcerpt).digest('hex').slice(0, 8);
    const selRecordId = `SEL-${selHash}`;
    const cleanTitle = sanitizePayloadValue(raw.pageTitle || host, sanitizeOpts) || host;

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

    const excludedCategories = [...profile.defaultExcludedCategories, '划选区外的整页未授权内容'];
    const inlineDiffs = extractMaskedRedactionDiffs(raw.selectedText, {
      fieldKey: 'selectedExcerpt',
      fieldLabel: '划选片段',
      sessionTaints: input.sessionTaints,
    });
    const redactionDiffs = [
      ...inlineDiffs,
      ...buildExcludedZoneRedactionDiffs(excludedCategories, inlineDiffs),
    ];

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
      excludedCategories,
      quoteAnchorText: sanitizePayloadValue(firstCleanLine.slice(0, 90), sanitizeOpts),
      capturedAt: new Date().toISOString(),
      suspiciousSpans: detectSuspiciousSpans(selFields),
      redactionDiffs,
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
  const inlineDiffs: RedactionDiffEntry[] = [];
  const seenDiffKeys = new Set<string>();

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

    for (const d of extractMaskedRedactionDiffs(rawVal, {
      fieldKey: rule.key,
      fieldLabel: rule.label,
      sessionTaints: input.sessionTaints,
    })) {
      const dedupeKey = `${d.category}:${d.label}:${d.maskedBefore}`;
      if (seenDiffKeys.has(dedupeKey) || inlineDiffs.length >= MAX_REDACTION_DIFFS) continue;
      seenDiffKeys.add(dedupeKey);
      inlineDiffs.push({ ...d, id: `diff_${inlineDiffs.length + 1}_${d.category}` });
    }

    let sanitized = sanitizePayloadValue(rawVal, sanitizeOpts);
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

  const sourceLabel = sanitizePayloadValue(`内部监控 / ${project} / 记录 ${recordId}`, sanitizeOpts);
  const quoteAnchorText = sanitizePayloadValue(raw.quoteAnchorHint || recordId, sanitizeOpts);
  const redactionDiffs = [
    ...inlineDiffs,
    ...buildExcludedZoneRedactionDiffs(profile.defaultExcludedCategories, inlineDiffs),
  ];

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
    suspiciousSpans: detectSuspiciousSpans(fields),
    redactionDiffs,
  };
}
