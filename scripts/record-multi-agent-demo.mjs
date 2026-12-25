import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const browserDir = path.join(rootDir, 'apps/browser');
const outMainJs = path.join(browserDir, 'out/main/index.js');
const encoderSwift = path.join(__dirname, 'encode-demo-media.swift');
const mp4Out = path.join(rootDir, 'docs/demo-multi-agent.mp4');
const gifOut = path.join(rootDir, 'docs/demo-multi-agent.gif');

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

const previewDir = readArg('--preview-dir');
const delayMs = readArg('--delay-ms') ?? '1400';
const gifWidth = readArg('--gif-width') ?? '960';
const gifHeight = readArg('--gif-height') ?? '600';

if (!existsSync(outMainJs)) {
  console.error('apps/browser/out/main/index.js not found. Run `pnpm build` first.');
  process.exit(1);
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'intra-demo-rec-'));
const userDataDir = path.join(tmpRoot, 'userData');
const framesDir = path.join(tmpRoot, 'frames');

function formatSize(filePath) {
  const bytes = statSync(filePath).size;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

try {
  console.log(`Recording multi-agent demo into temp dir: ${tmpRoot}`);
  await new Promise((resolve, reject) => {
    const child = spawn(
      'pnpm',
      ['--filter', '@intra/browser', 'exec', 'electron', 'out/main/index.js'],
      {
        cwd: rootDir,
        stdio: 'inherit',
        env: {
          ...process.env,
          INTRA_USER_DATA_DIR: userDataDir,
          INTRA_AUTO_DEMO: 'multi-agent',
          INTRA_AUTO_DEMO_DELAY_MS: delayMs,
          INTRA_RECORD_FRAMES_DIR: framesDir,
        },
      },
    );
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Electron demo recorder exited with code ${code}`));
    });
  });

  const manifestPath = path.join(framesDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Recording completed without producing manifest.json');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  console.log(
    `Captured ${manifest.frameCount} frames (finalStatus=${manifest.finalStatus}, finalActor=${manifest.finalActor}, goal=${manifest.finalGoal})`,
  );

  const swiftArgs = [
    encoderSwift,
    '--frames-dir',
    framesDir,
    '--mp4',
    mp4Out,
    '--gif',
    gifOut,
    '--gif-width',
    gifWidth,
    '--gif-height',
    gifHeight,
  ];
  if (previewDir) {
    swiftArgs.push('--preview-dir', previewDir);
  }

  console.log('Encoding MP4 and GIF with macOS native AVFoundation/ImageIO...');
  const enc = spawnSync('swift', swiftArgs, { stdio: 'inherit' });
  if (enc.status !== 0) {
    throw new Error(`Swift media encoder failed with exit code ${enc.status}`);
  }

  console.log(`✓ Generated ${mp4Out} (${formatSize(mp4Out)})`);
  console.log(`✓ Generated ${gifOut} (${formatSize(gifOut)})`);
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}
