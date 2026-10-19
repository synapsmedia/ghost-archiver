import { adminToken } from './admin-api.js';
import type { Fetcher } from './fetcher.js';
import { pagePath, type ArchivePath, type Site } from './site.js';

/**
 * Members-only and paid content (`--include-gated-content`). Anonymous
 * visitors get Ghost's teaser followed by a paywall box; the archive gets
 * the full text instead. The full HTML comes from the Admin API and the
 * teaser from the Content API. Both are reads; nothing on the site changes.
 */
export interface GatedEntry {
  id: string;
  /** Full HTML, from the Admin API. */
  full: string;
  /** The teaser anonymous visitors get, from the Content API ('' when the post has none). */
  teaser: string;
}

/** Marks where the full content ends, so the paywall box after it can be found. */
export const END_MARKER = 'ghost-archiver:full-content-end';

/** Every post and page that isn't public, by archive path. */
export async function readGatedContent(
  site: Site,
  fetcher: Fetcher,
  {
    adminApiKey,
    contentApiKey,
    contentApiUrl,
  }: { adminApiKey: string; contentApiKey?: string; contentApiUrl?: string },
): Promise<Map<ArchivePath, GatedEntry>> {
  const entries = new Map<ArchivePath, GatedEntry>();
  const contentBase = new URL(contentApiUrl ?? 'ghost/api/content/', site.url);
  if (!contentBase.pathname.endsWith('/')) contentBase.pathname += '/';

  for (const resource of ['posts', 'pages'] as const) {
    const full = await browse(fetcher, site.urlFor(`ghost/api/admin/${resource}/`), resource, {
      headers: { authorization: `Ghost ${adminToken(adminApiKey)}` },
      params: { formats: 'html' },
    });
    const teasers = contentApiKey
      ? await browse(fetcher, new URL(`${resource}/`, contentBase), resource, {
          params: { key: contentApiKey },
        })
      : [];
    const teaserById = new Map(teasers.map((item) => [item.id, item.html ?? '']));
    for (const item of full) {
      const url = item.url ? site.resolve(item.url, site.url) : null;
      if (!url || !site.isInternal(url)) continue;
      entries.set(pagePath(site.relPath(url)), {
        id: item.id,
        full: item.html ?? '',
        teaser: teaserById.get(item.id) ?? '',
      });
    }
  }
  return entries;
}

interface Item {
  id: string;
  url?: string;
  html?: string | null;
}

async function browse(
  fetcher: Fetcher,
  endpoint: URL,
  resource: 'posts' | 'pages',
  { headers = {}, params = {} }: { headers?: Record<string, string>; params?: Record<string, string> },
): Promise<Item[]> {
  const items: Item[] = [];
  for (let page = 1; ; page++) {
    const url = new URL(endpoint);
    url.searchParams.set('filter', 'visibility:-public');
    url.searchParams.set('fields', 'id,url,html');
    url.searchParams.set('limit', '100');
    url.searchParams.set('page', String(page));
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    const fetched = await fetcher.get(url, { headers });
    if (fetched.status !== 200) {
      await fetched.response.body?.cancel();
      const where = fetched.redirectTo ? ` (redirected to ${fetched.redirectTo.origin})` : '';
      throw new Error(`${endpoint.pathname} returned HTTP ${fetched.status}${where}`);
    }
    const body = (await fetched.response.json()) as Record<string, unknown> & {
      meta?: { pagination?: { next?: number | null } };
    };
    items.push(...((body[resource] as Item[]) ?? []));
    if (!body.meta?.pagination?.next) return items;
  }
}

/**
 * Puts the full content where the theme rendered the teaser, and marks its
 * end. Works on the raw HTML, because Ghost writes the teaser into the page
 * byte for byte. When the post has no teaser, Ghost's default paywall box
 * is the anchor instead. Returns null when neither can be found, so the
 * caller can keep the teaser rather than guess.
 */
export function insertFullContent(html: string, entry: GatedEntry): string | null {
  const marked = entry.full + `<!--${END_MARKER}-->`;
  if (entry.teaser) {
    const at = html.indexOf(entry.teaser);
    if (at === -1) return null;
    return html.slice(0, at) + marked + html.slice(at + entry.teaser.length);
  }
  const box = html.indexOf('<aside class="gh-post-upgrade-cta"');
  if (box === -1) return null;
  return html.slice(0, box) + marked + html.slice(box);
}
