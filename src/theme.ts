import path from 'node:path';
import { unzipSync } from 'fflate';
import { adminGet } from './admin-api.js';
import type { Fetcher } from './fetcher.js';
import type { ArchivePath, Site } from './site.js';

/** Ghost serves a theme's `assets/` folder at `/assets/`. */
const ASSETS = 'assets/';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

export interface ThemeFile {
  archivePath: ArchivePath;
  data: Uint8Array;
}

/**
 * Every file in the active theme's `assets/` folder, from the theme's own
 * zip (Admin API). The crawl only finds files a page links to; theme scripts
 * also load others (fonts, icons, JSON, script chunks), and those need to be
 * in the archive too.
 */
export async function readThemeAssets(
  site: Site,
  fetcher: Fetcher,
  adminApiKey: string,
): Promise<{ name: string; files: ThemeFile[] }> {
  const active = await adminGet(site, fetcher, adminApiKey, 'themes/active/');
  const name = ((await active.response.json()) as { themes?: { name?: string }[] }).themes?.[0]?.name;
  if (!name) throw new Error('Ghost did not say which theme is active');

  const download = await adminGet(
    site,
    fetcher,
    adminApiKey,
    `themes/${encodeURIComponent(name)}/download/`,
    {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    },
  );
  const zip = new Uint8Array(await download.response.arrayBuffer());
  return { name, files: assetsFromZip(zip) };
}

/** The `assets/` files of a theme zip, whether the zip has a top-level folder or not. */
export function assetsFromZip(zip: Uint8Array): ThemeFile[] {
  // First pass reads names only, to find the theme root (where package.json is).
  const names: string[] = [];
  unzipSync(zip, {
    filter: (file) => {
      names.push(file.name);
      return false;
    },
  });
  const manifests = names.filter((name) => path.posix.basename(name) === 'package.json');
  const root = manifests.sort((a, b) => a.length - b.length)[0];
  const prefix = root ? path.posix.dirname(root).replace(/^\.$/, '') : '';
  const assetsDir = (prefix ? prefix + '/' : '') + ASSETS;

  let total = 0;
  const extracted = unzipSync(zip, {
    filter: (file) => {
      if (!file.name.startsWith(assetsDir) || file.name.endsWith('/') || !isSafe(file.name)) return false;
      if (file.originalSize > MAX_FILE_BYTES || total + file.originalSize > MAX_TOTAL_BYTES) return false;
      total += file.originalSize;
      return true;
    },
  });
  return Object.entries(extracted).map(([name, data]) => ({
    archivePath: ASSETS + name.slice(assetsDir.length).split('/').map(encodeURIComponent).join('/'),
    data,
  }));
}

/** No parent-directory hops, absolute paths, hidden files or dependency folders. */
function isSafe(name: string): boolean {
  const segments = name.split('/');
  return (
    !name.startsWith('/') &&
    !name.includes('\\') &&
    segments.every((segment) => segment !== '..' && !segment.startsWith('.') && segment !== 'node_modules')
  );
}
