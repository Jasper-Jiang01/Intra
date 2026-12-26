import { discoverIntraSocketPath, IntraMcpServer } from './index.ts';

export interface IntraCliRunOptions {
  env?: NodeJS.ProcessEnv;
  sendRawLine?: (jsonLine: string) => Promise<string>;
}

export interface IntraCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const CLI_SUBCOMMANDS = new Set(['read', 'status', 'result', 'locate', 'cancel', 'observe']);

export function isIntraOperationalSubcommand(subcommand: string): boolean {
  return CLI_SUBCOMMANDS.has(subcommand);
}

function readFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function parseWaitMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(45_000, Math.floor(parsed));
}

async function callToolViaMcp(
  server: IntraMcpServer,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const resp = await server.handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: `cli_${Date.now()}_${name}`,
    method: 'tools/call',
    params: { name, arguments: args },
  });

  if (!resp || resp.error) {
    return {
      isError: true,
      text: JSON.stringify(
        {
          error: 'MCP_ERROR',
          message: resp?.error?.message ?? 'Unexpected MCP transport error',
        },
        null,
        2,
      ),
    };
  }

  const result = resp.result as {
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  const text = result.content?.[0]?.text ?? '{}';
  return {
    isError: Boolean(result.isError),
    text,
  };
}

/**
 * Runs controlled zero-trust CLI commands strictly through IntraMcpServer.
 * Never reads any silent defaultToken from disk and never bypasses pairing,
 * scopes, human approval previews, or single-use snapshot burn.
 */
export async function runIntraCliCommand(
  args: string[],
  options: IntraCliRunOptions = {},
): Promise<IntraCliResult> {
  const env = options.env ?? process.env;
  const subcommand = args[0] ?? '';
  if (!CLI_SUBCOMMANDS.has(subcommand)) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Unknown command: ${subcommand || '(empty)'}\nRun "intra help" for usage.\n`,
    };
  }

  const authToken = readFlag(args, '--token') ?? env['INTRA_AGENT_TOKEN'];
  if (!authToken || !authToken.trim()) {
    return {
      exitCode: 1,
      stdout: '',
      stderr:
        'Missing pairing token. Run "intra pair --target claude" (or pass --token / INTRA_AGENT_TOKEN) to authenticate.\n',
    };
  }

  const socketPath = options.sendRawLine
    ? undefined
    : (readFlag(args, '--socket') ?? discoverIntraSocketPath(env));
  const agentLabel = readFlag(args, '--label') ?? env['INTRA_AGENT_LABEL'] ?? 'Intra CLI';

  const server = new IntraMcpServer({
    socketPath,
    sendRawLine: options.sendRawLine,
    authToken: authToken.trim(),
    agentLabel,
  });

  if (subcommand === 'read') {
    const purpose = readFlag(args, '--purpose')?.trim();
    if (!purpose) {
      return {
        exitCode: 1,
        stdout: '',
        stderr:
          'Usage: intra read --purpose <text> [--fields f1,f2] [--wait <ms>] [--no-consume]\n',
      };
    }

    const fieldsRaw = readFlag(args, '--fields');
    const requestedFields = fieldsRaw
      ? fieldsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const waitTimeoutMs = parseWaitMs(readFlag(args, '--wait'), 30_000);
    const noConsume = args.includes('--no-consume');

    const reqRes = await callToolViaMcp(server, 'intra_request_read', {
      purpose,
      ...(requestedFields && requestedFields.length > 0 ? { requestedFields } : {}),
      waitTimeoutMs,
    });

    if (reqRes.isError) {
      return { exitCode: 1, stdout: '', stderr: `${reqRes.text}\n` };
    }

    let parsedStatus: { requestId?: string; status?: string } | null = null;
    try {
      parsedStatus = JSON.parse(reqRes.text) as { requestId?: string; status?: string };
    } catch {
      parsedStatus = null;
    }

    if (
      !noConsume &&
      parsedStatus?.status === 'approved_ready' &&
      parsedStatus.requestId
    ) {
      const consumed = await callToolViaMcp(server, 'intra_get_result', {
        requestId: parsedStatus.requestId,
      });
      if (consumed.isError) {
        return { exitCode: 1, stdout: '', stderr: `${consumed.text}\n` };
      }
      return { exitCode: 0, stdout: `${consumed.text}\n`, stderr: '' };
    }

    return { exitCode: 0, stdout: `${reqRes.text}\n`, stderr: '' };
  }

  if (subcommand === 'status') {
    const requestId = readFlag(args, '--request')?.trim();
    if (!requestId) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: intra status --request <requestId> [--wait <ms>]\n',
      };
    }
    const waitRaw = readFlag(args, '--wait');
    const res = await callToolViaMcp(server, 'intra_get_status', {
      requestId,
      ...(waitRaw !== undefined ? { waitTimeoutMs: parseWaitMs(waitRaw, 0) } : {}),
    });
    return res.isError
      ? { exitCode: 1, stdout: '', stderr: `${res.text}\n` }
      : { exitCode: 0, stdout: `${res.text}\n`, stderr: '' };
  }

  if (subcommand === 'result') {
    const requestId = readFlag(args, '--request')?.trim();
    if (!requestId) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: intra result --request <requestId>\n',
      };
    }
    const res = await callToolViaMcp(server, 'intra_get_result', { requestId });
    return res.isError
      ? { exitCode: 1, stdout: '', stderr: `${res.text}\n` }
      : { exitCode: 0, stdout: `${res.text}\n`, stderr: '' };
  }

  if (subcommand === 'locate') {
    const evidenceId = readFlag(args, '--evidence')?.trim();
    if (!evidenceId) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: intra locate --evidence <evidenceId>\n',
      };
    }
    const res = await callToolViaMcp(server, 'intra_locate_evidence', { evidenceId });
    return res.isError
      ? { exitCode: 1, stdout: '', stderr: `${res.text}\n` }
      : { exitCode: 0, stdout: `${res.text}\n`, stderr: '' };
  }

  if (subcommand === 'cancel') {
    const requestId = readFlag(args, '--request')?.trim();
    if (!requestId) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: 'Usage: intra cancel --request <requestId>\n',
      };
    }
    const res = await callToolViaMcp(server, 'intra_cancel_request', { requestId });
    return res.isError
      ? { exitCode: 1, stdout: '', stderr: `${res.text}\n` }
      : { exitCode: 0, stdout: `${res.text}\n`, stderr: '' };
  }

  // subcommand === 'observe' (enforces opt-in browser_actions scope server-side)
  const tabId = readFlag(args, '--tab')?.trim();
  const region = readFlag(args, '--region')?.trim();
  const sinceFingerprint = readFlag(args, '--since')?.trim();
  for (const flag of ['--tab', '--region', '--since']) {
    const value = readFlag(args, flag)?.trim();
    if (args.includes(flag) && (!value || value.startsWith('--'))) {
      return { exitCode: 1, stdout: '', stderr: `Missing value for ${flag}\n` };
    }
  }
  const res = await callToolViaMcp(server, 'intra_observe_page', {
    ...(tabId ? { tabId } : {}),
    ...(region ? { region } : {}),
    ...(sinceFingerprint ? { sinceFingerprint } : {}),
  });
  return res.isError
    ? { exitCode: 1, stdout: '', stderr: `${res.text}\n` }
    : { exitCode: 0, stdout: `${res.text}\n`, stderr: '' };
}
