import { describe, expect, it } from 'vitest';
import { basePathRewriter, isRetargetable, urlRewriter } from '../../src/retarget.js';

const live = new URL('https://example.com/');
const service = new URL('https://example.synaps.media/');

describe('urlRewriter', () => {
  const rewrite = urlRewriter(live, service);

  it('rewrites every spelling of the site address', () => {
    expect(rewrite('<link rel="canonical" href="https://example.com/post/">')).toBe(
      '<link rel="canonical" href="https://example.synaps.media/post/">',
    );
    expect(rewrite('{"url":"https:\\/\\/example.com\\/post\\/"}')).toBe(
      '{"url":"https:\\/\\/example.synaps.media\\/post\\/"}',
    );
    expect(rewrite('https://x.com/share?url=https%3A%2F%2Fexample.com%2Fpost%2F')).toBe(
      'https://x.com/share?url=https%3A%2F%2Fexample.synaps.media%2Fpost%2F',
    );
    expect(rewrite('<?xml-stylesheet type="text/xsl" href="//example.com/sitemap.xsl"?>')).toBe(
      '<?xml-stylesheet type="text/xsl" href="//example.synaps.media/sitemap.xsl"?>',
    );
    expect(rewrite('Sitemap: http://example.com/sitemap.xml')).toBe(
      'Sitemap: https://example.synaps.media/sitemap.xml',
    );
  });

  it('leaves other hosts alone, including ones that start the same', () => {
    for (const text of [
      'https://example.com.au/',
      'https://cdn.example.com/a.jpg',
      'https://example.com:8080/',
    ]) {
      expect(rewrite(text)).toBe(text);
    }
  });

  it('moves a subdirectory site to the root of another domain', () => {
    const fromBlog = urlRewriter(new URL('https://example.com/blog/'), service);
    expect(fromBlog('https://example.com/blog/post/ and https://example.com/blog')).toBe(
      'https://example.synaps.media/post/ and https://example.synaps.media',
    );
    expect(fromBlog('https://example.com/blogger/ https://example.com/shop/')).toBe(
      'https://example.com/blogger/ https://example.com/shop/',
    );
  });
});

describe('basePathRewriter', () => {
  const move = basePathRewriter('/blog/', '/');

  it('moves root-relative links in 404.html, redirects and headers', () => {
    expect(
      move('404.html', '<a href="/blog/about/">x</a><img srcset="/blog/a.jpg 1x, /blog/b.jpg 2x">'),
    ).toBe('<a href="/about/">x</a><img srcset="/a.jpg 1x, /b.jpg 2x">');
    expect(move('_redirects', '/blog/old /blog/new/ 301\n/blog/x https://e.example/ 302')).toBe(
      '/old /new/ 301\n/x https://e.example/ 302',
    );
    expect(move('_headers', '/blog/rss/\n  Content-Type: application/rss+xml')).toBe(
      '/rss/\n  Content-Type: application/rss+xml',
    );
  });

  it("updates the search script's base URL on every page, and nothing else there", () => {
    expect(move('post/index.html', '<script data-base-url="/blog/"></script><a href="/blog/x">')).toBe(
      '<script data-base-url="/"></script><a href="/blog/x">',
    );
  });

  it('does not mistake protocol-relative URLs for root-relative paths', () => {
    const toBlog = basePathRewriter('/', '/blog/');
    expect(toBlog('404.html', '<a href="/about/"><img src="//cdn.example/x.png">')).toBe(
      '<a href="/blog/about/"><img src="//cdn.example/x.png">',
    );
  });
});

describe('isRetargetable', () => {
  it('covers text files, not the search index or copies of other sites', () => {
    expect(
      ['index.html', 'sitemap.xml', 'llms.txt', 'a.md', '_redirects', '_archive/comments/x.json'].every(
        isRetargetable,
      ),
    ).toBe(true);
    expect(
      ['content/images/a.jpg', '_archive/pagefind/x.json', '_archive/external/cdn/a.css'].some(
        isRetargetable,
      ),
    ).toBe(false);
  });
});
