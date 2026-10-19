import { describe, expect, it } from 'vitest';
import {
  dedupeRedirects,
  literalPattern,
  parseGhostRedirects,
  redirectPages,
  toRedirectsFile,
  type Redirect,
} from '../../src/redirects.js';

const ghost = (from: string, to: string, permanent = true): Redirect => ({
  from,
  to,
  permanent,
  source: 'ghost',
});

describe('parseGhostRedirects', () => {
  it('reads redirects.yaml', () => {
    expect(
      parseGhostRedirects('301:\n  /a/: /b/\n302:\n  /c/: https://x.example/\n', 'redirects.yaml'),
    ).toEqual([ghost('/a/', '/b/'), ghost('/c/', 'https://x.example/', false)]);
  });

  it('reads redirects.json', () => {
    expect(parseGhostRedirects('[{"from":"^/a/$","to":"/b/","permanent":true}]', 'redirects.json')).toEqual([
      ghost('^/a/$', '/b/'),
    ]);
  });
});

describe('literalPattern', () => {
  it('accepts plain paths in Ghost pattern syntax', () => {
    expect(literalPattern('/old/')).toEqual({ from: '/old', splat: false });
    expect(literalPattern('^/old-post/?$')).toEqual({ from: '/old-post', splat: false });
    expect(literalPattern('^\\/blog\\/old\\.html$')).toEqual({ from: '/blog/old.html', splat: false });
    expect(literalPattern('/^\\/Old\\/$/i')).toEqual({ from: '/Old', splat: false });
    expect(literalPattern('^/blog/(.*)')).toEqual({ from: '/blog/', splat: true });
  });

  it('rejects real regular expressions', () => {
    expect(literalPattern('^/(a|b)/$')).toBeNull();
    expect(literalPattern('^/post-[0-9]+/$')).toBeNull();
    expect(literalPattern('old')).toBeNull();
  });
});

describe('toRedirectsFile', () => {
  it('writes exact paths with and without the trailing slash, and splats', () => {
    const { lines, unconverted } = toRedirectsFile(
      [ghost('/old/', '/new/'), ghost('^/blog/(.*)', '/$1', false), ghost('^/(a|b)/$', '/c/')],
      '/',
    );
    expect(lines).toEqual(['/old /new/ 301', '/old/ /new/ 301', '/blog/* /:splat 302']);
    expect(unconverted).toEqual([ghost('^/(a|b)/$', '/c/')]);
  });

  it('prefixes paths with the base path of subdirectory sites', () => {
    const { lines } = toRedirectsFile([ghost('/old/', '/new/')], '/blog/');
    expect(lines).toEqual(['/blog/old /blog/new/ 301', '/blog/old/ /blog/new/ 301']);
  });
});

describe('dedupeRedirects and redirectPages', () => {
  const crawl: Redirect = { from: '/old/', to: '/new/', permanent: true, source: 'crawl' };

  it('drops a crawl redirect that repeats one from Ghost', () => {
    expect(dedupeRedirects([ghost('^/old/?$', '/new/'), crawl])).toEqual([ghost('^/old/?$', '/new/')]);
  });

  it('writes meta-refresh pages for exact redirects only', () => {
    const pages = redirectPages(
      [crawl, ghost('^/blog/(.*)', '/$1'), ghost('/away/', 'https://x.example/?a=1&b=2')],
      new URL('https://example.com/'),
    );
    expect(pages.map((page) => page.archivePath)).toEqual(['old/', 'away/']);
    expect(pages[0]!.html).toContain('content="0; url=../new/"');
    expect(pages[0]!.html).toContain('<link rel="canonical" href="https://example.com/new/">');
    expect(pages[1]!.html).toContain('url=https://x.example/?a=1&amp;b=2');
  });
});
