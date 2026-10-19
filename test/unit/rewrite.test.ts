import { describe, expect, it } from 'vitest';
import { externalPath } from '../../src/assets.js';
import { rewriteCss } from '../../src/css.js';
import { processHtml } from '../../src/html.js';
import { Site, type ArchivePath } from '../../src/site.js';

const site = new Site(new URL('https://example.com/'), new URL('http://ghost:2368'));

/** Pretends every asset is archived: site files at their path, others under _archive/external. */
const localize = async (url: URL): Promise<ArchivePath | null> =>
  site.isInternal(url) ? site.relPath(url) : externalPath(url, 'image/png');

describe('rewriteCss', () => {
  it('rewrites url() and @import relative to the stylesheet', async () => {
    const css = `@import "base.css"; a { background: url('../images/bg.png'); } b { src: url(data:font/woff2;base64,AA) }`;
    const result = await rewriteCss(
      css,
      new URL('https://example.com/assets/built/screen.css'),
      'assets/built/screen.css',
      (href, base) => site.resolve(href, base),
      localize,
    );
    expect(result).toContain('@import "base.css"');
    expect(result).toContain("url('../images/bg.png')");
    expect(result).toContain('url(data:font/woff2;base64,AA)');
  });

  it('points external files at their archived copy', async () => {
    const result = await rewriteCss(
      'a { background: url(https://cdn.example.net/x/bg.png?v=1) }',
      new URL('https://example.com/post/'),
      'post/',
      (href, base) => site.resolve(href, base),
      localize,
    );
    expect(result).toMatch(/url\(\.\.\/_archive\/external\/cdn\.example\.net\/x\/bg-[0-9a-f]{8}\.png\)/);
  });
});

describe('externalPath', () => {
  it('keeps host and path, and adds an extension from the content type when missing', () => {
    expect(
      externalPath(new URL('https://fonts.example/css2?family=Inter'), 'text/css; charset=utf-8'),
    ).toMatch(/^_archive\/external\/fonts\.example\/css2-[0-9a-f]{8}\.css$/);
    expect(externalPath(new URL('http://img.example:8080/a/'), 'image/jpeg')).toBe(
      '_archive/external/img.example_8080/a/index.jpg',
    );
  });
});

const GHOST_PAGE = `<!doctype html><html><head>
<title>Post</title>
<meta name="generator" content="Ghost 6.71">
<meta property="og:image" content="https://cdn.example.net/cover.jpg">
<link rel="stylesheet" href="/assets/built/screen.css?v=abc">
<link rel="canonical" href="https://example.com/post/">
<link rel="alternate" type="application/rss+xml" href="https://example.com/rss/">
<link rel="alternate" type="text/markdown" href="https://example.com/post.md">
<link rel="next" href="https://example.com/page/2/">
<link href="https://example.com/webmentions/receive/" rel="webmention">
<script defer src="https://cdn.jsdelivr.net/ghost/portal@~2.72/umd/portal.min.js" data-ghost="https://example.com/" data-key="k123" data-api="https://example.com/ghost/api/content/"></script>
<script defer src="https://cdn.jsdelivr.net/ghost/sodo-search@~1.9/umd/sodo-search.min.js" data-key="k123" data-sodo-search="https://example.com/"></script>
<script defer src="/public/member-attribution.min.js?v=1"></script>
<script defer src="https://cdn.jsdelivr.net/ghost/comments-ui@~1.6/umd/comments-ui.min.js" data-ghost-comments="https://example.com/" data-post-id="1"></script>
</head><body class="post-template">
<header><a href="https://example.com/">Home</a> <a href="/about">About</a> <button data-ghost-search>Search</button>
<a href="#/portal/signup" data-portal="signup">Subscribe</a> <a href="https://example.com/ghost/">Admin</a></header>
<article><h1>Post</h1>
<img src="/content/images/a.jpg" srcset="/content/images/size/w600/a.jpg 600w, /content/images/size/w1000/a.jpg 1000w">
<div style="background-image: url(/content/images/bg.jpg)"></div>
<p><a href="/content/files/report.pdf">Report</a> <a href="mailto:x@y.z">Mail</a> <a href="https://other.example/">Elsewhere</a></p>
<aside class="related">Related</aside>
<form data-members-form="subscribe"><input type="email"></form>
</article>
<span data-ghost-comment-count="1"></span>
</body></html>`;

describe('processHtml', () => {
  const run = async (links?: 'relative' | 'root') => {
    const pages: string[] = [];
    const result = await processHtml(GHOST_PAGE, {
      site,
      url: new URL('https://example.com/post/'),
      archivePath: 'post/',
      localize,
      onPage: (url) => pages.push(url.href),
      ...(links ? { links } : {}),
    });
    return { ...result, pages };
  };

  it('reads the Content API key and site details before removing scripts', async () => {
    const { info } = await run();
    expect(info.contentApiKey).toBe('k123');
    expect(info.contentApiUrl).toBe('https://example.com/ghost/api/content/');
    expect(info.generator).toBe('Ghost 6.71');
    expect(info.feeds.map((url) => url.href)).toEqual(['https://example.com/rss/']);
  });

  it('removes everything that needs a running Ghost', async () => {
    const { html } = await run();
    for (const gone of [
      'portal.min.js',
      'sodo-search',
      'member-attribution',
      'comments-ui',
      'data-portal',
      'data-members-form',
      'webmention',
      'data-ghost-comment-count',
    ]) {
      expect(html, gone).not.toContain(gone);
    }
  });

  it('makes internal links relative and queues the pages', async () => {
    const { html, pages } = await run();
    expect(html).toContain('href="../">Home');
    expect(html).toContain('href="../about/">About');
    expect(html).toContain('<link rel="next" href="../page/2/">');
    expect(html).toContain('href="https://example.com/ghost/">Admin');
    expect(html).toContain('href="mailto:x@y.z"');
    expect(html).toContain('href="https://other.example/"');
    expect(pages.sort()).toEqual([
      'https://example.com/',
      'https://example.com/about',
      'https://example.com/page/2/',
    ]);
  });

  it('archives files and keeps their query strings', async () => {
    const { html } = await run();
    expect(html).toContain('href="../assets/built/screen.css?v=abc"');
    expect(html).toContain('src="../content/images/a.jpg"');
    expect(html).toContain(
      'srcset="../content/images/size/w600/a.jpg 600w, ../content/images/size/w1000/a.jpg 1000w"',
    );
    expect(html).toContain('url(../content/images/bg.jpg)');
    expect(html).toContain('href="../content/files/report.pdf"');
  });

  it('keeps canonical and feed links absolute, and points social images at the archived copy', async () => {
    const { html } = await run();
    expect(html).toContain('<link rel="canonical" href="https://example.com/post/">');
    expect(html).toContain('href="https://example.com/rss/"');
    expect(html).toContain('href="https://example.com/post.md"');
    expect(html).toContain('content="https://example.com/_archive/external/cdn.example.net/cover.jpg"');
  });

  it('marks the article for search and adds the search script', async () => {
    const { html } = await run();
    expect(html).toContain('<article data-pagefind-body="">');
    expect(html).toContain('<aside class="related" data-pagefind-ignore="">');
    expect(html).toContain('<script defer="" src="../_archive/search.js" data-base-url="/"></script>');
  });

  it('uses root-relative links for the 404 page', async () => {
    const { html } = await run('root');
    expect(html).toContain('href="/about/">About');
    expect(html).toContain('src="/content/images/a.jpg"');
    expect(html).toContain('url(/content/images/bg.jpg)');
    expect(html).toContain('src="/_archive/search.js"');
  });
});

describe('search marking', () => {
  const bare = '<html><body><main><h1>Pricing</h1><p>Plans.</p></main></body></html>';
  const mark = (isEntry: boolean) =>
    processHtml(bare, {
      site,
      url: new URL('https://example.com/pricing/'),
      archivePath: 'pricing/',
      localize,
      onPage: () => {},
      isEntry,
    });

  it('indexes posts and pages even when the theme has no body classes', async () => {
    expect((await mark(true)).html).toContain('<main data-pagefind-body="">');
    expect((await mark(false)).html).not.toContain('data-pagefind-body');
  });
});

describe('comments', () => {
  const page = `<html><head>
<script defer src="/public/comment-counts.min.js?v=1" data-ghost-comments-counts-api="https://example.com/members/api/comments/counts/"></script>
</head><body class="post-template"><article><h1>Post</h1>
<span data-ghost-comment-count="p2"></span>
<script defer src="https://cdn.jsdelivr.net/ghost/comments-ui@~1.6/umd/comments-ui.min.js" data-ghost-comments="https://example.com/" data-admin="https://example.com/ghost/" data-post-id="p1"></script>
</article></body></html>`;
  const run = (comments: boolean) =>
    processHtml(page, {
      site,
      url: new URL('https://example.com/post/'),
      archivePath: 'post/',
      localize,
      onPage: () => {},
      comments,
    });

  it('keeps the comment scripts, without Ghost Admin, behind the replay script', async () => {
    const { html, info } = await run(true);
    expect(info.commentsPostId).toBe('p1');
    expect(info.commentCountIds).toEqual(['p2']);
    expect(html).not.toContain('data-admin');
    expect(html).toContain('data-ghost-comment-count="p2"');
    expect(html).toContain(
      'src="../_archive/external/cdn.jsdelivr.net/ghost/comments-ui@~1.6/umd/comments-ui.min.js"',
    );
    const replay = html.indexOf('<script src="../_archive/comments-replay.js"></script>');
    expect(replay).toBeGreaterThan(-1);
    expect(replay).toBeLessThan(html.indexOf('comment-counts.min.js'));
  });

  it('removes comments entirely when switched off', async () => {
    const { html, info } = await run(false);
    expect(info.commentsPostId).toBeUndefined();
    for (const gone of ['comments-ui', 'comment-counts', 'data-ghost-comment-count', 'comments-replay']) {
      expect(html, gone).not.toContain(gone);
    }
  });
});
