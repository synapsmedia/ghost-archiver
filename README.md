# Ghost Archiver

Turn a Ghost site into a static, read-only website that needs no server, no database and no Ghost.

> [!IMPORTANT]
> **Project status: early development.** The archiver works on stock Ghost 6 sites, including read-only comments and, optionally, full paid content. It is tested against a real Ghost on every change (see [Status](#status)).

## Quick start

The archiver runs as a Docker container. It reads the site and writes a folder you can upload to any static host:

```bash
mkdir archive
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/archive:/out" \
  ghcr.io/synapsmedia/ghost-archiver --site-url https://example.com/
```

It only reads from the site, the same way a visitor does. It never logs in and never changes anything.

### Archiving a copy that isn't public

Hosting providers usually archive a copy of a site (for example one restored from a backup) rather than the live site. Run the archiver on the same Docker network as that copy. Give it the site's public URL, so links and canonical URLs stay right, plus the address where it can reach the copy:

```bash
docker run --rm --network ghost-copy -v /srv/archives/example:/out \
  ghcr.io/synapsmedia/ghost-archiver \
  --site-url https://example.com/ --ghost-url http://ghost:2368 --log-format json
```

The copy must be configured with the public URL (Ghost's `url` setting). The archiver sends `X-Forwarded-Proto` with every request, so Ghost doesn't redirect it to the public site. It never follows a redirect from the copy to another address. Everything it fetches from the site comes from the address given in `--ghost-url`.

## Options

Every option can also be set as an environment variable.

| Option                    | Environment variable             | Default              | Description                                                                                                        |
| ------------------------- | -------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--site-url <url>`        | `SITE_URL`                       | (required)           | The site's public URL. A subdirectory install (`https://example.com/blog/`) works.                                 |
| `--ghost-url <url>`       | `GHOST_URL`                      | site URL             | Where to reach Ghost, if not at the site URL.                                                                      |
| `--out <dir>`             | `OUT_DIR`                        | `/out`               | Output directory. It must be empty.                                                                                |
| `--concurrency <n>`       | `CONCURRENCY`                    | `4`                  | Pages fetched at the same time. Files use twice as many.                                                           |
| `--no-external-assets`    | `LOCALIZE_EXTERNAL_ASSETS=false` | on                   | Don't copy files hosted elsewhere (CDN images, web fonts) into the archive.                                        |
| `--content-dir <dir>`     | `CONTENT_DIR`                    | none                 | A copy of Ghost's content folder; uploads are copied from it. See [Uploaded files](#uploaded-files).               |
| `--content-url <url>`     | `CONTENT_URL`                    | `<site-url>content/` | Where the site serves its uploads, e.g. a CDN.                                                                     |
| `--include-all-uploads`   | `INCLUDE_ALL_UPLOADS=true`       | off                  | Copy every upload in `--content-dir`, not only the ones pages use.                                                 |
| `--no-comments`           | `COMMENTS=false`                 | on                   | Leave Ghost's comments out instead of keeping them read-only.                                                      |
| `--include-gated-content` | `INCLUDE_GATED_CONTENT=true`     | off                  | Archive members-only and paid posts with their full text instead of the teaser. See [Paid content](#paid-content). |
| `--admin-api-key <key>`   | `ADMIN_API_KEY`                  | none                 | Read-only key for gated content, theme files and redirects. See [With an Admin API key](#with-an-admin-api-key).   |
| `--no-theme-files`        | `THEME_FILES=false`              | on                   | With a key, don't add the files in the active theme's `assets/` folder.                                            |
| `--target-url <url>`      | `TARGET_URL`                     | site URL             | Where the archive will be served. See [Serving from another address](#serving-from-another-address).               |
| `--inject <html>`         | `INJECT`                         | none                 | HTML added to every page. See [Adding your own HTML](#adding-your-own-html).                                       |
| `--inject-file <file>`    | `INJECT_FILE`                    | none                 | The same, read from a file.                                                                                        |
| `--inject-search <text>`  | `INJECT_SEARCH`                  | `</body>`            | Where the HTML goes: text, or a `/regex/flags`.                                                                    |
| `--inject-replace <text>` | `INJECT_REPLACE`                 | `{inject}{match}`    | What the first match becomes.                                                                                      |
| `--redirects <file>`      | `REDIRECTS_FILE`                 | none                 | Ghost's `redirects.yaml` or `redirects.json`. Read from Ghost instead when a staff token is given.                 |
| `--content-api-key <key>` | `CONTENT_API_KEY`                | found                | Content API key. Read from the site's pages when not given.                                                        |
| `--timeout <ms>`          | `REQUEST_TIMEOUT_MS`             | `60000`              | Timeout per page request. File downloads get up to 10 minutes.                                                     |
| `--log-format <format>`   | `LOG_FORMAT`                     | `text`               | `text` or `json` (one object per line), on stderr.                                                                 |
| `--debug`                 | `DEBUG=true`                     | off                  | Verbose logging.                                                                                                   |

### Uploaded files

Images, media and files uploaded to Ghost go into the archive at `content/images/`, `content/media/` and `content/files/`, where a regular Ghost site serves them, even when the pages link them on a CDN. Only the uploads pages actually use are included, resized versions too, so unused uploads don't bloat the archive.

By default they're downloaded like everything else. If you have the site's content folder on disk, give it as `--content-dir`: uploads are copied from it, and only what it doesn't have (typically resized images, which Ghost makes on request) is downloaded. If the site serves uploads from a CDN rather than its own `/content/`, say where with `--content-url`, so the archiver knows those files are the site's own.

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/archive:/out" -v /var/lib/ghost/content:/content:ro \
  ghcr.io/synapsmedia/ghost-archiver --site-url https://example.com/ --content-dir /content
```

`--include-all-uploads` copies every file in the content folder's `images/`, `media/` and `files/` as well, used or not. Nothing else from the content folder (settings, themes, data) is ever copied.

### With an Admin API key

With `--admin-api-key`, the archiver can read three things Ghost doesn't show visitors. It only reads; it changes nothing on the site, and the key is never logged or written into the archive.

| What                                  | An Administrator's staff access token | A custom integration's Admin API key |
| ------------------------------------- | ------------------------------------- | ------------------------------------ |
| Full paid content (opt in, see below) | yes                                   | yes                                  |
| The active theme's `assets/` files    | yes                                   | no (Ghost doesn't allow it)          |
| The site's redirects                  | yes                                   | no (Ghost doesn't allow it)          |

A staff access token is in Ghost Admin → your profile → Staff access token. An integration key is in Settings → Integrations → Add custom integration.

**Theme files.** The crawl only finds files that pages link to. Theme scripts often load others (icon sprites, JSON data, script chunks, fonts used from JavaScript), so with a staff token every file in the active theme's `assets/` folder is added as well.

### Paid content

By default, members-only and paid posts are archived the way an anonymous visitor sees them: Ghost's teaser and its paywall box. With `--include-gated-content`, they get their full text instead, and their comments too. **That makes content members paid for readable by anyone who can see the archive**, so only use it with the site owner's clear consent.

It needs an [Admin API key](#with-an-admin-api-key). Ghost's RSS feed is kept as Ghost served it, with teasers only.

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/archive:/out" -e ADMIN_API_KEY \
  ghcr.io/synapsmedia/ghost-archiver --site-url https://example.com/ --include-gated-content
```

If a theme renders its paywall in a way the archiver doesn't recognize, that post keeps its teaser and the manifest has a warning naming it.

### Search

The archive gets its own full-text search, opened by the theme's search buttons (`[data-ghost-search]`) and Cmd/Ctrl+K. [`@synapsmedia/ghost-pagefind-indexer`](https://github.com/synapsmedia/ghost-pagefind-indexer) builds a [Pagefind](https://pagefind.app) index from the Content API, and [`@synapsmedia/search`](https://github.com/synapsmedia/synapsmedia-search) is the dialog. Both the index and the dialog are part of the archive, so search needs no other server and works at any address.

- Members-only and paid posts are found by their title, excerpt and teaser. With `--include-gated-content`, search covers their full text as well.
- Comments aren't searched.
- Without a readable Content API there is no search, and the manifest has a warning.

### Serving from another address

Links between archived pages are relative, so an archive works at any address. A few URLs have to be absolute and carry the site's address: canonical links, Open Graph and Twitter tags, JSON-LD, sitemaps, RSS, `robots.txt`, Ghost's Markdown copies and `llms.txt`, and share links. By default they point at the site URL. To serve the archive somewhere else, give `--target-url`:

```bash
docker run ... ghcr.io/synapsmedia/ghost-archiver \
  --site-url https://example.com/blog/ --target-url https://example.archive.host/
```

To move an archive later (for example when the site's own domain expires), run `retarget` on it. It finds the current address in `_archive/manifest.json`, rewrites the absolute URLs in the text files and updates the manifest. Images, fonts and other binary files are untouched, so only the text files need uploading again.

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/archive:/out" \
  ghcr.io/synapsmedia/ghost-archiver retarget --target-url https://example.archive.host/
```

Both handle a change of path too, such as a site at `/blog/` moving to the root of another domain. The site's address is rewritten wherever it's a URL, in any spelling (`https://`, `//`, JSON-escaped, URL-encoded). Mentions of the bare host name in text, and Ghost's `?ref=` tags on outbound links, are left as they are.

### Adding your own HTML

`--inject` adds HTML to every archived page, such as a script that shows an "archived" notice. By default it goes right before `</body>`. `--inject-search` picks another place (text, or a `/regex/flags`), and `--inject-replace` says what the first match becomes, with `{inject}` for the HTML and `{match}` for the matched text:

```bash
# right before </body> (the default)
--inject '<script defer src="https://example.net/archived-notice.js"></script>'

# right after the opening <body ...> tag
--inject-file notice.html --inject-search '/<body[^>]*>/' --inject-replace '{match}{inject}'
```

The HTML is added as given, after everything else, so its URLs aren't rewritten. Pages where the search text isn't found are listed in a warning.

### Result and exit codes

Logs go to stderr. When the run ends, stdout gets a single JSON line with the result, for scripts to read:

```json
{"ok":true,"complete":true,"stats":{"pages":27,"assets":37,...},"completeness":{"source":"content-api","expected":23,"archived":23,"missing":{}}}
```

| Exit code | Meaning                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------- |
| `0`       | Archive written and complete: every post, page, tag and author the Content API lists is in it. |
| `1`       | Failed. Nothing usable was written.                                                            |
| `2`       | Archive written, but incomplete. `completeness.missing` lists what's missing.                  |

## Serving an archive

An archive is static files, so any static host works. [docs/serving](docs/serving) has tested Caddy and nginx configurations, with Docker Compose files, for serving one archive from a folder or many archives straight from object storage (Backblaze B2, Cloudflare R2, Amazon S3) without copying them to the server.

## What's in an archive

```
index.html, about/index.html, tag/news/index.html, page/2/index.html, ...   pages at their original URLs
first-post.md                                                               Ghost's Markdown copies, with images archived
assets/, public/                                                            theme files and Ghost's own scripts
content/images/, content/media/, content/files/                             uploads pages use (all with --include-all-uploads)
rss/index.html, sitemap*.xml, sitemap.xsl, robots.txt, favicon.ico          as Ghost served them
llms.txt, llms-full.txt                                                     Ghost's files for AI tools, with images archived
404.html                                                                    served by hosts for missing URLs
old-post/index.html                                                         a meta-refresh page for each redirect
_redirects                                                                  redirect rules (Netlify, Cloudflare Pages)
_headers                                                                    content types for feeds at directory URLs
_archive/external/<host>/...                                                copies of files hosted elsewhere
_archive/search/, _archive/search.js                                        the search index, the search dialog and the script that starts it
_archive/comments/, _archive/comments-replay.js                             saved comments and the script that replays them
_archive/redirects.json                                                     every redirect, including ones _redirects can't express
_archive/manifest.json                                                      what was archived, counts, warnings, a checksum per file
```

Links between pages are relative (`../about/`), so an archive works under any path. Canonical URLs, feeds, sitemaps and social images stay absolute and point at the site's own domain.

## Why not a generic web archiver?

Tools like ArchiveBox, HTTrack or `wget --mirror` see a website as pages and links. Ghost Archiver knows it is looking at a Ghost site, so it can use Ghost's own APIs, settings and URL structure.

1. **It proves the copy is complete.** Ghost's Content API knows exactly how many posts, pages, tags and authors exist, so the archiver reports "1,243 of 1,243 posts archived" and lists anything missing. A link-following crawler cannot know what it missed: orphan pages, `/page/37/` archive pages, tag RSS feeds.
2. **It handles paid content properly.** By default it keeps Ghost's normal paywall teaser, exactly as an anonymous visitor sees it. As an option, it includes the full text, read through the Admin API, without changing the live site. A generic archiver either captures only the teaser or needs a paying member's login cookies.
3. **It leaves no broken buttons.** It removes the parts that cannot work without a server: Portal (sign-up and sign-in), member forms, the announcement bar, comment counts, webmention links and Ghost's analytics scripts. Generic archivers keep them, so visitors click "Subscribe" and nothing happens.
4. **It keeps comments, read-only, looking exactly as they did.** Ghost loads comments in the browser from an API that is gone once the site is static, so generic archivers save an empty comment box. The archiver saves existing comments and replies, plus the exact version of Ghost's comments app the site was using, and replays them from the archive. Comments keep their original look in their own isolated frame, with no way to add new ones. Comments are on by default, can be switched off, and are never included in search results. ([Design](docs/design/comments-replay.md))
5. **Search keeps working.** The theme's own search button opens a [search dialog](https://github.com/synapsmedia/synapsmedia-search) that looks through the full text of posts and pages, tags and authors, in the site's language and with filters. It runs in the visitor's browser with no server. ([How](#search))
6. **Old links keep working.** Ghost's redirects (read from Ghost with a staff token) become `_redirects` rules for Netlify and Cloudflare Pages, plus a small redirect page at each old URL for hosts that can't read redirect rules.
7. **It produces a real website, not a snapshot collection.** The output is a folder of files at the site's original URLs, ready to deploy anywhere. Canonical tags, the sitemap, RSS feeds and structured data stay intact, so search rankings survive. ArchiveBox stores snapshots in ID-named folders or WARC files that need a replay tool to view.
8. **It understands Ghost's URLs.** It skips `/ghost/`, `/members/`, `/p/<uuid>` previews and AMP duplicates. It saves RSS and sitemaps as Ghost served them, includes the sitemap's stylesheet, turns the 404 page into a real `404.html`, and respects Ghost's trailing-slash URLs.
9. **It moves.** Pages link to each other relatively, and `retarget` moves the few absolute URLs (canonical, Open Graph, sitemaps) when the archive changes address.
10. **It is small.** Theme files are stored once, and only the image sizes pages actually use are kept. It needs no browser, because Ghost builds its pages on the server, so a large site takes minutes instead of hours. It runs as one container.
11. **It is safe on restored copies.** It only reads, so a host can point it at a copy restored from backup, with email and webhooks switched off, on a network with no way out. Generic archivers assume the site is live.
12. **It records what it made.** Each archive includes a `manifest.json` (Ghost version, date, counts, warnings, checksums), so archives can move between hosts and be pinned or exported later.

### When a generic archiver is the better tool

ArchiveBox and browsertrix capture pages built in the browser (Twitter or Instagram embeds) as they actually looked, download embedded video, and write WARC files that libraries and courts accept as evidence of what a page showed on a given date. If you need an evidence-grade record, run one of them alongside Ghost Archiver.

## Status

| Feature                                                                                 | Status  |
| --------------------------------------------------------------------------------------- | ------- |
| Crawl with Content API completeness check, sitemap fallback                             | Built   |
| Files: theme, images (`srcset`, lazy-loading attributes), CSS `url()`, fonts, downloads | Built   |
| External files copied under `_archive/external/`                                        | Built   |
| Removing Portal, member forms and other features that need Ghost                        | Built   |
| Full-text search wired to `[data-ghost-search]`                                         | Built   |
| Redirects: `_redirects`, redirect pages, `redirects.json` in the archive                | Built   |
| `manifest.json` with checksums                                                          | Built   |
| Read-only comments, replayed with the site's own comments app                           | Built   |
| Full paid content through the Admin API (`--include-gated-content`)                     | Built   |
| Theme `assets/` files and redirects through the Admin API                               | Built   |
| Images in Markdown copies and `llms.txt` archived                                       | Built   |
| `--target-url` and `retarget` for serving from another address                          | Built   |
| `--inject` for adding a host's own HTML to every page                                   | Built   |
| Archiving from a Ghost export, booting Ghost in Docker                                  | Planned |

## Development

Node 22.21 or later, and Docker for the integration tests.

```bash
npm install
npm run lint && npm run typecheck
npm test                    # unit tests
npm run test:integration    # boots Ghost in Docker, seeds it, archives it, checks the result
npm run dev -- --site-url https://example.com/ --out ./out
```

## Releases

Every push to `main` is released automatically. The workflow takes `major.minor` from `package.json` and adds the next patch number, so releases go 0.1.0, 0.1.1, 0.1.2, and so on. Each release gets a `v0.1.2` git tag, a GitHub release with generated notes, and these image tags on `ghcr.io/synapsmedia/ghost-archiver`: `0.1.2`, `0.1`, `latest` and `sha-<commit>`. Images are built for `linux/amd64` and `linux/arm64`. To start a new minor or major version, change it in `package.json`.

Pull requests build the image and run the smoke test against a stock Ghost, but don't publish anything.

## License

[MIT](LICENSE)
