import { parse as parseYaml } from 'yaml';
import { looksLikeFile, pagePath, relativeHref, type ArchivePath } from './site.js';

export interface Redirect {
  /** Ghost pattern (a regular expression) or, for redirects seen while crawling, a literal path. */
  from: string;
  to: string;
  permanent: boolean;
  source: 'ghost' | 'crawl';
}

/**
 * Parses Ghost's `redirects.json` (an array) or `redirects.yaml` (`301:`/`302:`
 * maps). Without a file name, the content decides.
 */
export function parseGhostRedirects(content: string, filename?: string): Redirect[] {
  const yaml = filename ? /\.ya?ml$/i.test(filename) : !content.trimStart().startsWith('[');
  if (yaml) {
    const parsed = (parseYaml(content) ?? {}) as Record<string, Record<string, string> | null>;
    const redirects: Redirect[] = [];
    for (const status of ['301', '302'] as const) {
      for (const [from, to] of Object.entries(parsed[status] ?? {})) {
        redirects.push({ from, to: String(to), permanent: status === '301', source: 'ghost' });
      }
    }
    return redirects;
  }
  const parsed = JSON.parse(content) as { from: string; to: string; permanent?: boolean }[];
  if (!Array.isArray(parsed)) throw new Error(`${filename ?? 'redirects'} is not a list of redirects`);
  return parsed.map(({ from, to, permanent }) => ({
    from,
    to,
    permanent: permanent === true,
    source: 'ghost',
  }));
}

/**
 * Converts redirects to the `_redirects` format Netlify and Cloudflare Pages
 * read. Ghost patterns are regular expressions matched like Ghost does it
 * (an optional trailing slash, `/pattern/i` for case-insensitive), so only
 * patterns that are really a plain path, optionally ending in `(.*)`, can be
 * expressed; the rest are returned as unconverted for the host to handle.
 */
export function toRedirectsFile(
  redirects: Redirect[],
  basePath: string,
): { lines: string[]; unconverted: Redirect[] } {
  const prefix = basePath.replace(/\/$/, '');
  const lines = new Set<string>();
  const unconverted: Redirect[] = [];

  for (const redirect of redirects) {
    const rule =
      redirect.source === 'crawl' ? { from: redirect.from, splat: false } : literalPattern(redirect.from);
    if (!rule) {
      unconverted.push(redirect);
      continue;
    }
    let to = redirect.to;
    if (rule.splat) {
      if (/\$[2-9]/.test(to)) {
        unconverted.push(redirect);
        continue;
      }
      to = to.replace(/\$1/g, ':splat');
    } else if (/\$\d/.test(to)) {
      unconverted.push(redirect);
      continue;
    }
    if (to.startsWith('/')) to = prefix + to;
    const status = redirect.permanent ? 301 : 302;
    const from = prefix + rule.from;
    if (rule.splat) {
      lines.add(`${from}* ${to} ${status}`);
    } else {
      const bare = from.replace(/\/$/, '') || '/';
      lines.add(`${bare} ${to} ${status}`);
      if (bare !== '/') lines.add(`${bare}/ ${to} ${status}`);
    }
  }
  return { lines: [...lines], unconverted };
}

/** A Ghost `from` pattern as a literal path, or null if it uses regular-expression features. */
export function literalPattern(pattern: string): { from: string; splat: boolean } | null {
  let source = pattern;
  if (source.startsWith('/') && source.endsWith('/i')) source = source.slice(1, -2);
  // Ghost doesn't anchor patterns at the start, so `/old/` also matches
  // `/x/old/`. In practice such patterns mean the exact path, and are treated so.
  if (source.startsWith('^')) source = source.slice(1);
  source = source
    .replace(/\/\?\$$|\$$/, '')
    .replace(/\\\//g, '/')
    .replace(/\\\./g, '.')
    .replace(/\\-/g, '-');
  const splatMatch = /\(\.[*+]\)$/.exec(source);
  const splat = splatMatch !== null;
  if (splatMatch) source = source.slice(0, -splatMatch[0].length);
  else source = source.replace(/(.)\/$/, '$1'); // Ghost ignores a trailing slash
  if (!source.startsWith('/') || /[\\^$.*+?()[\]{}|]/.test(source.replace(/\./g, ''))) return null;
  return { from: source, splat };
}

/** Drops redirects that say the same thing twice, e.g. one from Ghost's file that the crawl also saw. */
export function dedupeRedirects(redirects: Redirect[]): Redirect[] {
  const seen = new Set<string>();
  return redirects.filter((redirect) => {
    const from =
      redirect.source === 'crawl' ? redirect.from : (literalPattern(redirect.from)?.from ?? redirect.from);
    const key = `${from.replace(/\/$/, '')} ${redirect.to.replace(/\/$/, '')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Small pages that send visitors on with a meta refresh, written at the old
 * path of every exact-path redirect. They make redirects work on hosts that
 * don't read `_redirects`, such as a plain bucket behind a CDN.
 */
export function redirectPages(
  redirects: Redirect[],
  siteUrl: URL,
): { archivePath: ArchivePath; html: string }[] {
  const pages: { archivePath: ArchivePath; html: string }[] = [];
  for (const redirect of redirects) {
    const rule =
      redirect.source === 'crawl' ? { from: redirect.from, splat: false } : literalPattern(redirect.from);
    if (!rule || rule.splat || /\$\d/.test(redirect.to)) continue;
    const archivePath = pagePath(rule.from.replace(/^\//, ''));
    if (archivePath === '' || looksLikeFile(archivePath)) continue;
    const internal = redirect.to.startsWith('/');
    const [toPath = '', query = ''] = redirect.to.split(/(?=\?)/);
    const href = internal ? relativeHref(archivePath, toPath.replace(/^\//, '')) + query : redirect.to;
    const absolute = internal ? new URL(redirect.to.replace(/^\//, ''), siteUrl).href : redirect.to;
    pages.push({ archivePath, html: redirectHtml(href, absolute) });
  }
  return pages;
}

function redirectHtml(href: string, absolute: string): string {
  const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Moved</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${attr(absolute)}">
<meta http-equiv="refresh" content="0; url=${attr(href)}">
</head>
<body><p><a href="${attr(href)}">This page has moved.</a></p></body>
</html>
`;
}
