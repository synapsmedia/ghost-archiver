import { parseArgs } from 'node:util';
import fs from 'node:fs';
import type { Injection } from './inject.js';
import type { LogFormat } from './log.js';

export interface ArchiveOptions {
  /** The site's public, canonical URL. Links and URLs in the archive are based on it. */
  siteUrl: URL;
  /** Where the archiver reaches Ghost. Defaults to the site URL. */
  ghostUrl: URL;
  /** Where the archive will be served. Defaults to the site URL. */
  targetUrl?: URL;
  outDir: string;
  concurrency: number;
  localizeExternalAssets: boolean;
  /** Keep Ghost's comments, replayed read-only. */
  comments: boolean;
  /** Archive members-only and paid posts with their full content, read through the Admin API. */
  includeGatedContent: boolean;
  /**
   * `<id>:<secret>`: an integration's Admin API key or an Administrator's staff
   * token. Used read-only, for gated content, theme files and redirects.
   * Never logged or written to the archive.
   */
  adminApiKey?: string;
  /** With an Admin API key: add every file in the active theme's `assets/` folder. */
  themeFiles: boolean;
  /** A local copy of Ghost's content folder; uploaded files are copied from it instead of downloaded. */
  contentDir?: string;
  /** Where the site's uploads are served, if not at `<site-url>content/` (e.g. a CDN). */
  contentUrl?: URL;
  /** Copy every upload in the content folder, not only the ones pages use. */
  includeAllUploads: boolean;
  /** HTML added to every archived page; see inject.ts. */
  injection?: Injection;
  /** Ghost's `redirects.json` or `redirects.yaml`, when the host has it. */
  redirectsFile?: string;
  /** Content API key; read from the site's pages when not given. */
  contentApiKey?: string;
  requestTimeoutMs: number;
}

export interface CliOptions {
  archive: ArchiveOptions;
  logFormat: LogFormat;
  debug: boolean;
}

export const HELP = `Usage: ghost-archiver --site-url <url> [options]
       ghost-archiver retarget --target-url <url> [--out <dir>]

Turns a Ghost site into a static, read-only website.

Options (each can also be set with the environment variable in brackets):
  --site-url <url>          The site's public URL, e.g. https://example.com/ [SITE_URL]
  --ghost-url <url>         Where to reach Ghost, if not at the site URL,
                            e.g. http://ghost:2368 [GHOST_URL]
  --target-url <url>        Where the archive will be served, if not at the site
                            URL; its absolute URLs (canonical, Open Graph,
                            sitemaps, feeds) point there [TARGET_URL]
  --out <dir>               Empty output directory (default: /out) [OUT_DIR]
  --concurrency <n>         Pages fetched at the same time (default: 4) [CONCURRENCY]
  --no-external-assets      Don't copy files hosted elsewhere (CDNs, fonts) into
                            the archive [LOCALIZE_EXTERNAL_ASSETS=false]
  --no-comments             Leave Ghost's comments out instead of keeping them
                            read-only [COMMENTS=false]
  --include-gated-content   Archive members-only and paid posts with their full
                            text instead of the teaser. Makes that content public
                            in the archive [INCLUDE_GATED_CONTENT=true]
  --admin-api-key <key>     An Administrator's staff access token (<id>:<secret>),
                            used only to read: gated content, the theme's files
                            and redirects. A custom integration's Admin API key
                            also works, for gated content only [ADMIN_API_KEY]
  --no-theme-files          With a key, don't add the active theme's assets/ files
                            [THEME_FILES=false]
  --inject <html>           HTML added to every page, e.g. a script showing an
                            "archived" notice [INJECT]
  --inject-file <file>      The same, read from a file [INJECT_FILE]
  --inject-search <text>    Where it goes: text, or a /regex/flags. The first
                            match is replaced (default: </body>) [INJECT_SEARCH]
  --inject-replace <text>   What the match becomes; {inject} is the HTML and
                            {match} the matched text (default: {inject}{match})
                            [INJECT_REPLACE]
  --content-dir <dir>       A copy of Ghost's content folder. Uploaded images, media
                            and files are copied from it; the ones it lacks (e.g.
                            resized images) are downloaded [CONTENT_DIR]
  --content-url <url>       Where the site serves its uploads, if not at
                            <site-url>content/, e.g. https://cdn.example.com/content/
                            [CONTENT_URL]
  --include-all-uploads     Copy every upload in --content-dir, not only the ones
                            pages use [INCLUDE_ALL_UPLOADS=true]
  --redirects <file>        Ghost's redirects.json or redirects.yaml; read from
                            Ghost when an Admin API key is given [REDIRECTS_FILE]
  --content-api-key <key>   Content API key; found on the site when not given
                            [CONTENT_API_KEY]
  --timeout <ms>            Timeout per page request (default: 60000)
                            [REQUEST_TIMEOUT_MS]
  --log-format <text|json>  Log format on stderr (default: text) [LOG_FORMAT]
  --debug                   Verbose logging [DEBUG=true]
  --version                 Print the version
  --help                    Print this help

retarget moves an existing archive (in --out, default /out) to another address:
it rewrites the absolute URLs and updates the manifest [TARGET_URL, OUT_DIR].

Exit codes: 0 complete, 1 failed, 2 archive written but incomplete.`;

export interface RetargetOptions {
  command: 'retarget';
  outDir: string;
  targetUrl: URL;
  logFormat: LogFormat;
  debug: boolean;
}

export type ParsedCli = { help: true } | { version: true } | CliOptions | RetargetOptions;

function parseRetarget(argv: string[], env: NodeJS.ProcessEnv): RetargetOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      'target-url': { type: 'string' },
      'log-format': { type: 'string' },
      debug: { type: 'boolean' },
    },
  });
  const { OUT_DIR = '/out', TARGET_URL, LOG_FORMAT = 'text', DEBUG = 'false' } = env;
  const logFormat = values['log-format'] ?? LOG_FORMAT;
  if (logFormat !== 'text' && logFormat !== 'json') throw new Error('--log-format must be text or json');
  return {
    command: 'retarget',
    outDir: values.out ?? OUT_DIR,
    targetUrl: parseUrl('--target-url', values['target-url'] ?? TARGET_URL),
    logFormat,
    debug: values.debug ?? DEBUG === 'true',
  };
}

export function parseCli(argv: string[], env: NodeJS.ProcessEnv): ParsedCli {
  if (argv[0] === 'retarget') {
    return argv.includes('--help') ? { help: true } : parseRetarget(argv.slice(1), env);
  }
  const { values } = parseArgs({
    args: argv,
    allowNegative: true,
    options: {
      'site-url': { type: 'string' },
      'ghost-url': { type: 'string' },
      'target-url': { type: 'string' },
      out: { type: 'string' },
      concurrency: { type: 'string' },
      'external-assets': { type: 'boolean' },
      comments: { type: 'boolean' },
      'include-gated-content': { type: 'boolean' },
      'admin-api-key': { type: 'string' },
      'theme-files': { type: 'boolean' },
      'content-dir': { type: 'string' },
      'content-url': { type: 'string' },
      'include-all-uploads': { type: 'boolean' },
      inject: { type: 'string' },
      'inject-file': { type: 'string' },
      'inject-search': { type: 'string' },
      'inject-replace': { type: 'string' },
      redirects: { type: 'string' },
      'content-api-key': { type: 'string' },
      timeout: { type: 'string' },
      'log-format': { type: 'string' },
      debug: { type: 'boolean' },
      version: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) return { help: true };
  if (values.version) return { version: true };

  const {
    SITE_URL,
    GHOST_URL,
    TARGET_URL,
    OUT_DIR = '/out',
    CONCURRENCY = '4',
    LOCALIZE_EXTERNAL_ASSETS = 'true',
    COMMENTS = 'true',
    INCLUDE_GATED_CONTENT = 'false',
    ADMIN_API_KEY,
    THEME_FILES = 'true',
    CONTENT_DIR,
    CONTENT_URL,
    INCLUDE_ALL_UPLOADS = 'false',
    INJECT,
    INJECT_FILE,
    INJECT_SEARCH,
    INJECT_REPLACE,
    REDIRECTS_FILE,
    CONTENT_API_KEY,
    REQUEST_TIMEOUT_MS = '60000',
    LOG_FORMAT = 'text',
    DEBUG = 'false',
  } = env;

  const siteUrl = parseUrl('--site-url', values['site-url'] ?? SITE_URL);
  const ghostUrlValue = values['ghost-url'] ?? GHOST_URL;
  const logFormat = values['log-format'] ?? LOG_FORMAT;
  if (logFormat !== 'text' && logFormat !== 'json') throw new Error('--log-format must be text or json');

  const archive: ArchiveOptions = {
    siteUrl,
    ghostUrl: ghostUrlValue ? parseUrl('--ghost-url', ghostUrlValue) : siteUrl,
    outDir: values.out ?? OUT_DIR,
    concurrency: parsePositive('--concurrency', values.concurrency ?? CONCURRENCY),
    localizeExternalAssets: values['external-assets'] ?? LOCALIZE_EXTERNAL_ASSETS !== 'false',
    comments: values.comments ?? COMMENTS !== 'false',
    includeGatedContent: values['include-gated-content'] ?? INCLUDE_GATED_CONTENT === 'true',
    themeFiles: values['theme-files'] ?? THEME_FILES !== 'false',
    includeAllUploads: values['include-all-uploads'] ?? INCLUDE_ALL_UPLOADS === 'true',
    requestTimeoutMs: parsePositive('--timeout', values.timeout ?? REQUEST_TIMEOUT_MS),
  };
  const contentDir = values['content-dir'] ?? CONTENT_DIR;
  if (contentDir) archive.contentDir = contentDir;
  const contentUrl = values['content-url'] ?? CONTENT_URL;
  if (contentUrl) archive.contentUrl = parseUrl('--content-url', contentUrl);
  if (archive.includeAllUploads && !archive.contentDir) {
    throw new Error('--include-all-uploads needs --content-dir');
  }
  const targetUrl = values['target-url'] ?? TARGET_URL;
  if (targetUrl) archive.targetUrl = parseUrl('--target-url', targetUrl);
  const injectFile = values['inject-file'] ?? INJECT_FILE;
  const injectHtml =
    values.inject ?? INJECT ?? (injectFile ? fs.readFileSync(injectFile, 'utf8') : undefined);
  if (injectHtml) {
    const search = values['inject-search'] ?? INJECT_SEARCH;
    const replace = values['inject-replace'] ?? INJECT_REPLACE;
    archive.injection = {
      html: injectHtml,
      ...(search ? { search } : {}),
      ...(replace ? { replace } : {}),
    };
  }
  const redirects = values.redirects ?? REDIRECTS_FILE;
  if (redirects) archive.redirectsFile = redirects;
  const adminApiKey = values['admin-api-key'] ?? ADMIN_API_KEY;
  if (adminApiKey) archive.adminApiKey = adminApiKey;
  if (archive.includeGatedContent && !archive.adminApiKey) {
    throw new Error('--include-gated-content needs --admin-api-key');
  }
  const key = values['content-api-key'] ?? CONTENT_API_KEY;
  if (key) archive.contentApiKey = key;

  return { archive, logFormat, debug: values.debug ?? DEBUG === 'true' };
}

function parseUrl(name: string, value: string | undefined): URL {
  if (!value) throw new Error(`${name} is required`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a valid URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`${name} must be an http(s) URL`);
  return url;
}

function parsePositive(name: string, value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${name} must be a positive whole number`);
  return number;
}
