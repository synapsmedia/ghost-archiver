import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ReadableStream } from 'node:stream/web';
import { rewriteCss, type LocalizeAsset } from './css.js';
import type { Fetcher } from './fetcher.js';
import type { Logger } from './log.js';
import { rewriteMarkdown } from './markdown.js';
import { contentTypeFor, type Output } from './output.js';
import { Semaphore } from './queue.js';
import type { ArchivePath, Site } from './site.js';
import type { Uploads } from './uploads.js';

/** Where copies of files hosted elsewhere (CDNs, font services) are stored. */
export const EXTERNAL_DIR = '_archive/external/';

const ASSET_TIMEOUT_MS = 10 * 60_000;
const MAX_REDIRECTS = 5;

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
  'text/css': '.css',
  'text/javascript': '.js',
  'application/javascript': '.js',
  'font/woff2': '.woff2',
  'font/woff': '.woff',
  'font/ttf': '.ttf',
  'font/otf': '.otf',
  'application/font-woff': '.woff',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'application/pdf': '.pdf',
  'application/json': '.json',
};

export interface AssetStats {
  internal: number;
  external: number;
  /** Uploaded files (images, media, files) copied from the local content folder. */
  uploadsFromDisk: number;
  /** Uploaded files downloaded, because the content folder didn't have them (or there was none). */
  uploadsDownloaded: number;
  failed: number;
}

export interface AssetsOptions {
  localizeExternal: boolean;
  concurrency: number;
  log: Logger;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /** Called for every file a stylesheet refers to, with the stylesheet's URL. */
  onReference?: (target: URL, from: string) => void;
}

/**
 * Archives every file a page references (images, CSS, scripts, fonts,
 * media, downloads), once each. Files from the site keep their own path, so
 * old links to them keep working; the site's uploads go to `content/...`
 * even when linked on a CDN (see uploads.ts). Files from other hosts are
 * copied under `_archive/external/<host>/` when external localization is on.
 */
export class Assets {
  readonly stats: AssetStats = {
    internal: 0,
    external: 0,
    uploadsFromDisk: 0,
    uploadsDownloaded: 0,
    failed: 0,
  };
  private readonly known = new Map<string, Promise<ArchivePath | null>>();
  private readonly limit: Semaphore;

  constructor(
    private readonly site: Site,
    private readonly fetcher: Fetcher,
    private readonly output: Output,
    private readonly uploads: Uploads,
    private readonly options: AssetsOptions,
  ) {
    this.limit = new Semaphore(options.concurrency);
  }

  /** Archive path of the copy of `url`, or null when it isn't (or can't be) archived. */
  localize = (url: URL, { force = false }: { force?: boolean } = {}): Promise<ArchivePath | null> => {
    // The site's own uploads, wherever they're linked (its /content/ or a CDN):
    // always archived, at content/..., from the local content folder if it has them.
    const upload = this.uploads.archivePath(url);
    if (upload) {
      let pending = this.known.get(upload);
      if (!pending) {
        pending = this.archiveUpload(url, upload).catch((err: Error) => {
          this.fail(url, err.message);
          return null;
        });
        this.known.set(upload, pending);
      }
      return pending;
    }

    const internal = this.site.isInternal(url);
    if (internal && (this.site.shouldSkip(url) || this.site.relPath(url).endsWith('/'))) {
      return Promise.resolve(null);
    }
    if (!internal && !this.options.localizeExternal && !force) return Promise.resolve(null);

    const key = internal ? url.origin + url.pathname : url.href.split('#')[0]!;
    let pending = this.known.get(key);
    if (!pending) {
      pending = this.download(url, internal).catch((err: Error) => {
        this.fail(url, err.message);
        return null;
      });
      this.known.set(key, pending);
    }
    return pending;
  };

  private async download(url: URL, internal: boolean): Promise<ArchivePath | null> {
    const fetched = await this.limit.use(async () => {
      const response = await this.fetchFollowingRedirects(url);
      if (!response) return null;
      const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
      const archivePath = internal ? this.site.relPath(url) : externalPath(url, contentType);
      const kind = textKind(contentType, archivePath);
      if (kind) {
        return {
          archivePath,
          contentType,
          kind,
          text: await response.text(),
          base: new URL(response.url || url),
        };
      }
      await this.output.writeStream(
        archivePath,
        response.body as ReadableStream<Uint8Array>,
        contentType.split(';')[0]!.trim(),
      );
      return { archivePath, contentType };
    });
    if (!fetched) return null;

    if ('text' in fetched && fetched.text !== undefined) {
      // Rewritten outside the download slot: the files it refers to need
      // slots too, and holding one here could deadlock the pool.
      const from = this.site.toPublic(fetched.base);
      const localize: LocalizeAsset = (target) => {
        this.options.onReference?.(target, from.href);
        return this.localize(target);
      };
      const rewritten =
        fetched.kind === 'css'
          ? await rewriteCss(
              fetched.text,
              fetched.base,
              fetched.archivePath,
              (href, base) => this.site.resolve(href, base),
              localize,
            )
          : await rewriteMarkdown(fetched.text, from, this.site, localize);
      await this.output.write(fetched.archivePath, rewritten, fetched.contentType.split(';')[0]!.trim());
    }
    if (internal) this.stats.internal++;
    else this.stats.external++;
    return fetched.archivePath;
  }

  private async archiveUpload(url: URL, archivePath: ArchivePath): Promise<ArchivePath | null> {
    return this.limit.use(async () => {
      const local = await this.uploads.localFile(archivePath);
      if (local) {
        await this.output.copyFile(local, archivePath, contentTypeFor(local));
        this.stats.uploadsFromDisk++;
        return archivePath;
      }
      const response = await this.fetchFollowingRedirects(url);
      if (!response) return null;
      const contentType = response.headers.get('content-type') ?? contentTypeFor(archivePath);
      await this.output.writeStream(
        archivePath,
        response.body as ReadableStream<Uint8Array>,
        contentType.split(';')[0]!.trim(),
      );
      this.stats.uploadsDownloaded++;
      return archivePath;
    });
  }

  /**
   * Redirects from the site are followed by hand: Ghost's storage adapters
   * often 301 `/content/images/...` to a CDN. The file is still stored at the
   * site path it was linked as.
   */
  private async fetchFollowingRedirects(url: URL): Promise<Response | null> {
    let current = url;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      const fetched = await this.fetcher.get(current, { timeoutMs: ASSET_TIMEOUT_MS });
      if (fetched.redirectTo) {
        current = fetched.redirectTo;
        continue;
      }
      if (fetched.status !== 200) {
        await fetched.response.body?.cancel();
        this.fail(url, `HTTP ${fetched.status}`);
        return null;
      }
      return fetched.response;
    }
    this.fail(url, 'too many redirects');
    return null;
  }

  private fail(url: URL, reason: string): void {
    this.stats.failed++;
    this.options.warn('asset not archived', { url: url.href, reason });
  }
}

/** Files whose references are rewritten: stylesheets, and Ghost's Markdown copies of posts. */
function textKind(contentType: string, archivePath: string): 'css' | 'markdown' | null {
  if (contentType.startsWith('text/css') || archivePath.endsWith('.css')) return 'css';
  if (contentType.startsWith('text/markdown') || archivePath.endsWith('.md')) return 'markdown';
  return null;
}

/** `_archive/external/<host>/<path>`, with a short hash of the query string when there is one. */
export function externalPath(url: URL, contentType: string): ArchivePath {
  const host = url.port ? `${url.hostname}_${url.port}` : url.hostname;
  let pathname = url.pathname.endsWith('/') ? url.pathname + 'index' : url.pathname;
  let ext = path.posix.extname(pathname);
  if (!ext) {
    ext = EXTENSIONS[contentType.split(';')[0]!.trim().toLowerCase()] ?? '';
    pathname += ext;
  }
  if (url.search) {
    const hash = createHash('sha256').update(url.search).digest('hex').slice(0, 8);
    pathname = pathname.slice(0, pathname.length - ext.length) + '-' + hash + ext;
  }
  return EXTERNAL_DIR + host + pathname;
}
