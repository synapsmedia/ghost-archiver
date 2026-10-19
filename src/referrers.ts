import { looksLikeFile, pagePath, type Site } from './site.js';

/** Enough to find and fix a broken link without bloating the manifest. */
const MAX_PER_URL = 10;

/**
 * Remembers which pages (or stylesheets) refer to each URL, so a warning
 * about a missing page or file can say where the broken link is.
 */
export class Referrers {
  private readonly found = new Map<string, Set<string>>();

  constructor(private readonly site: Site) {}

  add(target: URL, from: string): void {
    const key = this.key(target);
    let sources = this.found.get(key);
    if (!sources) {
      sources = new Set();
      this.found.set(key, sources);
    }
    if (sources.size < MAX_PER_URL) sources.add(from);
  }

  get(url: string): string[] {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return [];
    }
    return [...(this.found.get(this.key(parsed)) ?? [])];
  }

  /** Same normalization the crawler uses: pages by their canonical path, files without query or fragment. */
  private key(url: URL): string {
    if (!this.site.isInternal(url)) return url.href.split('#')[0]!;
    const rel = this.site.relPath(url);
    return this.site.urlFor(looksLikeFile(rel) ? rel : pagePath(rel)).href;
  }
}
