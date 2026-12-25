#!/usr/bin/env node
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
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

  const waitTimeoutMs = 45_000;
  const socket = net.createConnection(socketPath);
  const lines = createInterface({ input: socket });
  // Allow the host's human approval deadline to expire before the transport times out.
  socket.setTimeout(waitTimeoutMs + 5_000, () => {
    socket.destroy(new Error('Pairing timed out. Run intra-mcp pair again.'));
  });
  const requestId = `pair_cli_${Date.now()}`;
  socket.write(`${JSON.stringify({
    id: requestId,
    method: 'pairing.request',
    params: { clientLabel: label, waitTimeoutMs, confirmInstall: true },
  })}\n`);

  let installed: ReturnType<typeof installMcpConfig> | undefined;
  try {
    for await (const line of lines) {
      const parsed = JSON.parse(line) as {
        id: string;
        ok: boolean;
        result?: {
          pairingId: string;
          status: string;
          authToken?: string;
          clientId?: string;
          reason?: string;
        };
        error?: { message: string };
      };
      const result = parsed.result;
      if (parsed.id !== requestId || !parsed.ok || !result ||
          (result.status !== 'install_required' && result.status !== 'paired')) {
        const reason = result?.reason ?? result?.status ?? parsed.error?.message ?? 'invalid response';
        throw new Error(`Pairing was not approved (${reason}). Run intra-mcp pair again.`);
      }

      if (!installed) {
        // Older hosts return 'paired' immediately and do not understand pairing.installed.
        if (!result.authToken) throw new Error('Missing pairing token.');
        try {
          installed = installMcpConfig({
            target: rawTarget,
            cliScriptPath: path.resolve(cliScriptPath),
            socketPath,
            authToken: result.authToken,
            agentLabel: label,
            configFilePath: readFlag('--config'),
          });
        } catch (err) {
          if (result.status === 'paired') {
            process.stderr.write('This older host has already issued a token. Revoke the client in Intra.\n');
          }
          throw err;
        }
        if (result.status === 'install_required') {
          socket.write(`${JSON.stringify({
            id: requestId,
            method: 'pairing.installed',
            params: { pairingId: result.pairingId },
          })}\n`);
          continue;
        }
      }
      if (result.status !== 'paired' || !result.clientId) throw new Error('Missing pairing confirmation.');
      process.stdout.write(
        `Paired successfully (client: ${result.clientId}) and wrote MCP config to ${installed.configPath}\n`,
      );
      return;
    }
    throw new Error('Intra closed the connection before confirming pairing. Run intra-mcp pair again.');
  } finally {
    lines.close();
    socket.destroy();
  }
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
