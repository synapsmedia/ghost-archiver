import type { LocalizeAsset } from './css.js';
import type { Site } from './site.js';

const MARKDOWN_IMAGE = /(!\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+"[^"]*")?\s*\))/g;
const HTML_IMAGE = /(<img\b[^>]*?\bsrc=["'])([^"']+)(["'])/gi;

/**
 * Points the images in Ghost's Markdown output (the `.md` copy of each post,
 * `llms.txt`, `llms-full.txt`) at their archived copies. They stay absolute
 * URLs on the site, because Markdown is usually read away from the page; a
 * `--target-url` or `retarget` moves them with everything else.
 */
export async function rewriteMarkdown(
  text: string,
  base: URL,
  site: Site,
  localize: LocalizeAsset,
): Promise<string> {
  const refs = new Map<string, Promise<string | null>>();
  const lookup = (href: string) => {
    let pending = refs.get(href);
    if (!pending) {
      const url = site.resolve(href, base);
      pending = url
        ? localize(url).then((archived) =>
            archived === null ? null : site.urlFor(archived).href + (site.isInternal(url) ? url.search : ''),
          )
        : Promise.resolve(null);
      refs.set(href, pending);
    }
    return pending;
  };
  for (const pattern of [MARKDOWN_IMAGE, HTML_IMAGE]) {
    for (const match of text.matchAll(pattern)) void lookup(match[2]!);
  }
  const resolved = new Map<string, string | null>();
  for (const [href, pending] of refs) resolved.set(href, await pending);

  const replace = (whole: string, before: string, href: string, after: string) => {
    const archived = resolved.get(href);
    return archived ? before + archived + after : whole;
  };
  return text.replace(MARKDOWN_IMAGE, replace).replace(HTML_IMAGE, replace);
}
