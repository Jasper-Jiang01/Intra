import { describe, expect, it } from 'vitest';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import { inferTemplateAndDimensions, TaskService, type SourceRef } from '@intra/runtime';

describe('General Cross-Webpage Research (web_research.v1)', () => {
  it('infers web_research.v1 for general tasks and compare_plans.v1 for budget/seat selection', () => {
    const res1 = inferTemplateAndDimensions('对比这两个 GitHub 开源项目的技术架构与生态');
    expect(res1.template).toBe('web_research.v1');
    expect(res1.dimensions).toContain('核心定位');

    const res2 = inferTemplateAndDimensions('12人团队月预算 1200 元挑选月付套餐');
    expect(res2.template).toBe('compare_plans.v1');
  });

  it('extracts multi-dimension findings with locatable verbatim evidence quotes across general web pages', async () => {
    const browserEngine = new OfflineFixtureBrowserEngine();
    const sources: SourceRef[] = [
      {
        sourceId: 'repo_playwright',
        url: 'https://github.com/microsoft/playwright',
        title: 'Playwright',
        documentVersion: 'doc_v1',
      },
      {
        sourceId: 'repo_puppeteer',
        url: 'https://github.com/puppeteer/puppeteer',
        title: 'Puppeteer',
        documentVersion: 'doc_v1',
      },
    ];

    browserEngine.registerPage({
      sourceId: 'repo_playwright',
      url: sources[0]!.url,
      documentVersion: 'doc_v1',
      html: `<html><head><title>Playwright</title></head><body>
        <h1>Playwright Web Testing & Automation</h1>
        <p>核心定位：支持 Chromium、WebKit 和 Firefox 的跨浏览器自动化测试框架。</p>
        <p>架构特性：内置自动等待机制与多上下文隔离，降低端到端测试不稳定性。</p>
        <p>开源生态：采用 Apache-2.0 许可证，支持 TypeScript、Python、Java 与 .NET。</p>
      </body></html>`,
    });

    browserEngine.registerPage({
      sourceId: 'repo_puppeteer',
      url: sources[1]!.url,
      documentVersion: 'doc_v1',
      html: `<html><head><title>Puppeteer</title></head><body>
        <h1>Puppeteer Headless Chrome Node.js API</h1>
        <p>核心定位：专注 Chrome 与 Chromium 生态的官方高层 Node.js 控制库。</p>
        <p>架构特性：默认使用 WebDriver BiDi 与 CDP 协议直接驱动浏览器实例。</p>
        <p>开源生态：轻量易集成，适合构建网页截图、PDF 渲染与单内核爬虫流水线。</p>
      </body></html>`,
    });

    const user: Principal = { id: 'user_dev', type: 'user', ownerUserId: 'user_dev' };
    const permissions = new PermissionGateway();
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();
    for (const s of sources) {
      permissions.addGrant({
        id: `g_${s.sourceId}`,
        principalId: user.id,
        taskId: '*',
        resourceRef: s.sourceId,
        documentVersion: 'doc_v1',
        actions: ['page:read_visible_text'],
        purpose: 'compare repos',
        expiresAt,
      });
    }

    const service = new TaskService({
      permissions,
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });

    const { runId } = await service.createTask(
      {
        requestId: 'research-repos-1',
        template: 'web_research.v1',
        goal: '对比 Playwright 与 Puppeteer 的定位、架构和生态',
        sources,
        constraints: {
          seats: 1,
          monthly_budget_cny: 1000,
          billing: 'any',
          required_features: [],
          dimensions: ['核心定位', '架构特性', '开源生态'],
        },
      },
      user,
    );

    const run = await service.waitForRun(runId);
    expect(run.status).toBe('succeeded');

    const artifact = service.getArtifact(run.artifactId!, user);
    expect(artifact.template).toBe('web_research.v1');
    expect(artifact.researchJson?.pages).toHaveLength(2);
    expect(artifact.researchJson?.dimensions).toEqual(['核心定位', '架构特性', '开源生态']);

    const firstFinding = artifact.researchJson!.pages[0]!.findings[0]!;
    expect(firstFinding.evidence_refs.length).toBeGreaterThan(0);
    const ev = service.getEvidence(firstFinding.evidence_refs[0]!, user);
    const match = await browserEngine.findQuote('repo_playwright', ev.locator.exactText);
    expect(match.found).toBe(true);
  });
});
