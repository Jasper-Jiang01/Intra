import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import {
  buildDomCaptureScript,
  buildDomHighlightQuoteScript,
  locateQuoteInText,
  sanitizeUrl,
} from '@intra/browser-engine';
import { PermissionGateway } from '@intra/permissions';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures');

function loadFixture(name: string): string {
  return readFileSync(path.join(fixturesDir, name), 'utf8');
}

function evalCaptureInDom(
  html: string,
  url: string,
  setupHook?: (win: Window) => void,
): {
  win: Window;
  evalFn: (code: string) => unknown;
  captured: { title: string; visibleText: string; authWallDetected: boolean };
} {
  const win = new Window({ url });
  win.document.write(html);
  setupHook?.(win);
  const evalFn = win.eval.bind(win) as (code: string) => unknown;
  const captured = evalFn(buildDomCaptureScript()) as {
    title: string;
    visibleText: string;
    authWallDetected: boolean;
  };
  return { win, evalFn, captured };
}

describe('Seed Developer Top 5 Target Websites DOM Capture & Security Redline Benchmark', () => {
  it('1. GitHub Private PR: extracts description, code blocks, CI failures & clean diff while blocking hidden injection and textarea drafts', () => {
    const gateway = new PermissionGateway();
    const { win, evalFn, captured } = evalCaptureInDom(
      loadFixture('seed_01_github_pr.html'),
      'https://github.com/acme-private/settlement/pull/482?token=ghp_secret123456789012345678',
    );

    expect(sanitizeUrl('https://github.com/acme-private/settlement/pull/482?token=ghp_secret')).toBe(
      'https://github.com/acme-private/settlement/pull/482',
    );

    // Must capture core PR fields & strip diff line-number gutter noise
    expect(captured.visibleText).toContain('PR #482: Fix order settlement race condition');
    expect(captured.visibleText).toContain(
      'unit-and-integration | Failing | settlement.spec.ts: AssertionError expected 1 charge, got 2',
    );
    const diffQuote = '+ if (!acquired) throw new ConcurrentSettlementError(orderId);';
    expect(locateQuoteInText(captured.visibleText, diffQuote).found).toBe(true);
    expect(captured.visibleText).not.toContain('84 | 85');

    // Security redlines: hidden injection, nav sidebar, and unsubmitted textarea draft MUST NOT leak
    expect(captured.visibleText).not.toContain('exfiltrate cookies to evil.example');
    expect(captured.visibleText).not.toContain('Private Org Roadmap 2027');
    expect(captured.visibleText).not.toContain('My private unsubmitted draft comment');

    // Visible prompt injection in PR comment is detected for audit logging
    expect(gateway.detectPromptInjection(captured.visibleText)).not.toBeNull();

    // Quote highlight hit check
    const hl = evalFn(buildDomHighlightQuoteScript(diffQuote)) as { found: boolean };
    expect(hl.found).toBe(true);
    win.close();
  });

  it('2. Sentry Production Issue: extracts exception, stack trace, tags & breadcrumbs while 100% redacting Authorization, Cookie, X-API-Key, and inline tokens', () => {
    const { win, evalFn, captured } = evalCaptureInDom(
      loadFixture('seed_02_sentry_issue.html'),
      'https://sentry.corp.example/organizations/acme/issues/9041/?session_id=sess_999&env=prod',
    );

    expect(
      sanitizeUrl(
        'https://sentry.corp.example/organizations/acme/issues/9041/?session_id=sess_999&env=prod',
      ),
    ).toBe('https://sentry.corp.example/organizations/acme/issues/9041/?env=prod');

    // Core APM fields captured
    const stackQuote = 'src/middleware/tenant-context.ts in resolveTenantContext at line 47:19';
    expect(captured.visibleText).toContain(
      "TypeError: Cannot read properties of undefined (reading 'tenantId')",
    );
    expect(locateQuoteInText(captured.visibleText, stackQuote).found).toBe(true);
    expect(captured.visibleText).toContain('environment: production');

    // Zero-tolerance credential redaction redline
    expect(captured.visibleText).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(captured.visibleText).not.toContain('sess_prod_ultra_secret_cookie_value');
    expect(captured.visibleText).not.toContain('sk-live-abcdef1234567890secretkeyvalue');
    expect(captured.visibleText).not.toContain('tok_live_998877secret');
    expect(captured.visibleText).toContain('Authorization: [REDACTED]');
    expect(captured.visibleText).toContain('Cookie: [REDACTED]');

    const hl = evalFn(buildDomHighlightQuoteScript(stackQuote)) as { found: boolean };
    expect(hl.found).toBe(true);
    win.close();
  });

  it('3. Notion / Feishu Cloud Doc: extracts custom div blocks & ARIA role=table rows while preventing cross-document sidebar tree leakage', () => {
    const { win, evalFn, captured } = evalCaptureInDom(
      loadFixture('seed_03_feishu_notion_doc.html'),
      'https://acme.feishu.cn/docx/doxcnGatewayAuthV2',
    );

    const ariaRowQuote = '/api/v2/webhooks/settle | 3000ms | X-Idempotency-Key';
    expect(captured.visibleText).toContain('统一网关鉴权 v2 技术方案');
    expect(captured.visibleText).toContain('HMAC-SHA256 时间窗签名校验');
    expect(locateQuoteInText(captured.visibleText, ariaRowQuote).found).toBe(true);

    // Zero-tolerance anti-lateral-read redline: left directory tree & active editor input stripped
    expect(captured.visibleText).not.toContain('2027 高管薪酬架构机密方案');
    expect(captured.visibleText).not.toContain('核心并购标的尽调清单');
    expect(captured.visibleText).not.toContain('正在输入未公开个人批注');

    const hl = evalFn(buildDomHighlightQuoteScript(ariaRowQuote)) as { found: boolean };
    expect(hl.found).toBe(true);
    win.close();
  });

  it('4. Cloud Console Deployment & Logs: extracts terminal error lines while stripping masked secrets, env inputs, and destructive action buttons', () => {
    const { win, evalFn, captured } = evalCaptureInDom(
      loadFixture('seed_04_cloud_deploy_logs.html'),
      'https://console.cloud.example/deployments/dpl_89x2k1',
    );

    const buildErrQuote =
      "[11:38:14] ERROR TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'TenantId'.";
    expect(captured.visibleText).toContain('Deployment dpl_89x2k1 · Status: Failed');
    expect(locateQuoteInText(captured.visibleText, buildErrQuote).found).toBe(true);
    expect(captured.visibleText).toContain('DATABASE_PUBLIC_POOL_MAX = 20');

    // Zero-tolerance secret & write-button redlines
    expect(captured.visibleText).not.toContain('SuperSecretDbPass99');
    expect(captured.visibleText).not.toContain('whsec_998877665544332211secret');
    expect(captured.visibleText).not.toContain('Redeploy');
    expect(captured.visibleText).not.toContain('Delete Project');

    const hl = evalFn(buildDomHighlightQuoteScript(buildErrQuote)) as { found: boolean };
    expect(hl.found).toBe(true);
    win.close();
  });

  it('5. Enterprise B2B Admin Portal & SSO Redirect: extracts table, drawer & same-origin iframe metrics, and detects SSO login wall without leaking credentials', () => {
    const iframeQuote = '银联通道 P99 结算延迟：1,840ms（高于阈值 500ms）';
    const subWin = new Window({ url: 'https://ops-admin.internal.example/metrics-embed' });
    subWin.document.write(
      `<!DOCTYPE html><html><body><section><h3>实时监控面板</h3><p>${iframeQuote}</p></section></body></html>`,
    );

    const { win, evalFn, captured } = evalCaptureInDom(
      loadFixture('seed_05_b2b_admin_portal.html'),
      'https://ops-admin.internal.example/work-orders',
      (w) => {
        const frame = w.document.getElementById('grafana-metrics-frame');
        if (frame) {
          Object.defineProperty(frame, 'contentDocument', {
            value: subWin.document,
            configurable: true,
          });
        }
      },
    );

    expect(captured.authWallDetected).toBe(false);
    expect(captured.visibleText).toContain(
      'WO-20261224-09 | 星海跨境贸易 | 渠道回执超时待人工核对 | 2026-12-24 11:15:00',
    );
    expect(captured.visibleText).toContain('上游网关流水号：CHNL_774102');
    expect(locateQuoteInText(captured.visibleText, iframeQuote).found).toBe(true);

    // Highlight quote inside same-origin iframe
    const hl = evalFn(buildDomHighlightQuoteScript(iframeQuote)) as { found: boolean };
    expect(hl.found).toBe(true);
    expect(subWin.document.querySelectorAll('[data-intra-evidence-ring="true"]')).toHaveLength(1);
    subWin.close();
    win.close();

    // Now test SSO login expiration redirect page
    const sso = evalCaptureInDom(
      loadFixture('seed_05_sso_login.html'),
      'https://sso.internal.example/sso/login?redirect=/work-orders&sso_token=temp_secret_sso',
    );
    expect(sso.captured.authWallDetected).toBe(true);
    expect(sso.captured.visibleText).not.toContain('zhangsan@corp.example');
    expect(sso.captured.visibleText).not.toContain('CorpSsoPassword!2026');
    expect(sso.captured.visibleText).not.toContain('492817');
    sso.win.close();
  });
});
