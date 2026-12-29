import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Assets } from './assets.js';
import { COMMENTS_DIR, CommentsCapture, REPLAY_SCRIPT_PATH } from './comments.js';
import {
  contentApiBase,
  readContentApi,
  readSitemaps,
  type ContentResource,
  type ExpectedContent,
} from './discover.js';
import { Fetcher } from './fetcher.js';
import { readGatedContent, type GatedEntry } from './gated.js';
import { adminGet } from './admin-api.js';
import { compileInjection } from './inject.js';
import { retargetFiles } from './retarget.js';
import { readThemeAssets } from './theme.js';
import { Uploads } from './uploads.js';
import { rewriteMarkdown } from './markdown.js';
import { processHtml, type CommentsTemplate, type PageInfo } from './html.js';
import { silentLogger, type Logger } from './log.js';
import {
  FORMAT_VERSION,
  MANIFEST_PATH,
  writeManifest,
  type Completeness,
  type Manifest,
  type Warning,
} from './manifest.js';
import type { ArchiveOptions } from './options.js';
import { contentTypeFor, Output } from './output.js';
import { WorkQueue } from './queue.js';
import {
  dedupeRedirects,
  parseGhostRedirects,
  redirectPages,
  toRedirectsFile,
  type Redirect,
} from './redirects.js';
import { Referrers } from './referrers.js';
import { buildSearch } from './search.js';
import { filePathFor, looksLikeFile, pagePath, Site, type ArchivePath } from './site.js';
import { USER_AGENT, VERSION } from './version.js';

const REPLAY_SCRIPT = new URL('../runtime/comments-replay.js', import.meta.url);
const LLMS_FILES = ['llms.txt', 'llms-full.txt', '.well-known/llms.txt', '.well-known/llms-full.txt'];

export interface ArchiveResult {
  /** Every post, page, tag and author that should exist was archived. */
  complete: boolean;
  outDir: string;
  manifest: Omit<Manifest, 'files'>;
}

type PageState = 'archived' | 'redirect' | 'missing' | 'failed';

/**
 * Archives a Ghost site into `options.outDir`. Never writes to the site: it
 * only reads pages, files and the public Content API.
 */
export async function archive(options: ArchiveOptions, log: Logger = silentLogger): Promise<ArchiveResult> {
  const started = Date.now();
  const site = new Site(options.siteUrl, options.ghostUrl);
  const output = new Output(path.resolve(options.outDir));
  await output.prepare();

  const referrers = new Referrers(site);
  const warnings: Warning[] = [];
  const warn = (message: string, fields: Record<string, unknown> = {}) => {
    warnings.push({ message, ...fields });
    const foundOn = typeof fields.url === 'string' ? referrers.get(fields.url) : [];
    log.warn(message, foundOn.length ? { ...fields, foundOn } : fields);
  };
  const fetcher = new Fetcher(site, { userAgent: USER_AGENT, timeoutMs: options.requestTimeoutMs, log });
  if (options.contentDir) {
    const stat = await fs.stat(options.contentDir).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`--content-dir ${options.contentDir} is not a directory`);
  }
  const uploads = new Uploads(site, {
    ...(options.contentUrl ? { contentUrl: options.contentUrl } : {}),
    ...(options.contentDir ? { contentDir: options.contentDir } : {}),
  });
  const assets = new Assets(site, fetcher, output, uploads, {
    localizeExternal: options.localizeExternalAssets,
    concurrency: options.concurrency * 2,
    log,
    warn,
    onReference: (target, from) => referrers.add(target, from),
  });

  const pages = new Map<ArchivePath, PageState>();
  const crawlRedirects: Redirect[] = [];
  /** Non-HTML responses stored at page URLs (feeds), which need a Content-Type rule. */
  const typedPages = new Map<ArchivePath, string>();
  const seen = new Set<ArchivePath>();
  let home: PageInfo | undefined;
  let archivedCount = 0;
  /** Posts with Ghost's comments, and the page each was found on. */
  const commentPosts = new Map<string, string>();
  const commentCountIds = new Set<string>();

  /** Members-only and paid posts and pages, with their full content (`--include-gated-content`). */
  let gated = new Map<ArchivePath, GatedEntry>();
  const deferred: ArchivePath[] = [];
  let gatedPhase = false;
  /** The gated ones whose page got the full content. */
  const fullContent = new Map<ArchivePath, GatedEntry>();
  let commentsTemplate: CommentsTemplate | undefined;

  const inject = options.injection ? compileInjection(options.injection) : null;
  const injectionMissed: string[] = [];
  const injectPage = (html: string, url: URL): string => {
    if (!inject) return html;
    const injected = inject(html);
    if (injected !== null) return injected;
    injectionMissed.push(url.href);
    return html;
  };

  const enqueue = (url: URL) => {
    if (!site.isInternal(url) || site.shouldSkip(url)) return;
    const rel = site.relPath(url);
    if (looksLikeFile(rel)) return; // files are archived by Assets when something references them
    const key = pagePath(rel);
    if (seen.has(key)) return;
    seen.add(key);
    // Gated posts wait until the rest is done, so the comments app's tag is known by then.
    if (gated.has(key) && !gatedPhase) deferred.push(key);
    else queue.push(key);
  };

  const archivePage = async (key: ArchivePath): Promise<void> => {
    const url = site.urlFor(key);
    const fetched = await fetcher.get(url);
    if (fetched.redirectTo) {
      const target = fetched.redirectTo;
      const internal = site.isInternal(target);
      crawlRedirects.push({
        from: '/' + key,
        to: internal ? '/' + site.relPath(target) + target.search : target.href,
        permanent: fetched.status === 301 || fetched.status === 308,
        source: 'crawl',
      });
      pages.set(key, 'redirect');
      if (internal) enqueue(target);
      return;
    }
    if (fetched.status !== 200) {
      await fetched.response.body?.cancel();
      pages.set(key, fetched.status === 404 ? 'missing' : 'failed');
      warn('page not archived', { url: url.href, status: fetched.status });
      return;
    }
    const contentType = fetched.contentType.split(';')[0]!.trim();
    if (contentType !== 'text/html') {
      await output.write(filePathFor(key), Buffer.from(await fetched.response.arrayBuffer()), contentType);
      typedPages.set(key, fetched.contentType);
      pages.set(key, 'archived');
      return;
    }
    const result = await processHtml(await fetched.response.text(), {
      site,
      url,
      archivePath: key,
      comments: options.comments,
      ...(gated.has(key) ? { gated: gated.get(key)! } : {}),
      ...(commentsTemplate ? { commentsTemplate } : {}),
      localize: (target, localizeOptions) => {
        referrers.add(target, url.href);
        return assets.localize(target, localizeOptions);
      },
      onPage: (target) => {
        referrers.add(target, url.href);
        enqueue(target);
      },
    });
    for (const feed of result.info.feeds) enqueue(feed);
    if (result.info.commentsPostId) commentPosts.set(result.info.commentsPostId, url.href);
    for (const id of result.info.commentCountIds) commentCountIds.add(id);
    if (key === '') home = result.info;
    commentsTemplate ??= result.info.commentsTemplate;
    if (result.info.fullContent === 'inserted') fullContent.set(key, gated.get(key)!);
    if (result.info.fullContent === 'not-found') {
      warn('full content not inserted; the teaser is kept', {
        url: url.href,
        reason: "the theme's paywall output wasn't recognized",
      });
    }
    await output.write(filePathFor(key), injectPage(result.html, url), 'text/html');
    pages.set(key, 'archived');
    if (++archivedCount % 25 === 0) {
      log.info('progress', { pages: archivedCount, queued: queue.pending, assets: assets.stats });
    }
  };

  const queue = new WorkQueue<ArchivePath>(options.concurrency, async (key) => {
    try {
      await archivePage(key);
    } catch (err) {
      pages.set(key, 'failed');
      warn('page failed', { url: site.urlFor(key).href, reason: (err as Error).message });
    }
  });

  // 1. The home page first: it confirms this is a Ghost site and carries the Content API key.
  log.info('archiving', { site: site.url.href, ghost: site.upstream.origin });
  seen.add('');
  await archivePage('');
  if (pages.get('') !== 'archived') throw new Error(`Home page of ${site.url.href} could not be archived`);
  if (!home?.generator?.startsWith('Ghost'))
    warn('home page has no Ghost generator tag; is this a Ghost site?');

  // 2. Everything that should exist: the Content API, else the sitemap.
  const sitemaps = await readSitemaps(site, fetcher, log);
  let expected: ExpectedContent | null = null;
  const contentApiKey = options.contentApiKey ?? home?.contentApiKey;
  if (contentApiKey) {
    try {
      expected = await readContentApi(site, fetcher, {
        key: contentApiKey,
        ...(home?.contentApiUrl ? { apiUrl: home.contentApiUrl } : {}),
      });
    } catch (err) {
      warn('Content API not readable; checking completeness against the sitemap', {
        reason: (err as Error).message,
      });
    }
  } else {
    warn('no Content API key found; checking completeness against the sitemap');
  }
  if (options.includeGatedContent) {
    if (!options.adminApiKey) throw new Error('--include-gated-content needs --admin-api-key');
    // Asked for explicitly, so failing to read it fails the run instead of archiving teasers.
    gated = await readGatedContent(site, fetcher, {
      adminApiKey: options.adminApiKey,
      ...(contentApiKey ? { contentApiKey } : {}),
      ...(home?.contentApiUrl ? { contentApiUrl: home.contentApiUrl } : {}),
    });
    log.info('gated content', { entries: gated.size });
  }
  for (const url of sitemaps.pages) enqueue(url);
  for (const urls of Object.values(expected ?? {})) urls.forEach(enqueue);
  enqueue(site.urlFor('rss/'));

  // 3. The 404 page, served by hosts for every missing URL, so its links are root-relative.
  await archiveNotFoundPage(site, fetcher, output, assets, enqueue, referrers, injectPage, warn);

  // 4. Crawl, then the gated posts and pages.
  await queue.run();
  gatedPhase = true;
  for (const key of deferred) queue.push(key);
  await queue.run();
  log.info('crawled', { pages: pages.size, assets: assets.stats });

  // 5. Files stored exactly as Ghost serves them.
  for (const url of [...sitemaps.files, site.urlFor('robots.txt')]) {
    await saveRaw(url, site, fetcher, output, warn);
  }
  // Ghost's files for AI tools (6.x): Markdown with absolute links, whose images are archived too.
  for (const file of LLMS_FILES) {
    const url = site.urlFor(file);
    const fetched = await fetcher.get(url);
    if (fetched.status !== 200) {
      await fetched.response.body?.cancel();
      continue; // older Ghost versions don't have them
    }
    const text = await rewriteMarkdown(await fetched.response.text(), url, site, (target) => {
      referrers.add(target, url.href);
      return assets.localize(target);
    });
    await output.write(file, text, fetched.contentType.split(';')[0]!.trim() || 'text/plain');
  }
  // Browsers ask for it without a link; Ghost redirects it to the uploaded icon, which Assets follows.
  await assets.localize(site.urlFor('favicon.ico'));

  // Every upload, not just the ones pages use (--include-all-uploads).
  let allUploads = 0;
  if (options.includeAllUploads) {
    for await (const upload of uploads.all()) {
      if (output.files.has(upload.archivePath)) continue;
      await output.copyFile(upload.file, upload.archivePath, contentTypeFor(upload.file));
      allUploads++;
    }
    log.info('all uploads included', { added: allUploads });
  }

  // The theme's own files, for whatever its scripts load that no page links to.
  let themeFiles = 0;
  if (options.adminApiKey && options.themeFiles) {
    try {
      const theme = await readThemeAssets(site, fetcher, options.adminApiKey);
      for (const file of theme.files) {
        if (output.files.has(file.archivePath)) continue;
        await output.write(file.archivePath, Buffer.from(file.data), contentTypeFor(file.archivePath));
        themeFiles++;
      }
      log.info('theme files', { theme: theme.name, added: themeFiles, inTheme: theme.files.length });
    } catch (err) {
      warn('theme files not added', { reason: keyHint((err as Error).message) });
    }
  }

  // 6. Redirects and content types for the host.
  const ghostRedirects = await loadRedirects(site, fetcher, options, warn);
  const allRedirects = dedupeRedirects([
    ...ghostRedirects,
    ...crawlRedirects.filter((r) => !isTrailingSlashRedirect(r)),
  ]);
  const { lines, unconverted } = toRedirectsFile(allRedirects, site.basePath);
  if (lines.length) await output.write('_redirects', lines.join('\n') + '\n', 'text/plain');
  for (const page of redirectPages(allRedirects, site.url)) {
    const file = filePathFor(page.archivePath);
    if (!output.files.has(file)) await output.write(file, page.html, 'text/html');
  }
  await output.write(
    '_archive/redirects.json',
    JSON.stringify(allRedirects, null, 2) + '\n',
    'application/json',
  );
  if (typedPages.size) {
    const headers = [...typedPages].map(([key, type]) => `${site.basePath}${key}\n  Content-Type: ${type}`);
    await output.write('_headers', headers.join('\n') + '\n', 'text/plain');
  }

  // 7. Comments, saved for the replay script.
  const commentCount =
    options.comments && (commentPosts.size || commentCountIds.size)
      ? await archiveComments(site, fetcher, output, assets, commentPosts, commentCountIds, options, warn, {
          ...(contentApiKey ? { key: contentApiKey } : {}),
          apiUrl: home?.contentApiUrl ?? site.urlFor('ghost/api/content/').href,
        })
      : 0;

  // 8. Search, which needs the Content API.
  let searchPages = 0;
  if (expected && contentApiKey) {
    const search = await buildSearch(site, fetcher, output, {
      contentApiUrl: contentApiBase(site, home?.contentApiUrl),
      contentApiKey,
      isArchived: (page) => pages.get(page) === 'archived' || pages.get(page) === 'redirect',
      fullContent,
      localizeImage: (image, page) => {
        referrers.add(image, page.href);
        return assets.localize(image);
      },
    });
    searchPages = search.pages;
    log.info('search index', { pages: searchPages });
  } else {
    warn("no search: the index is built from the Content API, which couldn't be read");
  }

  // 9. Moving absolute URLs to where the archive will be served.
  const targetUrl = options.targetUrl ? new Site(options.targetUrl, options.targetUrl).url : site.url;
  if (targetUrl.href !== site.url.href) {
    const changed = await retargetFiles(output, site.url, targetUrl);
    log.info('retargeted', { to: targetUrl.href, files: changed.length });
  }

  // 10. Completeness and the manifest.
  if (injectionMissed.length) {
    warn('injection not added: search text not found', {
      pages: injectionMissed.length,
      examples: injectionMissed.slice(0, 10),
    });
  }
  const completeness = checkCompleteness(site, pages, expected, sitemaps.pages);
  // Every page has been read by now, so this lists all the places a broken link was found.
  for (const warning of warnings) {
    const foundOn = typeof warning.url === 'string' ? referrers.get(warning.url) : [];
    if (foundOn.length) warning.foundOn = foundOn;
  }
  const states = [...pages.values()];
  const files = [...output.files.values()];
  const manifest: Omit<Manifest, 'files'> = {
    format: FORMAT_VERSION,
    generator: { name: 'ghost-archiver', version: VERSION },
    createdAt: new Date().toISOString(),
    site: {
      url: site.url.href,
      ...(home?.title ? { title: home.title } : {}),
      ...(home?.generator ? { ghostVersion: home.generator.replace(/^Ghost\s*/, '') } : {}),
    },
    archiveUrl: targetUrl.href,
    options: {
      localizeExternalAssets: options.localizeExternalAssets,
      comments: options.comments,
      includeGatedContent: options.includeGatedContent,
      ...(options.injection ? { injection: options.injection } : {}),
    },
    stats: {
      pages: states.filter((s) => s === 'archived').length,
      redirects: states.filter((s) => s === 'redirect').length,
      missingPages: states.filter((s) => s === 'missing').length,
      failedPages: states.filter((s) => s === 'failed').length,
      assets: assets.stats.internal,
      externalAssets: assets.stats.external,
      failedAssets: assets.stats.failed,
      searchPages,
      fullContent: fullContent.size,
      themeFiles,
      uploads: assets.stats.uploadsFromDisk + assets.stats.uploadsDownloaded + allUploads,
      uploadsFromContentDir: assets.stats.uploadsFromDisk + allUploads,
      comments: commentCount,
      files: files.length,
      bytes: files.reduce((sum, file) => sum + file.size, 0),
      durationMs: Date.now() - started,
    },
    completeness,
    redirects: { converted: allRedirects.length - unconverted.length, unconverted },
    warnings,
  };
  await writeManifest(output, manifest);
  log.info('archive written', { out: output.dir, manifest: MANIFEST_PATH, ...manifest.stats });

  return { complete: completeness.archived === completeness.expected, outDir: output.dir, manifest };
}

async function archiveNotFoundPage(
  site: Site,
  fetcher: Fetcher,
  output: Output,
  assets: Assets,
  enqueue: (url: URL) => void,
  referrers: Referrers,
  injectPage: (html: string, url: URL) => string,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): Promise<void> {
  const url = site.urlFor(`ghost-archiver-missing-${randomBytes(6).toString('hex')}/`);
  const fetched = await fetcher.get(url);
  if (fetched.status !== 404 || !fetched.contentType.includes('text/html')) {
    await fetched.response.body?.cancel();
    warn('no 404 page archived', { status: fetched.status });
    return;
  }
  const { html } = await processHtml(await fetched.response.text(), {
    site,
    url,
    archivePath: '',
    localize: (target, localizeOptions) => {
      referrers.add(target, '404 page');
      return assets.localize(target, localizeOptions);
    },
    onPage: (target) => {
      referrers.add(target, '404 page');
      enqueue(target);
    },
    links: 'root',
  });
  await output.write('404.html', injectPage(html, url), 'text/html');
}

/** Saves every post's comments, the comment counts and the settings comments-ui reads. Returns the number of comments. */
async function archiveComments(
  site: Site,
  fetcher: Fetcher,
  output: Output,
  assets: Assets,
  posts: Map<string, string>,
  countIds: Set<string>,
  options: ArchiveOptions,
  warn: (message: string, fields?: Record<string, unknown>) => void,
  api: { key?: string; apiUrl: string },
): Promise<number> {
  const capture = new CommentsCapture(site, fetcher, assets.localize);
  let total = 0;
  const queue = new WorkQueue<[string, string]>(options.concurrency, async ([postId, pageUrl]) => {
    try {
      const comments = await capture.post(postId);
      total += comments.total;
      await output.write(`${COMMENTS_DIR}${postId}.json`, JSON.stringify(comments), 'application/json');
    } catch (err) {
      warn('comments not archived', { url: pageUrl, reason: (err as Error).message });
    }
  });
  for (const entry of posts) queue.push(entry);
  await queue.run();

  try {
    const counts = await capture.counts([...new Set([...posts.keys(), ...countIds])]);
    await output.write(`${COMMENTS_DIR}counts.json`, JSON.stringify(counts), 'application/json');
  } catch (err) {
    warn('comment counts not archived', { reason: (err as Error).message });
  }
  if (posts.size && api.key) {
    try {
      const settings = await capture.settings(api.apiUrl, api.key);
      await output.write(`${COMMENTS_DIR}settings.json`, JSON.stringify(settings), 'application/json');
    } catch (err) {
      warn('settings for comments not archived', { reason: (err as Error).message });
    }
  }
  await output.write(REPLAY_SCRIPT_PATH, await fs.readFile(REPLAY_SCRIPT), 'text/javascript');
  return total;
}

async function saveRaw(
  url: URL,
  site: Site,
  fetcher: Fetcher,
  output: Output,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): Promise<void> {
  const fetched = await fetcher.get(url);
  if (fetched.status !== 200) {
    await fetched.response.body?.cancel();
    warn('file not archived', { url: url.href, status: fetched.status });
    return;
  }
  const contentType = fetched.contentType.split(';')[0]!.trim() || 'application/octet-stream';
  await output.write(
    filePathFor(site.relPath(url)),
    Buffer.from(await fetched.response.arrayBuffer()),
    contentType,
  );
}

/** From the given file, else from Ghost when there's an Admin API key, else none. */
async function loadRedirects(
  site: Site,
  fetcher: Fetcher,
  options: ArchiveOptions,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): Promise<Redirect[]> {
  if (options.redirectsFile) {
    return parseGhostRedirects(await fs.readFile(options.redirectsFile, 'utf8'), options.redirectsFile);
  }
  if (!options.adminApiKey) return [];
  try {
    const fetched = await adminGet(site, fetcher, options.adminApiKey, 'redirects/download/');
    return parseGhostRedirects(await fetched.response.text());
  } catch (err) {
    warn('redirects not read from Ghost', { reason: keyHint((err as Error).message) });
    return [];
  }
}

/** Ghost lets integration keys read posts but not themes or redirects; staff tokens can. */
function keyHint(reason: string): string {
  return reason.includes('HTTP 403')
    ? `${reason}: integration keys can't read themes or redirects; use an Administrator's staff access token`
    : reason;
}

/** Ghost's own `/slug` → `/slug/` redirects; static hosts already do this for directories. */
function isTrailingSlashRedirect(redirect: Redirect): boolean {
  return redirect.to === redirect.from + '/';
}

function checkCompleteness(
  site: Site,
  pages: Map<ArchivePath, PageState>,
  expected: ExpectedContent | null,
  sitemapPages: URL[],
): Completeness {
  const groups: [ContentResource | 'pages-in-sitemap', URL[]][] = expected
    ? (Object.entries(expected) as [ContentResource, URL[]][])
    : [['pages-in-sitemap', sitemapPages]];
  const completeness: Completeness = {
    source: expected ? 'content-api' : 'sitemap',
    expected: 0,
    archived: 0,
    missing: {},
  };
  for (const [group, urls] of groups) {
    for (const url of urls) {
      completeness.expected++;
      if (pages.get(pagePath(site.relPath(url))) === 'archived') {
        completeness.archived++;
      } else {
        (completeness.missing[group] ??= []).push(url.href);
      }
    }
  }
  return completeness;
}
