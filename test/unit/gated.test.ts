import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminToken } from '../../src/admin-api.js';
import { insertFullContent, type GatedEntry } from '../../src/gated.js';
import { processHtml } from '../../src/html.js';
import { Site } from '../../src/site.js';

const KEY = '6ad4d1a69ee0e500010c7cfc:' + 'ab'.repeat(32);

describe('adminToken', () => {
  it("signs a five-minute token for the key's id, the way Ghost expects", () => {
    const [header, payload, signature] = adminToken(KEY, 1_000_000).split('.');
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({
      alg: 'HS256',
      typ: 'JWT',
      kid: '6ad4d1a69ee0e500010c7cfc',
    });
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toEqual({
      iat: 1_000_000,
      exp: 1_000_300,
      aud: '/admin/',
    });
    const expected = createHmac('sha256', Buffer.from('ab'.repeat(32), 'hex'))
      .update(`${header}.${payload}`)
      .digest('base64url');
    expect(signature).toBe(expected);
  });

  it('rejects keys that are not <id>:<secret>', () => {
    expect(() => adminToken('nope')).toThrow('<id>:<secret>');
  });
});

const entry = (teaser: string): GatedEntry => ({
  id: 'p9',
  teaser,
  full: '<p>Teaser.</p><p>The rest of the story.</p>',
});
const CTA =
  '<aside class="gh-post-upgrade-cta"><h2>For subscribers</h2><a data-portal="signup" href="#/portal/signup">Subscribe</a></aside>';

describe('insertFullContent', () => {
  it('replaces the teaser Ghost wrote into the page', () => {
    const html = `<section class="gh-content"><p>Teaser.</p>${CTA}</section>`;
    expect(insertFullContent(html, entry('<p>Teaser.</p>'))).toBe(
      `<section class="gh-content"><p>Teaser.</p><p>The rest of the story.</p><!--ghost-archiver:full-content-end-->${CTA}</section>`,
    );
  });

  it("anchors on Ghost's paywall box when there is no teaser", () => {
    const html = `<section>${CTA}</section>`;
    expect(insertFullContent(html, entry(''))).toContain(
      'story.</p><!--ghost-archiver:full-content-end--><aside',
    );
  });

  it("gives up rather than guess when the teaser isn't in the page", () => {
    expect(insertFullContent(`<section>${CTA}</section>`, entry('<p>Other.</p>'))).toBeNull();
    expect(insertFullContent('<section>custom box</section>', entry(''))).toBeNull();
  });
});

describe('processHtml with gated content', () => {
  const site = new Site(new URL('https://example.com/'), new URL('http://ghost:2368'));
  const template = {
    script:
      '<script defer src="https://cdn.jsdelivr.net/ghost/comments-ui@~1.6/umd/comments-ui.min.js" data-ghost-comments="https://example.com/" data-post-id="p1"></script>',
    container: 'div.gh-comments.gh-canvas',
    insideArticle: false,
  };
  const run = (box: string, withTemplate = true) =>
    processHtml(
      `<html><body class="post-template"><article><section class="gh-content"><p>Teaser.</p>${box}</section></article></body></html>`,
      {
        site,
        url: new URL('https://example.com/members-post/'),
        archivePath: 'members-post/',
        localize: async () => null,
        onPage: () => {},
        comments: true,
        gated: entry('<p>Teaser.</p>'),
        ...(withTemplate ? { commentsTemplate: template } : {}),
      },
    );

  it("removes Ghost's paywall box and adds the comments app where the theme puts it", async () => {
    const { html, info } = await run(CTA);
    expect(info.fullContent).toBe('inserted');
    expect(html).toContain(
      '<p>The rest of the story.</p></section></article><div class="gh-comments gh-canvas"><script',
    );
    expect(html).toContain('data-post-id="p9"');
    expect(html).not.toContain('gh-post-upgrade-cta');
    expect(html).not.toContain('full-content-end');
  });

  it("removes a theme's own paywall box when it links to Portal, and keeps other elements", async () => {
    const custom = await run('<div class="my-paywall"><a href="#/portal/signup">Join</a></div>', false);
    expect(custom.html).not.toContain('my-paywall');
    const unrelated = await run('<div class="related-posts">More</div>', false);
    expect(unrelated.html).toContain('related-posts');
  });

  it('keeps the teaser and says so when the full content could not be placed', async () => {
    const { html, info } = await processHtml('<html><body><p>Different.</p></body></html>', {
      site,
      url: new URL('https://example.com/members-post/'),
      archivePath: 'members-post/',
      localize: async () => null,
      onPage: () => {},
      gated: entry('<p>Teaser.</p>'),
    });
    expect(info.fullContent).toBe('not-found');
    expect(html).not.toContain('The rest of the story');
  });
});
