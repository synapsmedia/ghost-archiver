import fs from 'node:fs/promises';
import * as pagefind from 'pagefind';
import { contentTypeFor, type Output } from './output.js';

export const PAGEFIND_DIR = '_archive/pagefind';
const SEARCH_SCRIPT = new URL('../runtime/search.js', import.meta.url);

/**
 * Builds a Pagefind index over the archived HTML and copies the small script
 * that connects it to the theme's `[data-ghost-search]` buttons.
 */
export async function buildSearch(output: Output): Promise<{ pages: number }> {
  const { index, errors } = await pagefind.createIndex({});
  try {
    if (!index) throw new Error(`Pagefind failed to start: ${errors.join('; ')}`);
    const added = await index.addDirectory({ path: output.dir });
    if (added.errors.length) throw new Error(`Pagefind indexing failed: ${added.errors.join('; ')}`);
    const written = await index.writeFiles({ outputPath: output.resolve(PAGEFIND_DIR) });
    if (written.errors.length) throw new Error(`Pagefind failed to write: ${written.errors.join('; ')}`);
    await output.adopt(PAGEFIND_DIR, contentTypeFor);
    await output.write('_archive/search.js', await fs.readFile(SEARCH_SCRIPT), 'text/javascript');
    // `page_count` counts every HTML file seen; only marked posts and pages get a fragment.
    const fragments = await fs.readdir(output.resolve(`${PAGEFIND_DIR}/fragment`)).catch(() => []);
    return { pages: fragments.length };
  } finally {
    await pagefind.close();
  }
}
