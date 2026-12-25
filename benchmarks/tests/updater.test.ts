import { describe, expect, it } from 'vitest';
import {
  checkForAppUpdate,
  compareSemver,
  INTRA_RELEASES_LATEST_PAGE,
  isAllowedReleaseUrl,
  pickPlatformDownloadUrl,
} from '../../apps/browser/src/main/updater.ts';

describe('Intra in-app GitHub Release update checker', () => {
  it('compares semver strings including v-prefixes and prerelease suffixes', () => {
    expect(compareSemver('v0.1.1', '0.1.0')).toBe(1);
    expect(compareSemver('v0.10.0', 'v0.2.9')).toBe(1);
    expect(compareSemver('0.1.0', 'v0.1.0')).toBe(0);
    expect(compareSemver('0.1.0-beta.1', '0.1.0')).toBe(-1);
    expect(compareSemver('0.1.0', '0.1.0-beta.1')).toBe(1);
    expect(compareSemver('0.0.9', '0.1.0')).toBe(-1);
    expect(compareSemver('invalid', '0.1.0')).toBe(0);
  });

  it('matches platform/arch installers and rejects non-repo spoofed URLs', () => {
    const assets = [
      {
        name: 'Intra-0.2.0-mac-arm64.dmg',
        browser_download_url:
          'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.2.0/Intra-0.2.0-mac-arm64.dmg',
      },
      {
        name: 'Intra-0.2.0-mac-x64.dmg',
        browser_download_url:
          'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.2.0/Intra-0.2.0-mac-x64.dmg',
      },
      {
        name: 'Intra-0.2.0-win-x64-setup.exe',
        browser_download_url:
          'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.2.0/Intra-0.2.0-win-x64-setup.exe',
      },
      {
        name: 'evil-spoofed.exe',
        browser_download_url: 'https://evil.example/Intra-0.2.0-win-x64-setup.exe',
      },
    ];

    expect(pickPlatformDownloadUrl(assets, 'darwin', 'arm64')).toBe(
      'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.2.0/Intra-0.2.0-mac-arm64.dmg',
    );
    expect(pickPlatformDownloadUrl(assets, 'darwin', 'x64')).toBe(
      'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.2.0/Intra-0.2.0-mac-x64.dmg',
    );
    expect(pickPlatformDownloadUrl(assets, 'win32', 'x64')).toBe(
      'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.2.0/Intra-0.2.0-win-x64-setup.exe',
    );
    expect(isAllowedReleaseUrl('https://evil.example/Intra.dmg')).toBe(false);
    expect(
      isAllowedReleaseUrl('https://github.com/other-org/Intra/releases/download/v0.2.0/a.dmg'),
    ).toBe(false);
    expect(
      pickPlatformDownloadUrl(
        [{ name: 'bad.exe', browser_download_url: 'https://evil.example/bad.exe' }],
        'win32',
        'x64',
      ),
    ).toBe(INTRA_RELEASES_LATEST_PAGE);
  });

  it('handles update-available, up-to-date, HTTP 404, and network errors cleanly', async () => {
    const newer = await checkForAppUpdate({
      currentVersion: '0.1.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v0.1.2',
            html_url: 'https://github.com/Jasper-Jiang01/Intra/releases/tag/v0.1.2',
            body: 'Fixes Shadow DOM edge cases',
            assets: [
              {
                name: 'Intra-0.1.2-mac-arm64.dmg',
                browser_download_url:
                  'https://github.com/Jasper-Jiang01/Intra/releases/download/v0.1.2/Intra-0.1.2-mac-arm64.dmg',
              },
            ],
          }),
          { status: 200 },
        ),
    });
    expect(newer.status).toBe('update-available');
    expect(newer.latestVersion).toBe('0.1.2');
    expect(newer.downloadUrl).toContain('Intra-0.1.2-mac-arm64.dmg');

    const same = await checkForAppUpdate({
      currentVersion: '0.1.2',
      fetchImpl: async () => new Response(JSON.stringify({ tag_name: 'v0.1.2' }), { status: 200 }),
    });
    expect(same.status).toBe('up-to-date');

    const noRelease = await checkForAppUpdate({
      currentVersion: '0.1.0',
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });
    expect(noRelease.status).toBe('up-to-date');

    const offline = await checkForAppUpdate({
      currentVersion: '0.1.0',
      fetchImpl: async () => {
        throw new Error('network unreachable');
      },
    });
    expect(offline.status).toBe('error');
    expect(offline.error).toContain('network unreachable');
  });
});
