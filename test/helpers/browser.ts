import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Browser } from 'playwright';
import { contentTypeFor } from '../../src/output.js';

/** A result as the dialog shows it. Addresses on the test's own server are given as paths. */
export interface SearchResult {
  title: string;
  url: string;
  image?: string;
  visibility?: string;
}

/** The part of the dialog's events used here. */
interface SearchEvent {
  detail: { query?: string; error?: unknown; response: { sections: { items: SearchResult[] }[] } };
}

export interface SearchVisit {
  /** The placeholder of the search field, which shows the dialog's language. */
  placeholder: string;
  results: Record<string, SearchResult[]>;
  /** Requests to any other server. */
  external: string[];
  /** Files of the archive that weren't there. */
  missing: string[];
}

/**
 * Serves an archive under `basePath` as a static host would, clicks the
 * theme's search button on `page` and types each query.
 */
export async function searchArchive(
  browser: Browser,
  dir: string,
  { basePath = '/', page, queries }: { basePath?: string; page: string; queries: string[] },
): Promise<SearchVisit> {
  const missing: string[] = [];
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname);
    const rel = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : null;
    const file = path.join(dir, rel === '' || rel?.endsWith('/') ? `${rel}index.html` : (rel ?? '\0'));
    (rel === null ? Promise.reject(new Error('outside the archive')) : fs.readFile(file)).then(
      (data) => res.writeHead(200, { 'content-type': contentTypeFor(file) }).end(data),
      () => {
        missing.push(pathname);
        res.writeHead(404).end();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const context = await browser.newContext();
  try {
    const external: string[] = [];
    // Nothing leaves the test, so other hosts can't make it slow or flaky.
    await context.route(
      (url) => url.origin !== origin && url.protocol.startsWith('http'),
      (route) => {
        external.push(route.request().url());
        return route.abort();
      },
    );
    const tab = await context.newPage();
    await tab.goto(origin + basePath + page);
    external.length = 0; // what the page itself links; only search is of interest here
    await tab.locator('[data-ghost-search]:visible').first().click();
    const field = tab.locator('sm-search input').first();
    await field.waitFor({ state: 'visible' });
    const placeholder = (await field.getAttribute('placeholder')) ?? '';

    const results: SearchVisit['results'] = {};
    for (const query of queries) {
      const answer = tab.evaluate(
        (query) =>
          new Promise<SearchEvent['detail']['response']>((resolve, reject) => {
            // This function runs in the page.
            const { document } = globalThis as unknown as {
              document: { addEventListener(type: string, listener: (event: SearchEvent) => void): void };
            };
            document.addEventListener('sm-search:error', ({ detail }) =>
              reject(new Error(String(detail.error))),
            );
            document.addEventListener('sm-search:results', ({ detail }) => {
              if (detail.query === query) resolve(detail.response);
            });
          }),
        query,
      );
      await field.fill(query);
      results[query] = (await answer).sections
        .flatMap(({ items }) => items)
        .map((item) => ({
          title: item.title,
          url: item.url.replace(origin, ''),
          ...(item.image ? { image: item.image.replace(origin, '') } : {}),
          ...(item.visibility ? { visibility: item.visibility } : {}),
        }));
    }
    return { placeholder, results, external, missing };
  } finally {
    await context.close();
    server.close();
  }
}
