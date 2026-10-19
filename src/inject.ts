/**
 * Adds a host's own HTML (an "archived" notice, analytics, anything) to
 * every archived page. By default the snippet goes right before `</body>`.
 * `search` can be any text or a `/regular expression/flags`; `replace` is
 * what the first match becomes, where `{inject}` is the snippet and
 * `{match}` the matched text.
 */
export interface Injection {
  html: string;
  search?: string;
  replace?: string;
}

export const DEFAULT_SEARCH = '</body>';
export const DEFAULT_REPLACE = '{inject}{match}';

export function compileInjection(injection: Injection): (page: string) => string | null {
  const search = toPattern(injection.search ?? DEFAULT_SEARCH);
  const replace = injection.replace ?? DEFAULT_REPLACE;
  return (page) => {
    const match = search.exec(page);
    if (!match) return null;
    const replacement = replace.replaceAll('{inject}', injection.html).replaceAll('{match}', match[0]);
    return page.slice(0, match.index) + replacement + page.slice(match.index + match[0].length);
  };
}

function toPattern(search: string): RegExp {
  const regex = /^\/(.+)\/([a-z]*)$/s.exec(search);
  if (regex) {
    // Only the first match is replaced, so a global flag would only confuse `exec`.
    return new RegExp(regex[1]!, regex[2]!.replace('g', ''));
  }
  return new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}
