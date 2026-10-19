import type { ContentResource } from './discover.js';
import type { Injection } from './inject.js';
import type { Output } from './output.js';
import type { Redirect } from './redirects.js';

export const MANIFEST_PATH = '_archive/manifest.json';
/** Bumped when the archive layout or this manifest changes incompatibly. */
export const FORMAT_VERSION = 1;

export interface Warning {
  message: string;
  [field: string]: unknown;
}

export interface Completeness {
  /** What the expected content was taken from. */
  source: 'content-api' | 'sitemap';
  expected: number;
  archived: number;
  /** Public URLs that should exist but weren't archived, by resource. */
  missing: Partial<Record<ContentResource | 'pages-in-sitemap', string[]>>;
}

export interface Stats {
  pages: number;
  redirects: number;
  missingPages: number;
  failedPages: number;
  assets: number;
  externalAssets: number;
  failedAssets: number;
  searchPages: number;
  /** Gated posts and pages archived with their full content. */
  fullContent: number;
  /** Files from the theme's `assets/` folder that no page linked to. */
  themeFiles: number;
  /** Uploaded images, media and files in the archive (at `content/...`). */
  uploads: number;
  /** Of those, copied from `--content-dir` rather than downloaded. */
  uploadsFromContentDir: number;
  /** Comments and replies saved for read-only replay. */
  comments: number;
  files: number;
  bytes: number;
  durationMs: number;
}

export interface Manifest {
  format: number;
  generator: { name: 'ghost-archiver'; version: string };
  createdAt: string;
  /** The site that was archived. */
  site: { url: string; title?: string; ghostVersion?: string };
  /** Where the archive is served; its absolute URLs point here. */
  archiveUrl: string;
  options: {
    localizeExternalAssets: boolean;
    comments: boolean;
    includeGatedContent: boolean;
    injection?: Injection;
  };
  stats: Stats;
  completeness: Completeness;
  redirects: { converted: number; unconverted: Redirect[] };
  warnings: Warning[];
  files: { path: string; size: number; sha256: string; contentType: string }[];
}

/** Writes the manifest, with a checksum of every file in the archive. */
export async function writeManifest(
  output: Output,
  manifest: Omit<Manifest, 'files'>,
  /** Checksums still valid from an earlier manifest, so unchanged files aren't read again. */
  known: Map<string, string> = new Map(),
): Promise<Manifest> {
  const files: Manifest['files'] = [];
  for (const file of [...output.files.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    if (file.path === MANIFEST_PATH) continue;
    files.push({ ...file, sha256: known.get(file.path) ?? (await output.sha256(file.path)) });
  }
  const full: Manifest = { ...manifest, files };
  await output.write(MANIFEST_PATH, JSON.stringify(full, null, 2) + '\n', 'application/json');
  return full;
}
