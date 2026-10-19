import { relativeHref, type ArchivePath } from './site.js';

/**
 * Returns where an asset ended up in the archive, or null to leave the
 * reference as it is. `force` copies an external file even when copying
 * external files is switched off.
 */
export type LocalizeAsset = (url: URL, options?: { force?: boolean }) => Promise<ArchivePath | null>;

const URL_PATTERN = /url\(\s*(['"]?)([^'")]*?)\1\s*\)/gi;
const IMPORT_PATTERN = /@import\s+(['"])([^'"]+)\1/gi;

/**
 * Rewrites `url(...)` and `@import "..."` references in a stylesheet (or a
 * `style` attribute) so they point at the archived copies. `baseUrl` is the
 * URL the CSS was loaded from; `from` is where the CSS (or the page holding
 * the inline style) lives in the archive.
 */
export async function rewriteCss(
  css: string,
  baseUrl: URL,
  from: ArchivePath,
  resolve: (href: string, base: URL) => URL | null,
  localize: LocalizeAsset,
): Promise<string> {
  const refs = new Map<string, Promise<string | null>>();
  const lookup = (href: string): Promise<string | null> => {
    let pending = refs.get(href);
    if (!pending) {
      const url = resolve(href, baseUrl);
      pending = url
        ? localize(url).then((archived) =>
            archived === null ? null : relativeHref(from, archived) + url.hash,
          )
        : Promise.resolve(null);
      refs.set(href, pending);
    }
    return pending;
  };

  for (const match of css.matchAll(URL_PATTERN)) void lookup(match[2] ?? '');
  for (const match of css.matchAll(IMPORT_PATTERN)) void lookup(match[2] ?? '');

  const replacements = new Map<string, string | null>();
  for (const [href, pending] of refs) replacements.set(href, await pending);

  return css
    .replace(URL_PATTERN, (whole, quote: string, href: string) => {
      const replaced = replacements.get(href);
      return replaced ? `url(${quote}${replaced}${quote})` : whole;
    })
    .replace(IMPORT_PATTERN, (whole, quote: string, href: string) => {
      const replaced = replacements.get(href);
      return replaced ? `@import ${quote}${replaced}${quote}` : whole;
    });
}
