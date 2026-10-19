import { describe, expect, it } from 'vitest';
import { filePathFor, looksLikeFile, pagePath, relativeHref, Site } from '../../src/site.js';

const site = new Site(new URL('https://example.com'), new URL('http://ghost:2368'));
const subdir = new Site(new URL('https://example.com/blog'), new URL('http://127.0.0.1:23680'));

describe('Site', () => {
  it('normalizes the public URL and keeps the upstream on the same path', () => {
    expect(site.url.href).toBe('https://example.com/');
    expect(subdir.basePath).toBe('/blog/');
    expect(subdir.upstream.href).toBe('http://127.0.0.1:23680/blog/');
  });

  it('maps between public and upstream origins, including the port', () => {
    expect(site.toUpstream(new URL('https://example.com/a/?x=1#h')).href).toBe('http://ghost:2368/a/?x=1#h');
    expect(subdir.toPublic(new URL('http://127.0.0.1:23680/blog/img.png')).href).toBe(
      'https://example.com/blog/img.png',
    );
  });

  it('resolves hrefs to public URLs and ignores ones that cannot be fetched', () => {
    const base = new URL('http://ghost:2368/post/');
    expect(site.resolve('../about/', base)?.href).toBe('https://example.com/about/');
    expect(site.resolve('mailto:a@b.c', base)).toBeNull();
    expect(site.resolve('#top', base)).toBeNull();
    expect(site.resolve('data:image/png;base64,AA', base)).toBeNull();
  });

  it('treats only URLs inside the base path as internal', () => {
    expect(subdir.isInternal(new URL('https://example.com/blog/post/'))).toBe(true);
    expect(subdir.isInternal(new URL('https://example.com/blog'))).toBe(true);
    expect(subdir.isInternal(new URL('https://example.com/shop/'))).toBe(false);
    expect(subdir.isInternal(new URL('https://cdn.example.com/blog/'))).toBe(false);
  });

  it('gives paths relative to the base path', () => {
    expect(subdir.relPath(new URL('https://example.com/blog/'))).toBe('');
    expect(subdir.relPath(new URL('https://example.com/blog'))).toBe('');
    expect(subdir.relPath(new URL('https://example.com/blog/tag/news/'))).toBe('tag/news/');
  });

  it('skips Ghost Admin, members, previews, AMP and edit links', () => {
    for (const path of [
      'ghost/',
      'ghost/api/admin/',
      'members/api/x',
      'p/uuid/',
      'post/amp/',
      'post/edit/',
      'r/abc',
    ]) {
      expect(site.shouldSkip(new URL(path, site.url)), path).toBe(true);
    }
    expect(site.shouldSkip(new URL('ghosts-of-the-past/', site.url))).toBe(false);
    expect(site.shouldSkip(new URL('https://other.example/ghost/'))).toBe(false);
  });
});

describe('archive paths', () => {
  it('stores pages as index.html and files as themselves', () => {
    expect(filePathFor('')).toBe('index.html');
    expect(filePathFor('about/')).toBe('about/index.html');
    expect(filePathFor('content/images/a.jpg')).toBe('content/images/a.jpg');
    expect(pagePath('about')).toBe('about/');
    expect(looksLikeFile('post.md')).toBe(true);
    expect(looksLikeFile('tag/news/')).toBe(false);
  });

  it('builds relative hrefs that keep clean URLs', () => {
    expect(relativeHref('about/', '')).toBe('../');
    expect(relativeHref('', 'about/')).toBe('about/');
    expect(relativeHref('tag/news/', 'tag/news/')).toBe('./');
    expect(relativeHref('tag/news/', 'content/images/a.jpg')).toBe('../../content/images/a.jpg');
    expect(relativeHref('assets/built/screen.css', 'assets/fonts/a.woff2')).toBe('../fonts/a.woff2');
  });
});
