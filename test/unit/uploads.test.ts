import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Site } from '../../src/site.js';
import { Uploads } from '../../src/uploads.js';

const site = new Site(new URL('https://example.com/'), new URL('http://ghost:2368'));

describe('Uploads.archivePath', () => {
  const uploads = new Uploads(site, { contentUrl: new URL('https://cdn.example.net/site-1/content') });

  it("puts the site's uploads at content/, whether linked on the site or the CDN", () => {
    expect(uploads.archivePath(new URL('https://example.com/content/images/2026/10/a.jpg'))).toBe(
      'content/images/2026/10/a.jpg',
    );
    expect(
      uploads.archivePath(new URL('https://cdn.example.net/site-1/content/images/size/w600/a.jpg?v=1')),
    ).toBe('content/images/size/w600/a.jpg');
    expect(uploads.archivePath(new URL('https://cdn.example.net/site-1/content/media/clip.mp4'))).toBe(
      'content/media/clip.mp4',
    );
    expect(uploads.archivePath(new URL('https://cdn.example.net/site-1/content/files/report.pdf'))).toBe(
      'content/files/report.pdf',
    );
  });

  it('leaves everything else alone', () => {
    for (const href of [
      'https://example.com/assets/built/screen.css',
      'https://example.com/content/settings/routes.yaml',
      'https://example.com/content/images/',
      'https://cdn.example.net/site-2/content/images/a.jpg',
      'https://other.example/content/images/a.jpg',
    ]) {
      expect(uploads.archivePath(new URL(href)), href).toBeNull();
    }
  });
});

describe('Uploads.localFile', () => {
  it('finds files in the content folder and refuses paths that leave it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uploads-'));
    try {
      await fs.mkdir(path.join(dir, 'images/2026'), { recursive: true });
      await fs.writeFile(path.join(dir, 'images/2026/a b.jpg'), 'x');
      const uploads = new Uploads(site, { contentDir: dir });
      expect(await uploads.localFile('content/images/2026/a%20b.jpg')).toBe(
        path.join(dir, 'images/2026/a b.jpg'),
      );
      expect(await uploads.localFile('content/images/2026/missing.jpg')).toBeNull();
      expect(await uploads.localFile('content/images/%2E%2E/%2E%2E/etc/passwd')).toBeNull();
      const all = [];
      for await (const upload of uploads.all()) all.push(upload.archivePath);
      expect(all).toEqual(['content/images/2026/a%20b.jpg']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
