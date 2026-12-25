#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMcpClientConfigSnippet,
  discoverIntraSocketPath,
  installMcpConfig,
  IntraMcpServer,
  isIntraOperationalSubcommand,
  renderCliHelp,
  renderIntraSkillGuide,
  runIntraCliCommand,
  sendRawUnixSocketRpc,
} from './index.ts';

const cliScriptPath = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const subcommand = args[0] ?? 'serve';

function readFlag(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

async function runInteractivePair() {
  const rawTarget = readFlag('--target') ?? 'claude';
  if (rawTarget !== 'claude' && rawTarget !== 'cursor' && rawTarget !== 'antigravity') {
    process.stderr.write(
      'Usage: intra-mcp pair --target <claude|cursor|antigravity> [--label <name>]\n',
    );
    process.exit(1);
  }
  const socketPath = readFlag('--socket') ?? discoverIntraSocketPath();
  const label =
    readFlag('--label') ??
    (rawTarget === 'cursor'
      ? 'Cursor'
      : rawTarget === 'antigravity'
        ? 'Antigravity'
        : 'Claude Code');

  process.stdout.write(
    `Requesting client pairing with Intra (${socketPath}) as "${label}"...\nPlease click [允许连接 / Confirm Pairing] in the Intra window.\n`,
  );

  const reqLine = JSON.stringify({
    id: `pair_cli_${Date.now()}`,
    method: 'pairing.request',
    params: {
      clientLabel: label,
      waitTimeoutMs: 45_000,
    },
  });

  const respRaw = await sendRawUnixSocketRpc(socketPath, reqLine);
  const parsed = JSON.parse(respRaw) as {
    ok: boolean;
    result?: { status: string; authToken?: string; clientId?: string };
    error?: { message: string };
  };

  if (!parsed.ok || parsed.result?.status !== 'paired' || !parsed.result.authToken) {
    process.stderr.write(
      `Pairing was not approved (${parsed.result?.status ?? parsed.error?.message ?? 'timeout'}).\n`,
    );
    process.exit(1);
  }

  const installed = installMcpConfig({
    target: rawTarget,
    cliScriptPath: path.resolve(cliScriptPath),
    socketPath,
    authToken: parsed.result.authToken,
    agentLabel: label,
    configFilePath: readFlag('--config'),
  });

  process.stdout.write(
    `Paired successfully (client: ${parsed.result.clientId}) and wrote MCP config to ${installed.configPath}\n`,
  );
}

if (subcommand === 'pair') {
  runInteractivePair().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
} else if (isIntraOperationalSubcommand(subcommand)) {
  runIntraCliCommand(args)
    .then((result) => {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      process.exit(result.exitCode);
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
} else if (subcommand === 'skill') {
  process.stdout.write(`${renderIntraSkillGuide()}\n`);
} else if (subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
  process.stdout.write(`${renderCliHelp()}\n`);
} else if (subcommand === 'print-config') {
  const socketPath = readFlag('--socket') ?? discoverIntraSocketPath();
  const token = readFlag('--token') ?? '<RUN_intra-mcp_pair_OR_CONFIRM_IN_INTRA>';
  process.stdout.write(
    `${buildMcpClientConfigSnippet({
      cliScriptPath: path.resolve(cliScriptPath),
      socketPath,
      authToken: token,
      agentLabel: readFlag('--label') ?? 'Claude Code',
    })}\n`,
  );
} else {
  const socketPath = discoverIntraSocketPath();
  const server = new IntraMcpServer({
    socketPath,
    authToken: process.env['INTRA_AGENT_TOKEN'],
    agentLabel: process.env['INTRA_AGENT_LABEL'] ?? 'External Coding Agent',
  });
  server.startStdio();
}
