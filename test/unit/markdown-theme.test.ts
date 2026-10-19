import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { externalPath } from '../../src/assets.js';
import { rewriteMarkdown } from '../../src/markdown.js';
import { parseGhostRedirects } from '../../src/redirects.js';
import { Site, type ArchivePath } from '../../src/site.js';
import { assetsFromZip } from '../../src/theme.js';

const site = new Site(new URL('https://example.com/'), new URL('http://ghost:2368'));
const localize = async (url: URL): Promise<ArchivePath | null> =>
  site.isInternal(url) ? site.relPath(url) : externalPath(url, 'image/jpeg');

describe('rewriteMarkdown', () => {
  it('points images at the archived copies, as absolute URLs on the site', async () => {
    const md = [
      '![Cover](https://cdn.example.net/images/cover.jpg "Cover")',
      '<img src="https://cdn.example.net/images/b.jpg" alt="b">',
      '![Local](/content/images/a.png)',
      '[A link](https://other.example/page/) stays.',
    ].join('\n');
    expect(await rewriteMarkdown(md, new URL('https://example.com/post.md'), site, localize)).toBe(
      [
        '![Cover](https://example.com/_archive/external/cdn.example.net/images/cover.jpg "Cover")',
        '<img src="https://example.com/_archive/external/cdn.example.net/images/b.jpg" alt="b">',
        '![Local](https://example.com/content/images/a.png)',
        '[A link](https://other.example/page/) stays.',
      ].join('\n'),
    );
  });
});

describe('assetsFromZip', () => {
  const file = (text: string) => new TextEncoder().encode(text);

  it('takes the assets/ folder of the theme, with or without a top-level folder', () => {
    for (const prefix of ['', 'my-theme/']) {
      const zip = zipSync({
        [`${prefix}package.json`]: file('{}'),
        [`${prefix}index.hbs`]: file('{{body}}'),
        [`${prefix}assets/built/main.js`]: file('x'),
        [`${prefix}assets/data/menu items.json`]: file('[]'),
        [`${prefix}assets/.DS_Store`]: file(''),
        [`${prefix}node_modules/assets/x.js`]: file(''),
      });
      expect(
        assetsFromZip(zip)
          .map((f) => f.archivePath)
          .sort(),
      ).toEqual(['assets/built/main.js', 'assets/data/menu%20items.json']);
    }
  });
});

describe('parseGhostRedirects without a file name', () => {
  it('tells JSON from YAML by the content', () => {
    expect(parseGhostRedirects('[{"from":"/a/","to":"/b/"}]')).toHaveLength(1);
    expect(parseGhostRedirects('301:\n  /a/: /b/\n')).toHaveLength(1);
  });
});

describe('Site', () => {
  it('treats http:// links to an https:// site as the same site, fetched from the upstream', () => {
    const url = site.resolve('http://example.com/old-post/', site.url)!;
    expect(url.href).toBe('https://example.com/old-post/');
    expect(site.toUpstream(new URL('http://example.com/x')).href).toBe('http://ghost:2368/x');
  });
});
