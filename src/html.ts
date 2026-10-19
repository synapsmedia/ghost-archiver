import * as cheerio from 'cheerio';
import type { AnyNode, Comment, Element } from 'domhandler';
import { REPLAY_SCRIPT_PATH } from './comments.js';
import { rewriteCss, type LocalizeAsset } from './css.js';
import { END_MARKER, insertFullContent, type GatedEntry } from './gated.js';
import { looksLikeFile, pagePath, relativeHref, type ArchivePath, type Site } from './site.js';

/** Scripts and elements that need a running Ghost. They are removed from every page. */
const DEAD_SELECTORS = [
  'script[data-ghost][data-key]', // Portal: sign-up, sign-in, account
  'script[src^="https://js.stripe.com/"]',
  'script[data-sodo-search]', // Ghost search, replaced by Pagefind
  'script[data-announcement-bar]', // fetches /members/api/announcement/
  'script[data-ghost-admin-toolbar]',
  'script[src*="/public/ghost-stats"]',
  'script[src*="/public/member-attribution"]',
  'script[data-stringify-payload]', // Ghost's Tinybird analytics
  'link[rel="amphtml"]',
  'link[rel="webmention"]',
  'link[rel="pingback"]',
  'a[href^="#/portal"]',
  'form[data-members-form]',
].join(',');

/** Ghost's comments app and comment-count script; replayed read-only, or removed with `comments: false`. */
const COMMENT_SCRIPTS = 'script[data-ghost-comments], script[data-ghost-comments-counts-api]';

/** Attributes that wire an element to Portal or the members API; the element is removed. */
const DEAD_ATTRIBUTE_PREFIXES = ['data-portal', 'data-members-'];

/** `<link rel>` values whose target is a file the page needs. */
const ASSET_RELS = new Set([
  'stylesheet',
  'icon',
  'shortcut',
  'apple-touch-icon',
  'apple-touch-icon-precomposed',
  'mask-icon',
  'manifest',
  'preload',
  'prefetch',
  'modulepreload',
]);

/** `[attribute]` pairs holding a single URL to a file. */
const ASSET_ATTRIBUTES: [string, string][] = [
  ['script[src]', 'src'],
  ['img[src]', 'src'],
  ['img[data-src]', 'data-src'],
  ['source[src]', 'src'],
  ['video[src]', 'src'],
  ['video[poster]', 'poster'],
  ['audio[src]', 'src'],
  ['track[src]', 'src'],
  ['input[type="image"][src]', 'src'],
  ['embed[src]', 'src'],
  ['object[data]', 'data'],
  ['[data-bg]', 'data-bg'],
  ['[data-background-image]', 'data-background-image'],
];

const SRCSET_ATTRIBUTES: [string, string][] = [
  ['img[srcset]', 'srcset'],
  ['img[data-srcset]', 'data-srcset'],
  ['source[srcset]', 'srcset'],
  ['source[data-srcset]', 'data-srcset'],
];

const SOCIAL_IMAGE_META = [
  'meta[property="og:image"]',
  'meta[name="twitter:image"]',
  'meta[property="twitter:image"]',
].join(',');

export interface PageInfo {
  /** Ghost's Content API key and URL, read from the Portal or search script before removal. */
  contentApiKey?: string;
  contentApiUrl?: string;
  generator?: string;
  title?: string;
  /** RSS feeds the page links to. */
  feeds: URL[];
  /** Id of the post whose comments this page shows, when it has Ghost's comments. */
  commentsPostId?: string;
  /** Posts whose comment count this page shows. */
  commentCountIds: string[];
  /** The comments app's tag as Ghost wrote it, for adding comments to gated posts. */
  commentsTemplate?: CommentsTemplate;
  /** For gated posts: whether the full content replaced the teaser. */
  fullContent?: 'inserted' | 'not-found';
}

export interface CommentsTemplate {
  script: string;
  /** Selector of the element the theme puts the comments app in, e.g. `div.gh-comments`. */
  container?: string;
  /** Whether that element sits inside the post's `<article>` (otherwise it follows it). */
  insideArticle: boolean;
}

export interface ProcessHtmlOptions {
  site: Site;
  /** Public URL the HTML was fetched from. */
  url: URL;
  /** Where the page lives in the archive. */
  archivePath: ArchivePath;
  localize: LocalizeAsset;
  /** Called for every internal page the HTML links to. */
  onPage: (url: URL) => void;
  /**
   * `relative` (default) links like `../about/`, so the archive works under
   * any path. `root` links like `/about/`; used for `404.html`, which is
   * served for every missing URL at any depth.
   */
  links?: 'relative' | 'root';
  /**
   * The page is a post or a page, so it goes into the search index. Themes
   * that use Ghost's `{{body_class}}` say so themselves; this covers the rest.
   */
  isEntry?: boolean;
  /** Keep Ghost's comments, replayed read-only from the archive. */
  comments?: boolean;
  /** For members-only and paid posts with `--include-gated-content`: the full content. */
  gated?: GatedEntry;
  /** Ghost leaves the comments app out of pages the visitor can't access; this puts it back on gated posts. */
  commentsTemplate?: CommentsTemplate;
}

/** Rewrites one Ghost page into its archived form. */
export async function processHtml(
  html: string,
  options: ProcessHtmlOptions,
): Promise<{ html: string; info: PageInfo }> {
  const { site, url, archivePath } = options;
  const withFullContent = options.gated ? insertFullContent(html, options.gated) : null;
  const $ = cheerio.load(withFullContent ?? html);
  const info = readPageInfo($, site, url);
  if (options.gated) {
    info.fullContent = withFullContent ? 'inserted' : 'not-found';
    if (withFullContent) {
      openPaywall($, options.gated, options.comments === true ? options.commentsTemplate : undefined);
    }
  }
  const hadSearch = $('script[data-sodo-search]').length > 0 || $('[data-ghost-search]').length > 0;

  const comments = options.comments === true;
  removeDeadFeatures($, comments);
  if (comments) readComments($, info);

  const href = (to: ArchivePath): string =>
    options.links === 'root' ? site.basePath + to : relativeHref(archivePath, to);
  const resolve = (value: string): URL | null => site.resolve(value, url);
  const tasks: Promise<void>[] = [];

  const localizeAttribute = (el: AnyNode, attr: string) => {
    const value = $(el).attr(attr);
    const target = value ? resolve(value) : null;
    if (!target) return;
    // The comments app is always copied, even with external files off: it is
    // loaded by a version range, and replay needs the exact version saved.
    const force = comments && $(el).is('script[data-ghost-comments]');
    tasks.push(
      options.localize(target, force ? { force } : undefined).then((archived) => {
        if (archived !== null) $(el).attr(attr, href(archived) + suffix(site, target));
      }),
    );
  };

  // Links: internal pages are queued and made relative; internal files are archived.
  $('a[href], area[href]').each((_, el) => {
    const target = resolve($(el).attr('href')!);
    if (!target || !site.isInternal(target) || site.shouldSkip(target)) return;
    const rel = site.relPath(target);
    if (looksLikeFile(rel)) {
      localizeAttribute(el, 'href');
      return;
    }
    options.onPage(target);
    $(el).attr('href', href(pagePath(rel)) + target.hash);
  });

  $('link[href]').each((_, el) => {
    const rels = ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/);
    if (rels.includes('alternate')) {
      // Alternates (RSS, Ghost's Markdown copies) keep their absolute URL; the
      // target is archived at that same URL.
      const alternate = resolve($(el).attr('href')!);
      if (!alternate || !site.isInternal(alternate) || site.shouldSkip(alternate)) return;
      if (looksLikeFile(site.relPath(alternate))) tasks.push(options.localize(alternate).then(() => {}));
      else info.feeds.push(alternate);
      return;
    }
    if (rels.includes('next') || rels.includes('prev')) {
      const page = resolve($(el).attr('href')!);
      if (page && site.isInternal(page) && !site.shouldSkip(page)) {
        options.onPage(page);
        $(el).attr('href', href(pagePath(site.relPath(page))));
      }
      return;
    }
    if (rels.some((rel) => ASSET_RELS.has(rel))) localizeAttribute(el, 'href');
  });

  for (const [selector, attr] of ASSET_ATTRIBUTES) {
    $(selector).each((_, el) => localizeAttribute(el, attr));
  }

  for (const [selector, attr] of SRCSET_ATTRIBUTES) {
    $(selector).each((_, el) => {
      const value = $(el).attr(attr)!;
      if (value.includes('data:')) return;
      tasks.push(
        rewriteSrcset(value, resolve, options.localize, href, site).then((rewritten) => {
          $(el).attr(attr, rewritten);
        }),
      );
    });
  }

  // Social images must stay absolute; point them at the archived copy on the site.
  $(SOCIAL_IMAGE_META).each((_, el) => {
    const value = $(el).attr('content');
    const target = value ? resolve(value) : null;
    if (!target) return;
    tasks.push(
      options.localize(target).then((archived) => {
        if (archived !== null) $(el).attr('content', site.urlFor(archived).href);
      }),
    );
  });

  const cssFrom = options.links === 'root' ? '' : archivePath;
  const rootify = (css: string) =>
    options.links === 'root' ? css.replace(/url\((['"]?)(?!\/|[a-z]+:)/gi, `url($1${site.basePath}`) : css;
  $('[style]').each((_, el) => {
    const style = $(el).attr('style')!;
    if (!/url\(/i.test(style)) return;
    tasks.push(
      rewriteCss(style, url, cssFrom, site.resolve.bind(site), options.localize).then((css) => {
        $(el).attr('style', rootify(css));
      }),
    );
  });
  $('style').each((_, el) => {
    const style = $(el).html() ?? '';
    if (!/url\(|@import/i.test(style)) return;
    tasks.push(
      rewriteCss(style, url, cssFrom, site.resolve.bind(site), options.localize).then((css) => {
        $(el).text(rootify(css));
      }),
    );
  });

  await Promise.all(tasks);

  markForSearch($, options.isEntry === true);

  const firstCommentScript = $(COMMENT_SCRIPTS).first();
  if (firstCommentScript.length) {
    // Must run before comments-ui and the count script, which are deferred.
    firstCommentScript.before(`<script src="${href(REPLAY_SCRIPT_PATH)}"></script>`);
  }

  if (hadSearch) {
    $('body').append(
      `<script defer src="${href('_archive/search.js')}" data-base-url="${site.basePath}"></script>`,
    );
  }
  return { html: $.html(), info };
}

function readPageInfo($: cheerio.CheerioAPI, site: Site, url: URL): PageInfo {
  const info: PageInfo = { feeds: [], commentCountIds: [] };
  const keyed = $('script[data-sodo-search][data-key], script[data-ghost][data-key]').first();
  const key = keyed.attr('data-key');
  if (key) info.contentApiKey = key;
  const api = $('script[data-ghost][data-api]').first().attr('data-api');
  if (api) {
    const resolved = site.resolve(api, url);
    if (resolved) info.contentApiUrl = resolved.href;
  }
  const app = $('script[data-ghost-comments]').first();
  if (app.length) {
    const parent = app.parent();
    const tag = parent.prop('tagName')?.toLowerCase();
    const classes = (parent.attr('class') ?? '').split(/\s+/).filter((name) => /^[\w-]+$/.test(name));
    info.commentsTemplate = {
      script: $.html(app),
      ...(tag && tag !== 'body' && classes.length ? { container: [tag, ...classes].join('.') } : {}),
      insideArticle: app.closest('article').length > 0 && !parent.is('article'),
    };
  }
  const generator = $('meta[name="generator"]').attr('content');
  if (generator) info.generator = generator;
  const title = $('meta[property="og:site_name"]').attr('content') ?? $('title').first().text();
  if (title) info.title = title.trim();
  return info;
}

function removeDeadFeatures($: cheerio.CheerioAPI, comments: boolean): void {
  $(DEAD_SELECTORS).remove();
  if (!comments) {
    $(COMMENT_SCRIPTS).remove();
    // Comment counts are filled in by a script that needs the members API.
    $('[data-ghost-comment-count]').remove();
  }
  $('*').each((_, el) => {
    const attribs = (el as Element).attribs ?? {};
    if (
      Object.keys(attribs).some((name) => DEAD_ATTRIBUTE_PREFIXES.some((prefix) => name.startsWith(prefix)))
    ) {
      $(el).remove();
    }
  });
  // Ghost's paywall box: what's left after its buttons go is the "Already have an account?" line.
  $('.gh-post-upgrade-cta p').remove();
}

/**
 * After the full content: removes the paywall box (Ghost's default, or a
 * theme's own if it links to Portal) and, when comments are kept, adds the
 * comments app Ghost left out because the visitor had no access.
 */
function openPaywall($: cheerio.CheerioAPI, gated: GatedEntry, template?: CommentsTemplate): void {
  const marker = $('*')
    .contents()
    .filter((_, node) => node.type === 'comment' && (node as Comment).data === END_MARKER)
    .first();
  const box = marker.next();
  if (
    box.is('.gh-post-upgrade-cta, [data-portal]') ||
    box.find('[data-portal], a[href^="#/portal"]').length
  ) {
    box.remove();
  }
  if (template && $('script[data-ghost-comments]').length === 0) {
    const app = $(template.script).attr('data-post-id', gated.id);
    let container = template.container ? $(template.container).first() : $();
    if (!container.length) {
      // Themes usually leave the wrapper out too; rebuild it where other posts have it.
      const [tag = 'div', ...classes] = (template.container ?? 'div').split('.');
      container = $(`<${tag}></${tag}>`);
      if (classes.length) container.attr('class', classes.join(' '));
      const article = marker.closest('article');
      if (!template.insideArticle && article.length) article.after(container);
      else marker.parent().after(container);
    }
    container.append(app);
  }
  marker.remove();
}

function readComments($: cheerio.CheerioAPI, info: PageInfo): void {
  const app = $('script[data-ghost-comments]').first();
  const postId = app.attr('data-post-id');
  if (postId) info.commentsPostId = postId;
  // Without an admin URL, comments-ui doesn't load Ghost Admin's sign-in check.
  app.removeAttr('data-admin');
  $('[data-ghost-comment-count]').each((_, el) => {
    const id = $(el).attr('data-ghost-comment-count');
    if (id) info.commentCountIds.push(id);
  });
}

/**
 * Only posts and pages go into the search index, and only their article:
 * archives, tag and author listings would just repeat them.
 */
function markForSearch($: cheerio.CheerioAPI, isEntry: boolean): void {
  const body = $('body');
  const classes = (body.attr('class') ?? '').split(/\s+/);
  if (!isEntry && !classes.includes('post-template') && !classes.includes('page-template')) return;
  const target = [$('article').first(), $('main').first(), body].find((candidate) => candidate.length > 0)!;
  target.attr('data-pagefind-body', '');
  // Bylines, dates and share buttons would otherwise start every search excerpt.
  target
    .find('aside, nav, form, footer, button, time, [class*="byline"], [class*="-meta"]')
    .attr('data-pagefind-ignore', '');
}

async function rewriteSrcset(
  value: string,
  resolve: (value: string) => URL | null,
  localize: LocalizeAsset,
  href: (to: ArchivePath) => string,
  site: Site,
): Promise<string> {
  const candidates = value
    .split(',')
    .map((candidate) => candidate.trim())
    .filter(Boolean);
  const rewritten = await Promise.all(
    candidates.map(async (candidate) => {
      const [src, ...descriptor] = candidate.split(/\s+/);
      const target = src ? resolve(src) : null;
      const archived = target ? await localize(target) : null;
      if (!target || archived === null) return candidate;
      return [href(archived) + suffix(site, target), ...descriptor].join(' ');
    }),
  );
  return rewritten.join(', ');
}

/** Internal file URLs keep their query string (Ghost's `?v=` cache busters) and fragment. */
function suffix(site: Site, url: URL): string {
  return (site.isInternal(url) ? url.search : '') + url.hash;
}
