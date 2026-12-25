import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractMaskedRedactionDiffs,
  finalizeErrorRecordExtraction,
  OfflineFixtureBrowserEngine,
  type RawDomErrorCandidate,
} from '@intra/browser-engine';
import { FixtureModelAdapter } from '@intra/models';
import { PermissionGateway } from '@intra/permissions';
import {
  LocalIpcServer,
  SqliteRuntimeStore,
  TaskService,
} from '@intra/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures');

const RAW_SECRETS = {
  bearer: 'sk_live_super_secret_token_987654',
  cookie: 'session_id=raw_cookie_xyz987654',
  apiKey: 'intra_api_secret_header_554433',
  email: 'alice.secret@example.com',
  phone: '13812345678',
  jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFsaWNlIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  openaiKey: 'sk-proj-abc1234567890xyzABCDEF',
  pemBody: 'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSk',
  card: '4111 1111 1111 1111',
  taint: 'my_live_taint_value_999',
};

describe('Masked Redaction Diff Engine & Preview Isolation', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects and masks high-risk secrets with zero raw secret leakage', () => {
    const sample = [
      `Authorization: Bearer ${RAW_SECRETS.bearer}`,
      `Cookie: ${RAW_SECRETS.cookie}`,
      `X-API-Key: ${RAW_SECRETS.apiKey}`,
      `User email: ${RAW_SECRETS.email}`,
      `Phone: ${RAW_SECRETS.phone}`,
      `JWT token: ${RAW_SECRETS.jwt}`,
      `OpenAI: ${RAW_SECRETS.openaiKey}`,
      `-----BEGIN PRIVATE KEY-----\n${RAW_SECRETS.pemBody}\n-----END PRIVATE KEY-----`,
      `Card: ${RAW_SECRETS.card}`,
      `Internal taint: ${RAW_SECRETS.taint}`,
    ].join('\n');

    const diffs = extractMaskedRedactionDiffs(sample, {
      fieldKey: 'stackSummary',
      fieldLabel: '堆栈摘要',
      sessionTaints: [RAW_SECRETS.taint],
    });

    const categories = new Set(diffs.map((d) => d.category));
    expect(categories.has('authorization')).toBe(true);
    expect(categories.has('cookie')).toBe(true);
    expect(categories.has('api_key')).toBe(true);
    expect(categories.has('email')).toBe(true);
    expect(categories.has('phone')).toBe(true);
    expect(categories.has('jwt')).toBe(true);
    expect(categories.has('private_key')).toBe(true);
    expect(categories.has('card')).toBe(true);
    expect(categories.has('session_taint')).toBe(true);

    const authDiff = diffs.find((d) => d.category === 'authorization');
    expect(authDiff?.maskedBefore).toBe('Authorization: Bearer ••••••••••');
    expect(authDiff?.after).toBe('Authorization: [REDACTED]');

    const emailDiff = diffs.find((d) => d.category === 'email');
    expect(emailDiff?.maskedBefore).toBe('Email: a•••@example.com');
    expect(emailDiff?.after).toBe('Email: [REDACTED_EMAIL]');

    const phoneDiff = diffs.find((d) => d.category === 'phone');
    expect(phoneDiff?.maskedBefore).toBe('Phone: 138••••78');
    expect(phoneDiff?.after).toBe('Phone: [REDACTED_PHONE]');

    const cardDiff = diffs.find((d) => d.category === 'card');
    expect(cardDiff?.maskedBefore).toBe('•••• •••• •••• 1111');
    expect(cardDiff?.after).toBe('[REDACTED_CARD]');

    const serialized = JSON.stringify(diffs);
    for (const [name, raw] of Object.entries(RAW_SECRETS)) {
      expect(serialized, `raw secret "${name}" leaked into masked diff`).not.toContain(raw);
    }
    expect(serialized).not.toContain('Bearer sk_live_super_secret_token_987654');
    expect(serialized).not.toContain('raw_cookie_xyz987654');
  });

  it('populates both inline_value and excluded_zone diffs in finalizeErrorRecordExtraction', () => {
    const raw: RawDomErrorCandidate = {
      authWallDetected: false,
      accountOrTenant: 'acme-prod',
      project: 'payment-api',
      recordId: 'ISSUE-48291',
      rawFields: {
        errorType: 'PaymentTimeoutException',
        stackSummary: `Authorization: Bearer ${RAW_SECRETS.bearer}\nContact: ${RAW_SECRETS.email}\nat PaymentClient.charge()`,
        traceId: 'trace_8f32',
      },
    };

    const result = finalizeErrorRecordExtraction({
      raw,
      url: 'https://monitor.corp.internal/issues/ISSUE-48291',
      documentVersion: 'doc_v1',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const diffs = result.redactionDiffs ?? [];
    expect(diffs.some((d) => d.source === 'inline_value' && d.category === 'authorization')).toBe(
      true,
    );
    expect(diffs.some((d) => d.source === 'inline_value' && d.category === 'email')).toBe(true);
    // Cookie / Phone / Raw Body were not inline, so excluded_zone diffs synthesize protection entries
    expect(diffs.some((d) => d.source === 'excluded_zone' && d.category === 'cookie')).toBe(true);
    expect(diffs.some((d) => d.source === 'excluded_zone' && d.category === 'phone')).toBe(true);
    expect(diffs.some((d) => d.source === 'excluded_zone' && d.category === 'excluded_zone')).toBe(
      true,
    );

    const serialized = JSON.stringify(diffs);
    expect(serialized).not.toContain(RAW_SECRETS.bearer);
    expect(serialized).not.toContain(RAW_SECRETS.email);
  });

  it('exposes redactionDiffs only on CandidatePreviewView and omits them from ApprovedDeliveryPayload & SQLite', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'intra-redaction-diff-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'runtime.db');

    const browserEngine = new OfflineFixtureBrowserEngine();
    const html = readFileSync(path.join(fixturesDir, 'internal_error_console.html'), 'utf8');
    browserEngine.registerPage({
      sourceId: 'tab_err',
      url: 'https://monitor.corp.internal/errors/E-1842',
      html,
      documentVersion: 'doc_v1',
    });

    const store = new SqliteRuntimeStore(dbPath);
    const permissions = new PermissionGateway();
    const service = new TaskService({
      store,
      permissions,
      browserEngine,
      modelAdapter: new FixtureModelAdapter(),
    });
    const ipcServer = new LocalIpcServer({
      socketPath: path.join(dir, 'unused.sock'),
      service,
      requireAuthToken: true,
    });

    const pairReq = await ipcServer.broker.requestPairing({
      clientLabel: 'Claude Code',
      waitTimeoutMs: 0,
    });
    const paired = ipcServer.broker.confirmPairing(pairReq.pairingId, true);
    const principal = ipcServer.broker.authenticateToken(paired.token);

    const readReq = await ipcServer.broker.requestRead(principal, {
      purpose: 'Investigate payment timeout',
      waitTimeoutMs: 0,
    });

    const preview = await ipcServer.broker.prepareCandidatePreview(readReq.requestId, 'tab_err');
    expect(preview.redactionDiffs).toBeDefined();
    expect((preview.redactionDiffs ?? []).length).toBeGreaterThan(0);

    // Unchecking stackSummary removes inline diffs tied to stackSummary while keeping excluded_zone diffs
    const updatedPreview = await ipcServer.broker.updateCandidateFields(readReq.requestId, [
      'errorType',
    ]);
    expect(
      (updatedPreview.redactionDiffs ?? []).some((d) => d.fieldKey === 'stackSummary'),
    ).toBe(false);
    expect(
      (updatedPreview.redactionDiffs ?? []).some((d) => d.source === 'excluded_zone'),
    ).toBe(true);

    const approval = await ipcServer.broker.approveOnce(
      readReq.requestId,
      updatedPreview.previewHash,
    );
    expect(approval.ok).toBe(true);

    const consumed = await ipcServer.broker.consumeApprovedResult(principal, readReq.requestId);
    expect(consumed.evidenceId).toBeTruthy();
    expect('redactionDiffs' in consumed).toBe(false);

    // Single-use memory burn
    await expect(
      ipcServer.broker.consumeApprovedResult(principal, readReq.requestId),
    ).rejects.toThrow();

    // Zero body & zero redactionDiff persistence in SQLite
    const dbBytes = readFileSync(dbPath, 'utf8');
    expect(dbBytes).not.toContain('redactionDiffs');
    expect(dbBytes).not.toContain('maskedBefore');

    store.close();
  });
});
