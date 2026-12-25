import type { AppUpdateCheckResult } from '../shared/ipc-types.ts';

export const INTRA_GITHUB_REPO = 'Jasper-Jiang01/Intra';
export const INTRA_RELEASES_LATEST_API = `https://api.github.com/repos/${INTRA_GITHUB_REPO}/releases/latest`;
export const INTRA_RELEASES_LATEST_PAGE = `https://github.com/${INTRA_GITHUB_REPO}/releases/latest`;

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubLatestReleasePayload {
  tag_name?: string;
  html_url?: string;
  body?: string;
  assets?: GitHubReleaseAsset[];
}

function parseSemver(raw: string): { core: [number, number, number]; prerelease: string } | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ?? '',
  };
}

/**
 * Compares two semver strings (with optional leading `v`).
 * Returns `1` when `a > b`, `-1` when `a < b`, `0` when equal or unparseable.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i]! > pb.core[i]!) return 1;
    if (pa.core[i]! < pb.core[i]!) return -1;
  }

  // Stable release ranks higher than prerelease of the same core version
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

/**
 * Strictly restricts external download/release links to this repository on GitHub.
 */
export function isAllowedReleaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'github.com' &&
      parsed.pathname.toLowerCase().startsWith(`/${INTRA_GITHUB_REPO.toLowerCase()}/`)
    );
  } catch {
    return false;
  }
}

export function pickPlatformDownloadUrl(
  assets: GitHubReleaseAsset[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  fallbackUrl?: string,
): string {
  const lower = assets.map((a) => ({
    name: a.name.toLowerCase(),
    url: a.browser_download_url,
  }));

  const pick = (predicate: (name: string) => boolean): string | null => {
    const found = lower.find((a) => predicate(a.name) && isAllowedReleaseUrl(a.url));
    return found ? found.url : null;
  };

  let matched: string | null = null;
  if (platform === 'darwin') {
    const archToken = arch === 'arm64' ? 'arm64' : 'x64';
    matched =
      pick((n) => n.endsWith('.dmg') && n.includes(archToken)) ??
      pick((n) => n.endsWith('.dmg'));
  } else if (platform === 'win32') {
    matched =
      pick((n) => n.endsWith('.exe')) ??
      pick((n) => n.endsWith('.zip') && n.includes('win'));
  }

  if (matched) return matched;
  if (fallbackUrl && isAllowedReleaseUrl(fallbackUrl)) return fallbackUrl;
  return INTRA_RELEASES_LATEST_PAGE;
}

export async function checkForAppUpdate(options: {
  currentVersion: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchImpl?: typeof fetch;
}): Promise<AppUpdateCheckResult> {
  const checkedAt = new Date().toISOString();
  const normalizedCurrent = options.currentVersion.trim().replace(/^v/i, '') || '0.0.0';
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);

  try {
    const resp = await fetchFn(INTRA_RELEASES_LATEST_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Intra-Browser/${normalizedCurrent}`,
      },
      signal: controller.signal,
    });

    if (resp.status === 404) {
      return {
        status: 'up-to-date',
        currentVersion: normalizedCurrent,
        latestVersion: normalizedCurrent,
        releaseUrl: INTRA_RELEASES_LATEST_PAGE,
        downloadUrl: INTRA_RELEASES_LATEST_PAGE,
        checkedAt,
      };
    }

    if (!resp.ok) {
      return {
        status: 'error',
        currentVersion: normalizedCurrent,
        releaseUrl: INTRA_RELEASES_LATEST_PAGE,
        downloadUrl: INTRA_RELEASES_LATEST_PAGE,
        checkedAt,
        error: `HTTP ${resp.status}`,
      };
    }

    const data = (await resp.json()) as GitHubLatestReleasePayload;
    const latestVersion = (data.tag_name ?? '').trim().replace(/^v/i, '');
    const releaseUrl =
      data.html_url && isAllowedReleaseUrl(data.html_url)
        ? data.html_url
        : INTRA_RELEASES_LATEST_PAGE;
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const downloadUrl = pickPlatformDownloadUrl(
      assets,
      options.platform ?? process.platform,
      options.arch ?? process.arch,
      releaseUrl,
    );

    if (!latestVersion || compareSemver(latestVersion, normalizedCurrent) <= 0) {
      return {
        status: 'up-to-date',
        currentVersion: normalizedCurrent,
        latestVersion: latestVersion || normalizedCurrent,
        releaseUrl,
        downloadUrl,
        checkedAt,
      };
    }

    return {
      status: 'update-available',
      currentVersion: normalizedCurrent,
      latestVersion,
      releaseUrl,
      downloadUrl,
      releaseNotes: typeof data.body === 'string' ? data.body.trim().slice(0, 600) : undefined,
      checkedAt,
    };
  } catch (err) {
    return {
      status: 'error',
      currentVersion: normalizedCurrent,
      releaseUrl: INTRA_RELEASES_LATEST_PAGE,
      downloadUrl: INTRA_RELEASES_LATEST_PAGE,
      checkedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
