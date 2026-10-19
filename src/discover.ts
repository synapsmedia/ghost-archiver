import * as cheerio from 'cheerio';
import type { Fetcher } from './fetcher.js';
import type { Logger } from './log.js';
import type { Site } from './site.js';

export interface Sitemaps {
  /** Every sitemap file, to archive as-is. */
  files: URL[];
  /** Every page URL they list. */
  pages: URL[];
  /** Posts and pages only, from Ghost's `sitemap-posts.xml` and `sitemap-pages.xml`. */
  entries: URL[];
}

/** Reads Ghost's sitemap index and the sitemaps it lists. */
export async function readSitemaps(site: Site, fetcher: Fetcher, log: Logger): Promise<Sitemaps> {
  const result: Sitemaps = { files: [], pages: [], entries: [] };
  const index = site.urlFor('sitemap.xml');
  const xml = await fetchText(index, fetcher);
  if (xml === null) {
    log.warn('no sitemap.xml; relying on links only');
    return result;
  }
  result.files.push(index);

  const $ = cheerio.load(xml, { xml: true });
  const children = $('sitemap > loc')
    .map((_, el) => $(el).text().trim())
    .get();
  const documents: { xml: string; entries: boolean }[] = children.length ? [] : [{ xml, entries: false }];
  for (const loc of children) {
    const url = site.resolve(loc, index);
    if (!url) continue;
    const child = await fetchText(url, fetcher);
    if (child === null) {
      log.warn('sitemap not readable', { url: url.href });
      continue;
    }
    result.files.push(url);
    documents.push({ xml: child, entries: /sitemap-(posts|pages)\.xml$/.test(url.pathname) });
  }
  for (const doc of documents) {
    const $doc = cheerio.load(doc.xml, { xml: true });
    $doc('url > loc').each((_, el) => {
      const url = site.resolve($doc(el).text().trim(), index);
      if (!url || !site.isInternal(url)) return;
      result.pages.push(url);
      if (doc.entries) result.entries.push(url);
    });
  }
  // Ghost's sitemaps reference an XSL stylesheet for browsers.
  const xsl = /<\?xml-stylesheet[^>]*href="([^"]+)"/.exec(xml)?.[1];
  const xslUrl = xsl ? site.resolve(xsl, index) : null;
  if (xslUrl && site.isInternal(xslUrl)) result.files.push(xslUrl);
  return result;
}

export type ContentResource = 'posts' | 'pages' | 'tags' | 'authors';

/** Public URLs of everything Ghost's Content API says should exist, by resource. */
export type ExpectedContent = Record<ContentResource, URL[]>;

/**
 * Lists every post, page, tag and author through the Content API, so the
 * archive can be checked for completeness. Tags and authors without posts
 * have no page in Ghost and are left out.
 */
export async function readContentApi(
  site: Site,
  fetcher: Fetcher,
  { key, apiUrl }: { key: string; apiUrl?: string },
): Promise<ExpectedContent> {
  const base = new URL(apiUrl ?? 'ghost/api/content/', site.url);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const expected: ExpectedContent = { posts: [], pages: [], tags: [], authors: [] };

  for (const resource of Object.keys(expected) as ContentResource[]) {
    const counted = resource === 'tags' || resource === 'authors';
    for (let page = 1; ; page++) {
      const url = new URL(`${resource}/`, base);
      url.searchParams.set('key', key);
      url.searchParams.set('limit', '100');
      url.searchParams.set('page', String(page));
      // `fields` would drop the post counts, so it's only used where there are none.
      if (counted) url.searchParams.set('include', 'count.posts');
      else url.searchParams.set('fields', 'url');
      if (resource === 'tags') url.searchParams.set('filter', 'visibility:public');

      const fetched = await fetcher.get(url);
      if (fetched.status !== 200) {
        await fetched.response.body?.cancel();
        throw new Error(`Content API ${resource} returned HTTP ${fetched.status}`);
      }
      const body = (await fetched.response.json()) as {
        [key: string]: unknown;
        meta?: { pagination?: { next: number | null } };
      };
      const items = (body[resource] as { url?: string; count?: { posts?: number } }[]) ?? [];
      for (const item of items) {
        if (!item.url || (counted && !item.count?.posts)) continue;
        const itemUrl = site.resolve(item.url, site.url);
        if (itemUrl && site.isInternal(itemUrl)) expected[resource].push(itemUrl);
      }
      if (!body.meta?.pagination?.next) break;
    }
  }
  return expected;
}

async function fetchText(url: URL, fetcher: Fetcher): Promise<string | null> {
  const fetched = await fetcher.get(url);
  if (fetched.status !== 200) {
    await fetched.response.body?.cancel();
    return null;
  }
  return fetched.response.text();
}
