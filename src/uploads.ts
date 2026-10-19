import fs from 'node:fs/promises';
import path from 'node:path';
import type { ArchivePath, Site } from './site.js';

/** The folders of Ghost's content folder that hold uploaded files, served at `/content/<dir>/`. */
export const UPLOAD_DIRS = ['images', 'media', 'files'];

/**
 * Ghost's uploaded files (images, media, files). They're archived at
 * `content/<dir>/...`, where a regular Ghost site serves them, wherever the
 * pages link them: the site's own `/content/` or a CDN (`contentUrl`). When
 * there's a local copy of the content folder (`contentDir`), files are
 * copied from it; only the ones it doesn't have (e.g. resized images Ghost
 * never stored) are downloaded.
 */
export class Uploads {
  /** URL prefixes that end in `/` and are followed by `images/`, `media/` or `files/`. */
  private readonly bases: string[];

  constructor(
    site: Site,
    private readonly options: { contentUrl?: URL; contentDir?: string } = {},
  ) {
    const bases = [site.urlFor('content/').href];
    if (options.contentUrl) {
      const href = options.contentUrl.origin + options.contentUrl.pathname;
      bases.push(href.endsWith('/') ? href : href + '/');
    }
    this.bases = [...new Set(bases)];
  }

  /** `content/images/2026/10/a.jpg` for the URL of an uploaded file, else null. */
  archivePath(url: URL): ArchivePath | null {
    const href = url.origin + url.pathname;
    for (const base of this.bases) {
      if (!href.startsWith(base)) continue;
      const rest = href.slice(base.length);
      const [dir, ...more] = rest.split('/');
      if (UPLOAD_DIRS.includes(dir!) && more.length > 0 && !rest.endsWith('/')) return `content/${rest}`;
    }
    return null;
  }

  /** The local file for an upload's archive path, when the content folder has it. */
  async localFile(archivePath: ArchivePath): Promise<string | null> {
    if (!this.options.contentDir) return null;
    const segments = archivePath
      .replace(/^content\//, '')
      .split('/')
      .map(decodeSegment);
    if (segments.some((s) => s === null || s === '' || s === '.' || s === '..' || /[\\\0]/.test(s)))
      return null;
    const file = path.join(this.options.contentDir, ...(segments as string[]));
    const stat = await fs.stat(file).catch(() => null);
    return stat?.isFile() ? file : null;
  }

  /** Every file in the content folder's upload folders, for `--include-all-uploads`. */
  async *all(): AsyncGenerator<{ archivePath: ArchivePath; file: string }> {
    const { contentDir } = this.options;
    if (!contentDir) return;
    for (const dir of UPLOAD_DIRS) {
      const root = path.join(contentDir, dir);
      const entries = await fs.readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const file = path.join(entry.parentPath, entry.name);
        const rel = path.relative(contentDir, file).split(path.sep);
        if (rel.some((segment) => segment.startsWith('.'))) continue;
        yield { archivePath: 'content/' + rel.map(encodeURIComponent).join('/'), file };
      }
    }
  }
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}
