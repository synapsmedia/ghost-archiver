import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateIndexes } from '@synapsmedia/ghost-pagefind-indexer';
import type { Fetcher } from './fetcher.js';
import type { GatedEntry } from './gated.js';
import { contentTypeFor, type Output } from './output.js';
import { pagePath, type ArchivePath, type Site } from './site.js';

/** The module every page with a search button loads. */
export const SEARCH_SCRIPT_PATH = '_archive/search.js';
/** The search dialog and, under `index/`, the search index. */
export const SEARCH_DIR = '_archive/search/';
const INDEX_DIR = `${SEARCH_DIR}index/`;

/** What the dialog loads, from the `dist` folder of `@synapsmedia/search`. */
const DIALOG_FILES = ['start.js', 'search.js', 'adapters/pagefind.js'];
const DIALOG_FOLDERS = ['chunks', 'locales'];

export interface SearchOptions {
  /** Where the Content API is, ending in `/ghost/api/content/`. */
  contentApiUrl: URL;
  contentApiKey: string;
  /** Whether a page of the site is in the archive. What isn't, stays out of search. */
  isArchived: (page: ArchivePath) => boolean;
  /** Posts and pages archived with their full content instead of the teaser, which search then covers too. */
  fullContent: Map<ArchivePath, GatedEntry>;
  /** Archive path of the copy of an image, or null when there is none. */
  localizeImage: (url: URL, page: URL) => Promise<ArchivePath | null>;
}

/** The parts of the Content API's answers that are changed here. */
interface Item {
  url?: string;
  html?: string | null;
  visibility?: string;
  feature_image?: string | null;
  profile_image?: string | null;
}
interface Answer {
  posts?: Item[];
  pages?: Item[];
  tags?: Item[];
  authors?: Item[];
  settings?: { locale?: string | null };
}

/**
 * Site search without a server: a Pagefind index of the site's posts, pages,
 * tags and authors, and the dialog that searches it (`@synapsmedia/search`).
 *
 * The index is built from the Content API, with its answers changed to match
 * the archive: addresses are relative to the archive's root, so search works
 * wherever the archive is served, and images are the archived copies.
 */
export async function buildSearch(
  site: Site,
  fetcher: Fetcher,
  output: Output,
  options: SearchOptions,
): Promise<{ pages: number }> {
  let pages = 0;
  let locale = 'en';

  const adapt = async (item: Item, isEntry: boolean): Promise<void> => {
    const url = item.url ? site.resolve(item.url, site.url) : null;
    // Lists of ids have no URL. The indexer leaves out what has an empty one.
    if (!url) return;
    const internal = site.isInternal(url);
    const page = internal ? pagePath(site.relPath(url)) : '';
    if (internal && !options.isArchived(page)) {
      item.url = '';
      return;
    }
    item.url = internal ? page || './' : url.href;
    if (isEntry) {
      pages++;
      const full = internal ? options.fullContent.get(page) : undefined;
      if (full) {
        item.html = full.full;
        item.visibility = 'public'; // no members-only badge: everyone can read it here
      }
    }
    for (const field of ['feature_image', 'profile_image'] as const) {
      const image = item[field] ? site.resolve(item[field], site.url) : null;
      if (!image) continue;
      const archived = await options.localizeImage(image, url);
      item[field] = archived ?? (site.isInternal(image) ? null : image.href);
    }
  };

  const { manifest } = await updateIndexes({
    // The indexer adds this path itself.
    url: options.contentApiUrl.href.replace(/\/ghost\/api\/content\/$/, ''),
    key: options.contentApiKey,
    fetch: async (address) => {
      const { status, response } = await fetcher.get(new URL(address));
      if (status !== 200) {
        await response.body?.cancel();
        return { ok: false, status, json: () => Promise.resolve({}) };
      }
      const answer = (await response.json()) as Answer;
      if (answer.settings?.locale) locale = answer.settings.locale;
      const { posts = [], pages: ghostPages = [], tags = [], authors = [] } = answer;
      await Promise.all([
        ...[...posts, ...ghostPages].map((item) => adapt(item, true)),
        ...[...tags, ...authors].map((item) => adapt(item, false)),
      ]);
      return { ok: true, status, json: () => Promise.resolve(answer) };
    },
    write: async (folder, files) => {
      for (const file of files) {
        await output.write(
          `${INDEX_DIR}${folder}/${file.path}`,
          Buffer.from(file.content),
          contentTypeFor(file.path),
        );
      }
    },
  });
  await output.write(`${INDEX_DIR}indexes.json`, JSON.stringify(manifest), 'application/json');
  await copyDialog(output);
  await output.write(SEARCH_SCRIPT_PATH, searchScript(locale), 'text/javascript');
  return { pages };
}

/** Copied into the archive rather than loaded from a CDN, so it keeps working for as long as the archive does. */
async function copyDialog(output: Output): Promise<void> {
  const dist = path.dirname(fileURLToPath(import.meta.resolve('@synapsmedia/search')));
  const files = [...DIALOG_FILES];
  for (const folder of DIALOG_FOLDERS) {
    for (const name of await fs.readdir(path.join(dist, folder))) files.push(`${folder}/${name}`);
  }
  for (const file of files) {
    await output.copyFile(path.join(dist, file), SEARCH_DIR + file, contentTypeFor(file));
  }
  await output.copyFile(path.join(dist, '../LICENSE'), `${SEARCH_DIR}LICENSE.txt`, 'text/plain');
}

/**
 * Starts the dialog, which opens from Ghost's own search buttons
 * (`[data-ghost-search]`), Cmd/Ctrl+K and `#/search`. It finds the archive
 * from its own address, so nothing changes when the archive moves.
 */
export function searchScript(locale: string): string {
  return `// Ghost Archiver: site search for archived Ghost sites.
import { start } from './search/start.js';

const from = (path) => new URL(path, import.meta.url).href;

start({
  base: from('./search/'),
  adapter: 'pagefind',
  locale: ${JSON.stringify(locale)},
  options: { index: from('./search/index/'), siteUrl: from('../') },
});
`;
}
