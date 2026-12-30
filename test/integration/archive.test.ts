import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { chromium, type Browser } from 'playwright';
import { archive, silentLogger, type ArchiveResult } from '../../src/index.js';
import { isRetargetable, retargetArchive } from '../../src/retarget.js';
import type { PostComments } from '../../src/comments.js';
import type { Manifest } from '../../src/manifest.js';
import { searchArchive } from '../helpers/browser.js';
import {
  REDIRECTS_YAML,
  SITE_URL,
  makeTurkish,
  seedGhost,
  startGhost,
  type Seeded,
  type TestGhost,
} from '../helpers/ghost.js';

let ghost: TestGhost;
let browser: Browser;
let seeded: Seeded;
let result: ArchiveResult;
let out: string;
let redirectsFile: string;
const read = (file: string) => fs.readFile(path.join(out, file), 'utf8');

beforeAll(async () => {
  [ghost, browser] = await Promise.all([startGhost(), chromium.launch()]);
  seeded = await seedGhost(ghost.upstream);
  out = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-archiver-'));
  redirectsFile = `${out}-redirects.yaml`;
  await fs.writeFile(redirectsFile, REDIRECTS_YAML);
  result = await archive({
    siteUrl: new URL(SITE_URL),
    ghostUrl: new URL(ghost.upstream),
    outDir: out,
    concurrency: 4,
    localizeExternalAssets: true,
    comments: true,
    includeGatedContent: false,
    themeFiles: true,
    includeAllUploads: false,
    redirectsFile,
    requestTimeoutMs: 30_000,
  });
});

afterAll(async () => {
  await browser?.close();
  await ghost?.container.stop();
  if (out) await fs.rm(out, { recursive: true, force: true });
  if (redirectsFile) await fs.rm(redirectsFile, { force: true });
});

describe('archiving a seeded Ghost site', () => {
  it('archives everything the Content API lists', () => {
    const { completeness, stats, warnings } = result.manifest;
    expect(result.complete).toBe(true);
    expect(completeness.source).toBe('content-api');
    // Seeded posts and page, plus Ghost's own "Coming soon" post and "About" page, tags and the author.
    expect(completeness.expected).toBe(seeded.posts.length + 1 + seeded.pages.length + 1 + 3 + 1);
    expect(completeness.missing).toEqual({});
    expect(stats.failedPages).toBe(0);
    expect(stats.missingPages).toBe(1);
    expect(stats.failedAssets).toBe(0);
    // The one broken link the seed contains, with the page it's on.
    expect(warnings).toEqual([
      {
        message: 'page not archived',
        url: `${SITE_URL}no-such-page/`,
        status: 404,
        foundOn: [`${SITE_URL}first-post/`],
      },
    ]);
  });

  it('writes pages, pagination, feeds, sitemaps and the 404 page', async () => {
    for (const file of [
      'index.html',
      'page/2/index.html',
      'first-post/index.html',
      'first-post.md',
      'contact/index.html',
      'tag/history/index.html',
      'rss/index.html',
      'sitemap.xml',
      'sitemap-posts.xml',
      'sitemap.xsl',
      'robots.txt',
      '404.html',
    ]) {
      await expect(fs.access(path.join(out, file)), file).resolves.toBeUndefined();
    }
    expect(await read('rss/index.html')).toContain('<rss');
    expect(await read('_headers')).toContain('/rss/\n  Content-Type: application/rss+xml');
  });

  it('keeps members-only content out and the teaser in', async () => {
    const html = await read('members-only/index.html');
    expect(html).toContain('A public teaser.');
    expect(html).not.toContain(seeded.secret);
    expect(html).toContain('gh-post-upgrade-cta');
    expect(html).not.toContain('Already have an account');
    // Ghost doesn't show members-only comments to anonymous visitors either.
    for (const file of await allFiles(out)) {
      const content = await fs.readFile(file, 'utf8').catch(() => '');
      expect(content, path.relative(out, file)).not.toContain(seeded.gatedComment);
    }
  });

  it('removes everything that needs a running Ghost from every page', async () => {
    for (const file of await htmlFiles(out)) {
      const html = await fs.readFile(file, 'utf8');
      for (const needle of [
        'portal.min.js',
        'sodo-search',
        'data-admin=',
        'member-attribution',
        'data-portal',
      ]) {
        expect(html, `${path.relative(out, file)}: ${needle}`).not.toContain(needle);
      }
    }
  });

  it('copies uploaded images and the resized versions pages use', async () => {
    const relative = new URL(seeded.imageUrl).pathname.slice(1);
    await expect(fs.access(path.join(out, relative))).resolves.toBeUndefined();
    const html = await read('first-post/index.html');
    expect(html).toMatch(/srcset="\.\.\/content\/images\/size\/w\d+\//);
  });

  it('leaves no broken internal links other than the one the site itself has', async () => {
    expect(await brokenLinks(out)).toEqual(['first-post/index.html -> ../no-such-page/']);
  });

  it('turns redirects into _redirects rules and redirect pages', async () => {
    expect(await read('_redirects')).toContain('/old-post/ /first-post/ 301');
    expect(await read('old-post/index.html')).toContain('content="0; url=../first-post/"');
    expect(result.manifest.redirects.unconverted).toEqual([]);
  });

  it('indexes every post and page, without members-only text or comments', async () => {
    expect(result.manifest.stats.searchPages).toBe(seeded.posts.length + 1 + seeded.pages.length + 1);
    const index = await searchIndexText(out);
    expect(index).toContain('zeppelin');
    expect(index).toContain('A public teaser.');
    expect(index).not.toContain(seeded.secret);
    for (const text of seeded.comments.texts) expect(index).not.toContain(text);
  });

  it('searches in the browser, from the archive alone and in any folder', async () => {
    const visit = await searchArchive(browser, out, {
      basePath: '/some/folder/',
      page: 'first-post/',
      queries: ['zeppelin', 'teaser', 'history', 'paywalled'],
    });
    expect(visit.results.zeppelin).toEqual([
      {
        title: 'First post',
        url: '/some/folder/first-post/',
        image: `/some/folder/${new URL(seeded.imageUrl).pathname.slice(1)}`,
        visibility: 'public',
      },
    ]);
    expect(visit.results.teaser).toEqual([
      { title: 'Members only', url: '/some/folder/members-only/', visibility: 'members' },
    ]);
    // The tag itself, then its post.
    expect(visit.results.history!.map(({ url }) => url)).toEqual([
      '/some/folder/tag/history/',
      '/some/folder/first-post/',
    ]);
    expect(visit.results.paywalled).toEqual([]);
    expect(visit.external).toEqual([]);
    expect(visit.missing).toEqual([]);
  });

  it('saves comments for read-only replay, in every sort order Ghost offers', async () => {
    const { firstPostId, ids, total } = seeded.comments;
    const saved = JSON.parse(await read(`_archive/comments/${firstPostId}.json`)) as PostComments;
    expect(saved.total).toBe(total);
    expect(saved.orders.newest).toEqual([ids.second, ids.first]);
    expect(saved.orders.oldest).toEqual([ids.first, ids.second]);
    expect(saved.replies[ids.first]).toHaveLength(1);
    expect(JSON.parse(await read('_archive/comments/counts.json'))[firstPostId]).toBe(total);
    expect(JSON.parse(await read('_archive/comments/settings.json'))).toHaveProperty('settings');
    expect(result.manifest.stats.comments).toBe(total);
  });

  it("replays comments with the site's own comments app, without Ghost Admin", async () => {
    const html = await read('first-post/index.html');
    const replay = html.indexOf('<script src="../_archive/comments-replay.js"></script>');
    const app = html.search(/<script[^>]+data-ghost-comments=/);
    expect(replay).toBeGreaterThan(-1);
    expect(replay).toBeLessThan(app);
    expect(html).toMatch(/src="\.\.\/_archive\/external\/cdn\.jsdelivr\.net\/ghost\/comments-ui@[^"]+\.js"/);
    expect(html).not.toContain('data-admin=');
    await expect(fs.access(path.join(out, '_archive/comments-replay.js'))).resolves.toBeUndefined();
  });

  it('keeps comment text out of pages and search, and member emails out of the archive', async () => {
    for (const file of await htmlFiles(out)) {
      const html = await fs.readFile(file, 'utf8');
      for (const text of seeded.comments.texts) expect(html, path.relative(out, file)).not.toContain(text);
    }
    for (const file of await allFiles(out)) {
      const content = await fs.readFile(file, 'utf8').catch(() => '');
      expect(content, path.relative(out, file)).not.toMatch(/rita@example\.com|sam@example\.com/);
    }
  });

  it('writes a manifest with a checksum for every file', async () => {
    const manifest = JSON.parse(await read('_archive/manifest.json')) as Manifest;
    expect(manifest.generator.name).toBe('ghost-archiver');
    expect(manifest.site.ghostVersion).toMatch(/^\d+\.\d+/);
    const listed = new Set(manifest.files.map((file) => decodeURIComponent(file.path)));
    for (const file of await allFiles(out)) {
      const rel = path.relative(out, file).split(path.sep).join('/');
      if (rel !== '_archive/manifest.json') expect(listed.has(rel), rel).toBe(true);
    }
    expect(manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true);
  });
});

async function allFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

async function htmlFiles(dir: string): Promise<string[]> {
  return (await allFiles(dir)).filter((file) => file.endsWith('.html') && !file.includes('_archive'));
}

/** Every relative or root-relative href/src in every page must point at a file in the archive. */
async function brokenLinks(dir: string): Promise<string[]> {
  const broken: string[] = [];
  for (const file of await htmlFiles(dir)) {
    const html = await fs.readFile(file, 'utf8');
    for (const [, ref] of html.matchAll(/(?:href|src)="([^"#]+)/g)) {
      if (!ref || /^[a-z]+:|^\/\//i.test(ref)) continue;
      const clean = decodeURIComponent(ref.split('?')[0]!);
      let target = clean.startsWith('/') ? path.join(dir, clean) : path.join(path.dirname(file), clean);
      if (clean.endsWith('/') || (await isDirectory(target))) target = path.join(target, 'index.html');
      try {
        await fs.access(target);
      } catch {
        broken.push(`${path.relative(dir, file)} -> ${ref}`);
      }
    }
  }
  return broken;
}

async function isDirectory(target: string): Promise<boolean> {
  return fs.stat(target).then(
    (stat) => stat.isDirectory(),
    () => false,
  );
}

const TARGET_URL = 'https://archive.example/blog/';

describe('archiving with an Admin API key and --include-gated-content', () => {
  let gatedOut: string;
  let gated: ArchiveResult;
  const readGated = (file: string) => fs.readFile(path.join(gatedOut, file), 'utf8');

  beforeAll(async () => {
    gatedOut = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-archiver-gated-'));
    gated = await archive({
      siteUrl: new URL(SITE_URL),
      ghostUrl: new URL(ghost.upstream),
      outDir: gatedOut,
      concurrency: 4,
      localizeExternalAssets: true,
      comments: true,
      includeGatedContent: true,
      themeFiles: true,
      includeAllUploads: false,
      adminApiKey: seeded.staffToken,
      targetUrl: new URL(TARGET_URL),
      requestTimeoutMs: 30_000,
    });
  });

  afterAll(async () => {
    if (gatedOut) await fs.rm(gatedOut, { recursive: true, force: true });
  });

  it('archives members-only posts with their full text and no paywall box', async () => {
    const html = await readGated('members-only/index.html');
    expect(html).toContain('A public teaser.');
    expect(html).toContain(seeded.secret);
    expect(html).not.toContain('gh-post-upgrade-cta"');
    expect(gated.complete).toBe(true);
    expect(gated.manifest.stats.fullContent).toBe(1);
    expect(gated.manifest.options.includeGatedContent).toBe(true);
    expect(gated.manifest.warnings).toEqual([expect.objectContaining({ message: 'page not archived' })]);
  });

  it('adds the comments Ghost hides from visitors without access', async () => {
    const html = await readGated('members-only/index.html');
    const membersOnlyId = seeded.posts.find((post) => post.slug === 'members-only')!.id;
    expect(html).toContain(`data-post-id="${membersOnlyId}"`);
    expect(html).toMatch(/<\/article>\s*<div class="gh-comments gh-canvas"><script/);
    expect(await readGated(`_archive/comments/${membersOnlyId}.json`)).toContain(seeded.gatedComment);
    expect(gated.manifest.stats.comments).toBe(seeded.comments.total + 1);
  });

  it('never writes the key into the archive', async () => {
    const secret = seeded.staffToken.split(':')[1]!;
    for (const file of await allFiles(gatedOut)) {
      const content = await fs.readFile(file, 'utf8').catch(() => '');
      expect(content, path.relative(gatedOut, file)).not.toContain(secret);
    }
  });

  it("adds the theme's assets and reads redirects from Ghost", async () => {
    expect(gated.manifest.stats.themeFiles).toBeGreaterThan(0);
    await expect(fs.access(path.join(gatedOut, 'assets/built/source.js'))).resolves.toBeUndefined();
    expect(await readGated('_redirects')).toContain('/blog/old-post/ /blog/first-post/ 301');
  });

  it('points absolute URLs at the target URL, and moves root-relative paths to its base path', async () => {
    const html = await readGated('members-only/index.html');
    expect(html).toContain(`<link rel="canonical" href="${TARGET_URL}members-only/">`);
    expect(await readGated('sitemap-posts.xml')).toContain(`<loc>${TARGET_URL}first-post/</loc>`);
    expect(await readGated('404.html')).toMatch(/href="\/blog\/"/);
    expect(await readGated('404.html')).toMatch(/href="\/blog\/public\/ghost\.css/);
    expect(gated.manifest.archiveUrl).toBe(TARGET_URL);
    // Addresses only: Ghost's `?ref=<host>` tags on outbound links and its noreply@ address stay.
    expect(await textFilesMentioning(gatedOut, '//archive-test.example')).toEqual([]);
  });

  it('moves the archive again with retarget, updating the manifest', async () => {
    const moved = await retargetArchive(
      gatedOut,
      new URL('https://archive-test.synaps.example'),
      silentLogger,
    );
    expect(moved).toMatchObject({ from: TARGET_URL, to: 'https://archive-test.synaps.example/' });
    const html = await readGated('members-only/index.html');
    expect(html).toContain('<link rel="canonical" href="https://archive-test.synaps.example/members-only/">');
    expect(await readGated('404.html')).toMatch(/href="\/public\/ghost\.css/);
    expect(await readGated('_redirects')).toContain('/old-post/ /first-post/ 301');
    expect(await textFilesMentioning(gatedOut, '//archive.example/blog')).toEqual([]);

    const manifest = JSON.parse(await readGated('_archive/manifest.json')) as Manifest;
    expect(manifest.archiveUrl).toBe('https://archive-test.synaps.example/');
    for (const file of manifest.files.filter((f) => /\.(html|xml)$/.test(f.path)).slice(0, 20)) {
      const data = await fs.readFile(path.join(gatedOut, decodeURIComponent(file.path)));
      expect(createHash('sha256').update(data).digest('hex'), file.path).toBe(file.sha256);
    }
  });

  it('finds paid text in search, also after the move', async () => {
    const { results, missing } = await searchArchive(browser, gatedOut, {
      page: 'members-only/',
      queries: ['paywalled'],
    });
    // Public: everyone can read it here, so no members-only badge.
    expect(results.paywalled).toEqual([
      { title: 'Members only', url: '/members-only/', visibility: 'public' },
    ]);
    expect(missing).toEqual([]);
  });
});

/** Everything in the search index that holds text, unpacked. */
async function searchIndexText(dir: string): Promise<string> {
  const files = (await allFiles(path.join(dir, '_archive/search/index'))).filter((file) =>
    file.includes(`${path.sep}fragment${path.sep}`),
  );
  const texts = await Promise.all(files.map(async (file) => gunzipSync(await fs.readFile(file)).toString()));
  return texts.join('\n');
}

/**
 * Text files that still contain `needle`, other than the search index, copies
 * of other hosts' files and the manifest (which records the original site).
 */
async function textFilesMentioning(dir: string, needle: string): Promise<string[]> {
  const found: string[] = [];
  for (const file of await allFiles(dir)) {
    const rel = path.relative(dir, file).split(path.sep).join('/');
    if (!isRetargetable(rel) || rel === '_archive/manifest.json') continue;
    if ((await fs.readFile(file, 'utf8')).includes(needle)) found.push(rel);
  }
  return found;
}

describe('archiving with an integration key', () => {
  it('includes gated content, and says why theme files and redirects need a staff token', async () => {
    const out = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-archiver-integration-'));
    try {
      const result = await archive({
        siteUrl: new URL(SITE_URL),
        ghostUrl: new URL(ghost.upstream),
        outDir: out,
        concurrency: 4,
        localizeExternalAssets: false,
        comments: false,
        includeGatedContent: true,
        themeFiles: true,
        includeAllUploads: false,
        adminApiKey: seeded.adminApiKey,
        requestTimeoutMs: 30_000,
      });
      expect(result.manifest.stats.fullContent).toBe(1);
      const reasons = result.manifest.warnings.map(
        (warning) => `${warning.message}: ${String(warning.reason)}`,
      );
      expect(reasons).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^theme files not added: .*staff access token$/),
          expect.stringMatching(/^redirects not read from Ghost: .*staff access token$/),
        ]),
      );
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
  });
});

describe('archiving with a local copy of the content folder', () => {
  const MARKER = Buffer.from('local copy of the cover');
  let contentDir: string;
  let imagePath: string;

  beforeAll(async () => {
    contentDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-archiver-content-'));
    imagePath = new URL(seeded.imageUrl).pathname.replace(/^\/content\//, '');
    await fs.mkdir(path.join(contentDir, path.dirname(imagePath)), { recursive: true });
    await fs.writeFile(path.join(contentDir, imagePath), MARKER);
    await fs.mkdir(path.join(contentDir, 'images/unused'), { recursive: true });
    await fs.writeFile(path.join(contentDir, 'images/unused/never-linked.png'), 'x');
    await fs.mkdir(path.join(contentDir, 'settings'), { recursive: true });
    await fs.writeFile(path.join(contentDir, 'settings/routes.yaml'), 'not an upload');
  });

  afterAll(async () => {
    if (contentDir) await fs.rm(contentDir, { recursive: true, force: true });
  });

  const run = async (includeAllUploads: boolean) => {
    const out = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-archiver-uploads-'));
    const result = await archive({
      siteUrl: new URL(SITE_URL),
      ghostUrl: new URL(ghost.upstream),
      outDir: out,
      concurrency: 4,
      localizeExternalAssets: false,
      comments: false,
      includeGatedContent: false,
      themeFiles: false,
      contentDir,
      includeAllUploads,
      requestTimeoutMs: 30_000,
    });
    return { out, result };
  };

  it('copies uploads from the folder, downloads what it lacks, and leaves unused ones out', async () => {
    const { out, result } = await run(false);
    try {
      expect(await fs.readFile(path.join(out, 'content', imagePath))).toEqual(MARKER);
      // Resized versions aren't in the folder, so they come from Ghost.
      expect(result.manifest.stats.uploadsFromContentDir).toBe(1);
      expect(result.manifest.stats.uploads).toBeGreaterThan(1);
      await expect(fs.access(path.join(out, 'content/images/unused/never-linked.png'))).rejects.toThrow();
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
  });

  it('copies every upload with --include-all-uploads, and nothing else from the folder', async () => {
    const { out } = await run(true);
    try {
      await expect(
        fs.access(path.join(out, 'content/images/unused/never-linked.png')),
      ).resolves.toBeUndefined();
      await expect(fs.access(path.join(out, 'content/settings/routes.yaml'))).rejects.toThrow();
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
  });
});

// Last, because it changes the site.
describe('archiving a Turkish site', () => {
  it("has search in the site's language, with or without Turkish letters", async () => {
    await makeTurkish(ghost.upstream);
    const out = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-archiver-turkish-'));
    try {
      await archive({
        siteUrl: new URL(SITE_URL),
        ghostUrl: new URL(ghost.upstream),
        outDir: out,
        concurrency: 4,
        localizeExternalAssets: false,
        comments: false,
        includeGatedContent: false,
        themeFiles: false,
        includeAllUploads: false,
        requestTimeoutMs: 30_000,
      });
      const { placeholder, results } = await searchArchive(browser, out, {
        page: '',
        queries: ['yurtdisinda', 'YURTDIŞINDA', 'gocmen', 'ilik'],
      });
      expect(placeholder).toMatch(/ara/i);
      for (const [query, items] of Object.entries(results)) {
        expect(
          items.map(({ url }) => url),
          query,
        ).toEqual(['/yurtdisinda-yasam/']);
      }
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
  });
});
