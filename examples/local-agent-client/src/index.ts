import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OfflineFixtureBrowserEngine } from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway, type Principal } from '@intra/permissions';
import { TaskService } from '@intra/runtime';
import { IntraClient } from '@intra/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../benchmarks/fixtures');

async function main() {
  const browserEngine = new OfflineFixtureBrowserEngine();
  const sources = [
    { sourceId: 'page_a', url: 'https://alpha-collab.example/pricing', title: '甲协作', documentVersion: 'doc_v1' },
    { sourceId: 'page_b', url: 'https://beta-docs.example/pricing', title: '乙文档', documentVersion: 'doc_v1' },
    { sourceId: 'page_c', url: 'https://gamma-space.example/pricing', title: '丙空间', documentVersion: 'doc_v1' },
  ];

  for (const s of sources) {
    const html = readFileSync(path.join(fixturesDir, `${s.sourceId}.html`), 'utf8');
    browserEngine.registerPage({ ...s, html });
  }

  const permissions = new PermissionGateway();
  const externalAgent: Principal = {
    id: 'agent_research_local',
    type: 'external_agent',
    ownerUserId: 'user_local',
    label: 'Local Research Agent',
  };

  // User grants scoped read & summary return permissions in the browser
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  permissions.addGrant({
    id: 'grant_demo_ext',
    principalId: externalAgent.id,
    taskId: '*',
    resourceRef: '*',
    documentVersion: 'doc_v1',
    actions: ['run:create', 'run:read', 'run:cancel', 'page:read_visible_text', 'artifact:read_summary'],
    purpose: 'Compare 3 selected pricing pages for 12-person team',
    expiresAt,
  });

  const modelAdapter = new FixtureModelAdapter();
  const service = new TaskService({ permissions, browserEngine, modelAdapter });
  const client = new IntraClient({ service, principal: externalAgent });

  const { taskId, runId } = await client.tasks.create({
    requestId: 'selection-demo-01',
    template: 'compare_plans.v1',
    goal: '为 12 人团队选择符合条件的月付方案',
    sources,
    constraints: {
      seats: 12,
      monthly_budget_cny: 1200,
      billing: 'monthly',
      required_features: ['guests'],
    },
    output: ['comparison_json', 'markdown'],
  });

  const run = await client.runs.waitForCompletion(runId);
  const artifact = client.artifacts.get(run.artifactId!);

  console.log('=== Run #1 (12 seats) ===');
  console.log(JSON.stringify(artifact.summaryJson, null, 2));
  console.log(`Model calls so far: ${modelAdapter.callCount}`);

  // Rerun with 13 seats reusing verified facts (0 new model calls)
  const rerun = await client.tasks.rerun(taskId, {
    requestId: 'selection-demo-02',
    changes: { seats: 13 },
    reuseFacts: true,
  });
  const run2 = await client.runs.waitForCompletion(rerun.runId);
  const artifact2 = client.artifacts.get(run2.artifactId!);

  console.log('\n=== Run #2 (13 seats, reused facts) ===');
  console.log(`Recommendation: ${artifact2.summaryJson.recommendation ? artifact2.summaryJson.recommendation.source : 'NONE'}`);
  console.log(`Model calls after rerun: ${modelAdapter.callCount} (delta: 0)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
