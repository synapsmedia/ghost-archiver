import path from 'node:path';

/**
 * Paths under the site that are never archived: Ghost Admin, the members
 * API, draft previews, AMP copies, `/edit/` shortcuts into Admin, newsletter
 * web versions, unsubscribe pages and click-tracking redirects.
 */
const SKIPPED_PREFIXES = [
  'ghost/',
  'members/',
  'p/',
  'email/',
  'unsubscribe/',
  'r/',
  'webmentions/',
  '.ghost/',
];
const SKIPPED_SUFFIXES = ['/amp/', '/edit/'];

/**
 * Where a URL lives in the archive, as a URL path relative to the archive
 * root, still percent-encoded: `''` for the home page, `about/` for a page,
 * `content/images/a.jpg` for a file. Everything inside the archiver works
 * in this space; it only turns into a filesystem path when written.
 */
export type ArchivePath = string;

/**
 * The public site (its canonical URL, which may include a subdirectory) and
 * the upstream Ghost the archiver actually talks to. They differ when a
 * host archives a copy of the site running somewhere private.
 */
export class Site {
  readonly url: URL;
  readonly upstream: URL;
  /** `/` or, for a subdirectory install, `/blog/`. */
  readonly basePath: string;

  constructor(siteUrl: URL, ghostUrl: URL) {
    this.url = withTrailingSlash(siteUrl);
    this.upstream = new URL(ghostUrl.origin + this.url.pathname);
    this.basePath = this.url.pathname;
  }

  /** Resolve an href found in a document. Returns null for links that can't be fetched. */
  resolve(href: string, base: URL): URL | null {
    const trimmed = href.trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      /^(data|mailto|tel|javascript|blob|about|sms):/i.test(trimmed)
    ) {
      return null;
    }
    let url: URL;
    try {
      url = new URL(trimmed, base);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return this.toPublic(url);
  }

  /** On the site (public origin over either protocol, or upstream) and inside its base path. */
  isInternal(url: URL): boolean {
    const sameOrigin = url.origin === this.upstream.origin || this.isPublicHost(url);
    return sameOrigin && (url.pathname + '/').startsWith(this.basePath);
  }

  /** What a rewritten reference to a file keeps: the fragment, and for the site's own files the query string (Ghost's `?v=` cache busters). */
  hrefSuffix(url: URL): string {
    return (this.isInternal(url) ? url.search : '') + url.hash;
  }

  toPublic(url: URL): URL {
    if (url.origin === this.url.origin) return url;
    if (url.origin === this.upstream.origin || this.isPublicHost(url))
      return withOrigin(url, this.url.origin);
    return url;
  }

  /** `http://` links to an `https://` site (old content often has them) are the same site. */
  private isPublicHost(url: URL): boolean {
    return url.host === this.url.host && (url.protocol === 'http:' || url.protocol === 'https:');
  }

  toUpstream(url: URL): URL {
    if (url.origin !== this.url.origin && !this.isPublicHost(url)) return url;
    return withOrigin(url, this.upstream.origin);
  }

  /** Path below the base path, e.g. `about/`; `''` for the home page. */
  relPath(url: URL): ArchivePath {
    const pathname = url.pathname === this.basePath.slice(0, -1) ? this.basePath : url.pathname;
    return pathname.slice(this.basePath.length);
  }

  /** Public URL of an archive path. */
  urlFor(archivePath: ArchivePath): URL {
    return new URL(archivePath, this.url);
  }

  shouldSkip(url: URL): boolean {
    if (!this.isInternal(url)) return false;
    const rel = this.relPath(url);
    if (SKIPPED_PREFIXES.some((prefix) => rel.startsWith(prefix) || rel === prefix.slice(0, -1))) return true;
    const withSlash = '/' + (rel.endsWith('/') ? rel : rel + '/');
    return SKIPPED_SUFFIXES.some((suffix) => withSlash.endsWith(suffix));
  }
}

/**
 * Ghost slugs never contain a dot, so a path segment with an extension is a
 * file (an image, `/rss.xml`, `/content/files/report.pdf`), not a page.
 */
export function looksLikeFile(archivePath: ArchivePath): boolean {
  const last = archivePath.split('/').pop() ?? '';
  return path.posix.extname(last) !== '';
}

/** Canonical archive path of a page: always ends in `/` (or is `''`). */
export function pagePath(rel: ArchivePath): ArchivePath {
  if (rel === '' || rel.endsWith('/')) return rel;
  return rel + '/';
}

/** File that stores an archive path: pages become `<dir>/index.html`. */
export function filePathFor(archivePath: ArchivePath): ArchivePath {
  if (archivePath === '' || archivePath.endsWith('/')) return archivePath + 'index.html';
  return archivePath;
}

/**
 * Relative href from the document at `from` to `to`, both archive paths.
 * Page targets keep their trailing slash, so clean URLs survive.
 */
export function relativeHref(from: ArchivePath, to: ArchivePath): string {
  const fromDir = from === '' || from.endsWith('/') ? from : path.posix.dirname(from) + '/';
  const rel = path.posix.relative('/' + fromDir, '/' + to);
  if (to === '' || to.endsWith('/')) return rel ? rel + '/' : './';
  return rel;
}

/** Same path, query and fragment on another origin. (The `host` setter would keep the old port.) */
function withOrigin(url: URL, origin: string): URL {
  return new URL(url.pathname + url.search + url.hash, origin);
}

function withTrailingSlash(url: URL): URL {
  const copy = new URL(url.href);
  copy.search = '';
  copy.hash = '';
  if (!copy.pathname.endsWith('/')) copy.pathname += '/';
  return copy;
}
