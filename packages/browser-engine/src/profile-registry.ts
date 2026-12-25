import { createHash } from 'node:crypto';
import {
  DEFAULT_ERROR_EXTRACTOR_PROFILE,
  detectSuspiciousSpans,
  sanitizePayloadValue,
  type ErrorExtractorProfile,
  type ErrorRecordExtractionResult,
  type SanitizedFieldEntry,
} from './error-extractor.ts';
import { extractVisibleTextFromHtml, sanitizeUrl } from './index.ts';

export interface SiteExtractorProfile extends ErrorExtractorProfile {
  description?: string;
  urlPatterns?: RegExp[];
}

export const GITHUB_PR_PROFILE: SiteExtractorProfile = {
  profileId: 'github_pr.v1',
  name: 'GitHub Private PR / Issue Template',
  description: 'Extracts PR title, description, failing checks, and diff context while excluding drafts and sidebars.',
  urlPatterns: [/github\.com\/[^/]+\/[^/]+\/(pull|issues)\//i],
  tenantSelectors: ['[data-intra-tenant]', '.author', 'a[rel="author"]'],
  projectSelectors: ['[data-intra-project]', 'strong[itemprop="name"]', '.repo-name'],
  recordIdSelectors: ['[data-intra-record-id]', '.gh-header-number', '[data-testid="issue-id"]'],
  fields: [
    {
      key: 'title',
      label: '标题',
      selectors: ['.js-issue-title', 'h1'],
      required: true,
      maxLength: 300,
    },
    {
      key: 'description',
      label: '描述摘要',
      selectors: ['.comment-body', '.markdown-body'],
      required: false,
      maxLength: 2000,
    },
    {
      key: 'ciSummary',
      label: '检查结果',
      selectors: ['.merge-status-list', '[data-testid="ci-checks"]'],
      required: false,
      maxLength: 1200,
    },
  ],
  defaultExcludedCategories: [
    '用户邮箱',
    '手机号',
    '请求头(Authorization/X-API-Key)',
    'Cookie',
    '未提交评论草稿与侧栏目录',
  ],
};

export const FEISHU_NOTION_DOC_PROFILE: SiteExtractorProfile = {
  profileId: 'feishu_notion_doc.v1',
  name: 'Feishu / Notion Private Document Template',
  description: 'Extracts the active document body and ARIA tables while hard-isolating cross-document sidebar trees.',
  urlPatterns: [/(feishu\.cn|larksuite\.com|notion\.so)/i],
  tenantSelectors: ['[data-intra-tenant]', '[data-workspace-id]'],
  projectSelectors: ['[data-intra-project]', '[data-space-name]', 'header h1'],
  recordIdSelectors: ['[data-intra-record-id]', '[data-doc-id]', '[data-page-id]'],
  fields: [
    {
      key: 'docTitle',
      label: '文档标题',
      selectors: ['h1', '[data-testid="doc-title"]'],
      required: true,
      maxLength: 300,
    },
    {
      key: 'docContent',
      label: '正文内容',
      selectors: ['main', 'article', '[role="main"]'],
      required: true,
      maxLength: 3200,
    },
  ],
  defaultExcludedCategories: [
    '用户邮箱',
    '手机号',
    '请求头(Authorization/X-API-Key)',
    'Cookie',
    '左侧跨文档目录树与未保存批注',
  ],
};

export const CLOUD_DEPLOY_LOGS_PROFILE: SiteExtractorProfile = {
  profileId: 'cloud_deploy_logs.v1',
  name: 'Cloud Console Deployment Logs Template',
  description: 'Extracts deployment status and terminal build logs while stripping masked env secrets and action buttons.',
  urlPatterns: [/deployments?\//i],
  tenantSelectors: ['[data-intra-tenant]', '[data-account-id]'],
  projectSelectors: ['[data-intra-project]', '[data-project-name]'],
  recordIdSelectors: ['[data-intra-record-id]', '[data-deployment-id]'],
  fields: [
    {
      key: 'status',
      label: '部署状态',
      selectors: ['[data-testid="deploy-status"]', 'h1'],
      required: true,
      maxLength: 300,
    },
    {
      key: 'buildLogs',
      label: '构建日志',
      selectors: ['pre', '[data-testid="build-logs"]', '.log-output'],
      required: true,
      maxLength: 3200,
    },
  ],
  defaultExcludedCategories: [
    '用户邮箱',
    '手机号',
    '请求头(Authorization/X-API-Key)',
    'Cookie',
    '环境变量密钥与危险写操作按钮',
  ],
};

export const B2B_ADMIN_PORTAL_PROFILE: SiteExtractorProfile = {
  profileId: 'b2b_admin_portal.v1',
  name: 'Enterprise B2B Admin Portal Template',
  description: 'Extracts work-order table rows and active detail drawers while scrubbing credentials and PII.',
  urlPatterns: [/(work-orders|ops-admin|\/admin(\/|$))/i],
  tenantSelectors: ['[data-intra-tenant]', '#ctx-tenant'],
  projectSelectors: ['[data-intra-project]', '#ctx-project'],
  recordIdSelectors: ['[data-intra-record-id]', '[data-order-id]', '[data-testid="record-id"]'],
  fields: [
    {
      key: 'summary',
      label: '工单摘要',
      selectors: ['[role="dialog"]', 'main', 'article'],
      required: true,
      maxLength: 2400,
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

export const BUILTIN_SITE_PROFILES: readonly SiteExtractorProfile[] = [
  DEFAULT_ERROR_EXTRACTOR_PROFILE,
  GITHUB_PR_PROFILE,
  FEISHU_NOTION_DOC_PROFILE,
  CLOUD_DEPLOY_LOGS_PROFILE,
  B2B_ADMIN_PORTAL_PROFILE,
];

/**
 * Declarative Site Profile Registry for Tier 1 structured extraction.
 * Enterprise teams can register custom internal profiles without changing runtime code.
 */
export class SiteProfileRegistry {
  private readonly profiles = new Map<string, SiteExtractorProfile>();

  constructor(initialProfiles: readonly SiteExtractorProfile[] = BUILTIN_SITE_PROFILES) {
    for (const p of initialProfiles) {
      this.register(p);
    }
  }

  register(profile: SiteExtractorProfile): void {
    this.profiles.set(profile.profileId, profile);
  }

  list(): SiteExtractorProfile[] {
    return [...this.profiles.values()];
  }

  getById(profileId: string): SiteExtractorProfile | undefined {
    return this.profiles.get(profileId);
  }

  matchUrl(url: string): SiteExtractorProfile | undefined {
    for (const profile of this.profiles.values()) {
      if (!profile.urlPatterns || profile.urlPatterns.length === 0) continue;
      if (profile.urlPatterns.some((re) => re.test(url))) {
        return profile;
      }
    }
    return undefined;
  }
}

export interface RawDomLandmarkCandidate {
  authWallDetected: boolean;
  asyncLoadingDetected?: boolean;
  pageTitle?: string;
  landmarkText: string;
  quoteAnchorHint?: string;
}

/**
 * Builds the in-page DOM script for opt-in Tier 2 semantic landmark extraction.
 * Designed to execute inside Electron's Isolated World (or happy-dom).
 * Collects ONLY main/dialog/article regions while hard-excluding nav/aside/sidebars/forms/hidden/invisible nodes.
 */
export function buildDomSemanticLandmarkScript(): string {
  return `(() => {
    const SKIP_TAGS = new Set([
      'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS',
      'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'NAV', 'ASIDE'
    ]);
    const BLOCK_TAGS = new Set([
      'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER',
      'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
      'BLOCKQUOTE', 'PRE', 'DETAILS', 'SUMMARY', 'TR'
    ]);
    const EXCLUDED_CLASS_RE = /\\b(doc-sidebar|workspace-sidebar|catalog-tree|side-nav|nav-tree|sidebar-tree|directory-tree)\\b/i;

    function isHiddenOrExcluded(el) {
      if (!el || el.nodeType !== 1) return false;
      if (SKIP_TAGS.has(el.tagName)) return true;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      if (el.hasAttribute('data-secret') || el.hasAttribute('data-sensitive') || el.hasAttribute('data-masked')) {
        return true;
      }
      const role = (el.getAttribute('role') || '').toLowerCase();
      if (role === 'navigation' || role === 'tree' || role === 'complementary' || role === 'textbox' || role === 'searchbox') {
        return true;
      }
      const classAndId = [
        typeof el.className === 'string' ? el.className : '',
        el.id || '',
        el.getAttribute('data-testid') || ''
      ].join(' ');
      if (EXCLUDED_CLASS_RE.test(classAndId)) return true;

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

    function readNode(node) {
      if (!node) return '';
      if (node.nodeType === 3) {
        return (node.nodeValue || '').replace(/[\\t\\r\\n ]+/g, ' ');
      }
      if (node.nodeType !== 1) return '';
      if (isHiddenOrExcluded(node)) return '';
      if (node.tagName === 'BR') return '\\n';
      if (node.tagName === 'PRE') {
        let preOut = '';
        for (const child of node.childNodes) {
          preOut += readNode(child);
        }
        const trimmedPre = preOut.replace(/\\r\\n/g, '\\n').trim();
        return trimmedPre ? '\\n' + trimmedPre + '\\n' : '';
      }
      let out = '';
      for (const child of node.childNodes) {
        out += readNode(child);
      }
      if (BLOCK_TAGS.has(node.tagName)) {
        const trimmed = out.replace(/[ \\t]+/g, ' ').trim();
        return trimmed ? '\\n' + trimmed + '\\n' : '';
      }
      return out;
    }

    const candidates = Array.from(
      document.querySelectorAll('main, [role="main"], [role="dialog"], article')
    ).filter((el) => !isHiddenOrExcluded(el));

    // Drop nested landmarks so text is never duplicated
    const topRoots = candidates.filter(
      (el) => !candidates.some((other) => other !== el && other.contains(el))
    );

    const sections = topRoots
      .map((root) =>
        readNode(root)
          .split('\\n')
          .map((line) => line.replace(/[ \\t]+/g, ' ').trim())
          .filter(Boolean)
          .join('\\n')
      )
      .filter(Boolean);

    const landmarkText = sections.join('\\n\\n').trim();
    const hasVisiblePassword = Array.from(document.querySelectorAll('input[type="password"]')).some(
      (inp) => !isHiddenOrExcluded(inp.parentElement || inp)
    );
    const bodyLen = ((document.body && document.body.textContent) || '').trim().length;
    const locHref = (window.location && window.location.href) || '';
    const isAuthUrl = /\\/(sso|login|signin|oauth|auth|2fa|mfa)(\\/|\\?|$)/i.test(locHref);
    const authWallDetected = Boolean(isAuthUrl || (hasVisiblePassword && bodyLen < 800));
    const busyNode = document.querySelector(
      'main [aria-busy="true"], [role="main"] [aria-busy="true"], [data-loading="true"], .skeleton-loading'
    );
    const asyncLoadingDetected = Boolean(busyNode && !isHiddenOrExcluded(busyNode));

    const firstHeading = topRoots[0]?.querySelector('h1, h2, h3');
    const quoteAnchorHint = firstHeading ? readNode(firstHeading).trim() : '';

    return {
      authWallDetected,
      asyncLoadingDetected,
      pageTitle: (document.title || '').trim(),
      landmarkText,
      quoteAnchorHint
    };
  })()`;
}

/**
 * Shared fail-closed finalizer for opt-in Tier 2 semantic landmark extraction.
 * Used identically by both live Electron Isolated World extraction and offline HTML parsing.
 */
export function finalizeSemanticLandmarkExtraction(input: {
  raw: RawDomLandmarkCandidate;
  url: string;
  documentVersion: string;
  sessionTaints?: readonly string[];
  maxLength?: number;
}): ErrorRecordExtractionResult {
  const { raw, url, documentVersion, sessionTaints } = input;
  const maxLength = input.maxLength ?? 3200;
  const sanitizeOpts = sessionTaints ? { sessionTaints } : undefined;
  const cleanUrl = sanitizeUrl(url);

  if (raw.authWallDetected) {
    return {
      ok: false,
      errorCode: 'AUTH_WALL_PAUSED',
      authWallDetected: true,
      message: '当前页面处于登录或二次验证界面，已暂停语义地标提取，请先完成人工登录。',
    };
  }

  if (raw.asyncLoadingDetected) {
    return {
      ok: false,
      errorCode: 'ASYNC_LOADING_INCOMPLETE',
      message: '目标语义区域仍在异步加载中，已暂停提取以避免截断漏字。',
    };
  }

  const combinedRaw = (raw.landmarkText ?? '').trim();
  if (!combinedRaw) {
    return {
      ok: false,
      errorCode: 'MISSING_IDENTITY_ANCHOR',
      message: '未检测到可安全提取的语义地标区域（main / dialog / article），请改用鼠标划选提取。',
    };
  }

  let sanitizedContent = sanitizePayloadValue(combinedRaw, sanitizeOpts);
  let truncated = false;
  const truncatedFields: string[] = [];
  if (sanitizedContent.length > maxLength) {
    sanitizedContent = `${sanitizedContent.slice(0, maxLength)}\n...[已截断超长内容]`;
    truncated = true;
    truncatedFields.push('语义主体内容');
  }

  let host = 'local-page';
  try {
    host = new URL(cleanUrl).host || 'local-page';
  } catch {
    host = 'local-page';
  }

  const cleanTitle = sanitizePayloadValue(raw.pageTitle || host, sanitizeOpts) || host;
  const hash = createHash('sha256')
    .update(JSON.stringify({ host, cleanTitle, sanitizedContent }))
    .digest('hex')
    .slice(0, 8);
  const recordId = `LANDMARK-${hash}`;

  const fields: SanitizedFieldEntry[] = [
    { key: 'pageTitle', label: '页面标题', value: cleanTitle, truncated: false },
    { key: 'landmarkContent', label: '语义主体内容', value: sanitizedContent, truncated },
  ];

  const domHash = createHash('sha256')
    .update(JSON.stringify({ host, cleanTitle, recordId, fields }))
    .digest('hex')
    .slice(0, 16);

  const firstCleanLine =
    raw.quoteAnchorHint?.trim() ||
    sanitizedContent
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 4 && !l.includes('[REDACTED')) ||
    cleanTitle;

  return {
    ok: true,
    profileId: 'semantic_landmark.v1',
    sourceLabel: `语义地标 / ${cleanTitle} / ${recordId}`,
    anchor: {
      accountOrTenant: `origin:${host}`,
      project: cleanTitle,
      recordId,
      sanitizedUrl: cleanUrl,
      documentVersion,
      domHash,
    },
    fields,
    missingFields: [],
    truncatedFields,
    excludedCategories: [
      '导航栏与侧边栏目录树(nav/aside)',
      '表单输入与按钮(input/textarea/button)',
      '隐藏节点与敏感凭证(Authorization/Cookie/邮箱/手机号)',
    ],
    quoteAnchorText: sanitizePayloadValue(firstCleanLine.slice(0, 90), sanitizeOpts),
    capturedAt: new Date().toISOString(),
    suspiciousSpans: detectSuspiciousSpans(fields),
  };
}

const LANDMARK_REGION_RE =
  /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>|<([a-z0-9]+)\b[^>]*\brole=['"](?:main|dialog)['"][^>]*>([\s\S]*?)<\/\3>/gi;

/**
 * Opt-in Tier 2 Semantic Landmark Extractor (`semantic_landmark.v1`).
 * Extracts ONLY semantic main/dialog/article regions while stripping nav/aside/sidebars/forms/hidden nodes,
 * running second-pass value sanitization and suspicious high-entropy span detection.
 * Never invoked automatically on unknown pages so default extraction remains strictly fail-closed (`T15`).
 */
export function extractSemanticLandmarkFromHtml(input: {
  html: string;
  url: string;
  documentVersion: string;
  sessionTaints?: readonly string[];
  maxLength?: number;
}): ErrorRecordExtractionResult {
  const { html, url, documentVersion, sessionTaints, maxLength } = input;
  const fullExtracted = extractVisibleTextFromHtml(html, url);
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const asyncLoadingDetected =
    /\b(?:aria-busy=['"]true['"]|data-loading=['"]true['"]|class=['"][^'"]*skeleton-loading[^'"]*['"])/i.test(
      withoutComments,
    );

  const strippedChrome = withoutComments
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, ' ')
    .replace(
      /<([a-z0-9]+)\b[^>]*\brole=['"](?:navigation|tree|complementary)['"][^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    )
    .replace(
      /<([a-z0-9]+)\b[^>]*\bclass=['"][^'"]*(?:doc-sidebar|workspace-sidebar|catalog-tree|side-nav|nav-tree)[^'"]*['"][^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    );

  const regionTexts: string[] = [];
  let match: RegExpExecArray | null;
  LANDMARK_REGION_RE.lastIndex = 0;
  while ((match = LANDMARK_REGION_RE.exec(strippedChrome)) !== null) {
    const innerHtml = match[2] ?? match[4] ?? '';
    const { visibleText } = extractVisibleTextFromHtml(innerHtml, url);
    if (visibleText.trim()) {
      regionTexts.push(visibleText.trim());
    }
  }

  return finalizeSemanticLandmarkExtraction({
    raw: {
      authWallDetected: fullExtracted.authWallDetected,
      asyncLoadingDetected,
      pageTitle: fullExtracted.title,
      landmarkText: regionTexts.join('\n\n').trim(),
    },
    url,
    documentVersion,
    sessionTaints,
    maxLength,
  });
}
