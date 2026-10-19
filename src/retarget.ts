import fs from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from './log.js';
import { FORMAT_VERSION, MANIFEST_PATH, writeManifest, type Manifest } from './manifest.js';
import { Output } from './output.js';
import type { ArchivePath } from './site.js';

/**
 * Moving an archive to another address. Links between pages are relative,
 * so they work anywhere; only the URLs that have to be absolute carry the
 * site's address: canonical links, Open Graph and Twitter tags, JSON-LD,
 * sitemaps, RSS, robots.txt, Ghost's Markdown and llms.txt files, share
 * links. Those are rewritten here, in every spelling a page can contain:
 * `https://site/x`, `https:\/\/site\/x` (JSON), `https%3A%2F%2Fsite%2Fx`
 * (share links) and `//site/x`. When the base path changes too
 * (`https://example.com/blog/` to `https://blog.example.net/`), the few
 * root-relative paths are moved as well: `404.html`, `_redirects`,
 * `_headers` and the search script's base URL.
 */

/** Files that can contain the site's address. Search index and copies of other sites' files can't. */
const TEXT_FILE = /\.(html?|xml|xsl|txt|md|json|webmanifest)$|^_redirects$|^_headers$/;
const SKIPPED_DIRS = ['_archive/pagefind/', '_archive/external/'];

export function isRetargetable(file: ArchivePath): boolean {
  if (SKIPPED_DIRS.some((dir) => file.startsWith(dir))) return false;
  return TEXT_FILE.test(file.split('/').pop() ?? '');
}

/** Rewrites every address of `from` in a text into the same place under `to`. */
export function urlRewriter(from: URL, to: URL): (text: string) => string {
  const fromBase = from.host + from.pathname.replace(/\/$/, '');
  const toBase = to.host + to.pathname.replace(/\/$/, '');
  const scheme = to.protocol; // 'https:'
  const end = '(?![\\w.:-])'; // the host or path doesn't go on: /blog never matches /blogger
  const json = (value: string) => value.replace(/\//g, '\\/');
  const encoded = (value: string) => encodeURIComponent(value);

  const rules: [RegExp, string][] = [
    [new RegExp(`https?://${escape(fromBase)}${end}`, 'g'), `${scheme}//${toBase}`],
    [new RegExp(`https?:${escape(json('//' + fromBase))}${end}`, 'g'), `${scheme}${json('//' + toBase)}`],
    [
      new RegExp(`https?%3A%2F%2F${escape(encoded(fromBase))}(?![\\w.-]|%3A)`, 'gi'),
      `${encodeURIComponent(scheme)}%2F%2F${encoded(toBase)}`,
    ],
    [new RegExp(`(?<![:\\w/\\\\])//${escape(fromBase)}${end}`, 'g'), `//${toBase}`],
  ];
  return (text) =>
    rules.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

/** Moves root-relative paths in the files that have them from one base path to another. */
export function basePathRewriter(
  fromPath: string,
  toPath: string,
): (file: ArchivePath, text: string) => string {
  if (fromPath === toPath) return (_file, text) => text;
  const from = escape(fromPath);
  // A root-relative path, not a protocol-relative URL (`//cdn...`) when the old base is `/`.
  const rooted = `${from}(?!/)`;
  return (file, text) => {
    if (file === '_redirects') {
      return text.replace(new RegExp(`(^|\\s)${rooted}`, 'gm'), `$1${toPath}`);
    }
    if (file === '_headers') {
      return text.replace(new RegExp(`^${rooted}`, 'gm'), toPath);
    }
    if (!/\.html?$/.test(file)) return text;
    let result = text.replace(/(data-base-url=")([^"]*)(")/g, (whole, open, value: string, close) =>
      value === fromPath ? open + toPath + close : whole,
    );
    if (file === '404.html') {
      result = result
        .replace(new RegExp(`(\\s(?:href|src|poster|data-src)=["'])${rooted}`, 'g'), `$1${toPath}`)
        .replace(new RegExp(`(url\\(["']?)${rooted}`, 'g'), `$1${toPath}`)
        .replace(
          /(\ssrcset=")([^"]*)(")/g,
          (_whole, open, value: string, close) =>
            open + value.replace(new RegExp(`(^|,\\s*)${rooted}`, 'g'), `$1${toPath}`) + close,
        );
    }
    return result;
  };
}

/** Rewrites the archive in `output` from `from` to `to`. Returns the files that changed. */
export async function retargetFiles(output: Output, from: URL, to: URL): Promise<ArchivePath[]> {
  const urls = urlRewriter(from, to);
  const paths = basePathRewriter(from.pathname, to.pathname);
  const changed: ArchivePath[] = [];
  for (const file of [...output.files.values()]) {
    if (!isRetargetable(file.path)) continue;
    const before = await fs.readFile(output.resolve(file.path), 'utf8');
    const after = paths(file.path, urls(before));
    if (after === before) continue;
    await output.write(file.path, after, file.contentType);
    changed.push(file.path);
  }
  return changed;
}

/**
 * The `retarget` command: moves an existing archive to `to`, using its
 * manifest to know where it is now, and updates the manifest.
 */
export async function retargetArchive(
  dir: string,
  to: URL,
  log: Logger,
): Promise<{ from: string; to: string; changed: number }> {
  const output = new Output(path.resolve(dir));
  const manifest = JSON.parse(await fs.readFile(output.resolve(MANIFEST_PATH), 'utf8')) as Manifest;
  if (manifest.format !== FORMAT_VERSION) {
    throw new Error(`Archive format ${manifest.format} is not supported (expected ${FORMAT_VERSION})`);
  }
  const from = new URL(manifest.archiveUrl ?? manifest.site.url);
  const target = new URL(to.href.endsWith('/') ? to.href : to.href + '/');
  for (const file of manifest.files) output.files.set(file.path, { ...file });

  const changed = await retargetFiles(output, from, target);
  const unchanged = new Map(
    manifest.files.filter((file) => !changed.includes(file.path)).map((file) => [file.path, file.sha256]),
  );
  const { files: _files, ...rest } = manifest;
  await writeManifest(output, { ...rest, archiveUrl: target.href }, unchanged);
  log.info('retargeted', { from: from.href, to: target.href, changed: changed.length });
  return { from: from.href, to: target.href, changed: changed.length };
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
