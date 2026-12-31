import { describe, expect, it } from 'vitest';
import { readContentApi } from '../../src/discover.js';
import type { Fetcher } from '../../src/fetcher.js';
import { Site } from '../../src/site.js';

const answers: Record<string, object[]> = {
  posts: [{ url: 'https://example.com/blog/hello/' }],
  pages: [{ url: 'https://example.com/blog/about/' }],
  tags: [
    { url: 'https://example.com/blog/tag/news/', count: { posts: 2 } },
    { url: 'https://example.com/blog/tag/empty/', count: { posts: 0 } },
  ],
  authors: [
    { url: 'https://example.com/blog/404/', count: { posts: 3 } },
    { url: 'https://example.com/blog/author/ada/', count: { posts: 1 } },
  ],
};

const fetcher = {
  get: async (url: URL) => {
    const resource = url.pathname.split('/').at(-2) ?? '';
    return { status: 200, response: Response.json({ [resource]: answers[resource] }) };
  },
} as unknown as Fetcher;

describe('readContentApi', () => {
  it('leaves out what has no page: without posts, or with the address of the 404 page', async () => {
    const site = new Site(new URL('https://example.com/blog/'), new URL('http://ghost:2368'));
    const expected = await readContentApi(site, fetcher, { key: 'k' });
    const paths = Object.fromEntries(
      Object.entries(expected).map(([resource, urls]) => [resource, urls.map((url) => url.pathname)]),
    );
    expect(paths).toEqual({
      posts: ['/blog/hello/'],
      pages: ['/blog/about/'],
      tags: ['/blog/tag/news/'],
      authors: ['/blog/author/ada/'],
    });
  });
});
