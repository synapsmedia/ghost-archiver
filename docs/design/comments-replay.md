# Design note: read-only comments by replaying Ghost's comments app

**Date:** 2026-10-18
**Status:** Implemented (2026-10-18). Tested with comments-ui 1.6 on Ghost 6.71.

## Problem

Ghost's native comments are not in the page HTML. The `{{comments}}` helper only writes a `<script data-ghost-comments …>` tag. The comments app ([comments-ui](https://github.com/TryGhost/Ghost/tree/main/apps/comments-ui)) then loads the comments in the browser from Ghost's members API and draws them inside an iframe. A static copy has no API, so a plain crawl saves an empty comment box.

We want to keep existing comments in the archive:

- read-only: nobody can add, reply, like, report or edit;
- looking exactly as they did when the site was archived;
- isolated from the theme's CSS, the way comments-ui's iframe isolates them today;
- on by default, with an option to switch them off;
- never part of search results.

## Decision

Save the exact comments-ui bundle the site was using, together with all of its comment data. On the static page, a small "replay" script answers comments-ui's API calls from the saved data. comments-ui itself does the rendering, so the look, iframe isolation, accent colour, dark mode, sorting, "load more" and reply threads all stay exactly as they were.

### Why this works

- comments-ui's React code runs in the parent page and calls the page's normal `fetch` ([`utils/api.ts`](https://github.com/TryGhost/Ghost/blob/main/apps/comments-ui/src/utils/api.ts)). The iframe is only a render target with its own compiled CSS ([`components/frame.tsx`](https://github.com/TryGhost/Ghost/blob/main/apps/comments-ui/src/components/frame.tsx)). A script that wraps `window.fetch` therefore sees every request comments-ui makes.
- The bundle is saved inside the archive, so its version is fixed. Later Ghost or comments-ui releases cannot change or break existing archives.

### Options not chosen

- **Static HTML inside a declarative Shadow DOM**, using comments-ui's compiled CSS. It needs no JavaScript, but we would have to maintain a copy of comments-ui's markup, which drifts from the real thing. Inherited theme fonts and colours also leak in unless reset with `:host { all: initial }`.
- **Our own iframe built from the saved JSON.** It drifts in the same way, and it has to re-implement the height-resizing comments-ui already does.

## Capturing comments at archive time

Comments are read from the same public endpoints comments-ui uses. No Admin API key is needed, and the Content API has no comments resource.

| Request                                                           | Purpose                      |
| ----------------------------------------------------------------- | ---------------------------- |
| `GET /members/api/comments/post/:post_id/?limit=…&page=…&order=…` | top-level comments of a post |
| `GET /members/api/comments/:id/replies/?limit=…&page=…`           | replies to a comment         |
| `GET /members/api/comments/counts/?ids=…`                         | comment counts               |

Notes:

- These endpoints only work while comments are switched on. A host preparing a copy must not set `comments_enabled: off` before the run. If a site already has comments off, its visitors see none, so there is nothing to keep.
- The public serializer only returns the public member fields (`id`, `uuid`, `name`, `expertise`, `avatar_image`). Member emails are never available and never written.
- For each page that contains `script[data-ghost-comments]`, read `data-post-id`, then fetch every page of top-level comments and every page of replies.
- comments-ui offers three sort orders: `count__net_score desc, created_at desc` ("Best"; older Ghost versions use `count__likes desc, created_at desc`, which the archiver falls back to), `created_at desc` and `created_at asc`. "Best" depends on like/dislike scores that the replay script cannot recompute reliably. So the archiver saves the order of comment ids for each sort order, as Ghost returned it.
- Avatar images are downloaded into the archive, and `avatar_image` is rewritten to the archive path. The replay script turns it into a URL on whatever host serves the archive.
- `liked` and `disliked` are reset to `false`: they described the visitor the archiver was, not the comment.
- The Content API settings comments-ui reads at start-up are saved too.
- On paid posts, an anonymous visitor's page has no comments script tag, because Ghost doesn't render the helper without access. The archive matches that. With `includeGatedContent`, the full post and its comments both appear.

## Archive layout

```
/_archive/external/cdn.jsdelivr.net/ghost/comments-ui@~1.6/umd/comments-ui.min.js
                                       the bundle the site loaded, copied like any external file
/_archive/comments-replay.js           the replay script
/_archive/comments/<post_id>.json      comments, replies, sort orders (one per post with comments-ui)
/_archive/comments/counts.json         counts for comment-count elements
/_archive/comments/settings.json       the Content API settings comments-ui reads
/_archive/external/…                   avatars, with the other external files
```

Ghost loads comments-ui by a version range (`@~1.6`). The archive keeps the copy that range resolved to on the day of archiving, so the version is fixed from then on. The bundle is always copied, even with `--no-external-assets`.

The page's `script[data-ghost-comments]` keeps its `data-*` attributes (accent colour, colour scheme, avatar saturation, title, count, locale), except `data-admin`: without it, comments-ui doesn't load Ghost Admin's sign-in check frame. `src` is rewritten to the copied bundle. `comments-replay.js` is inserted before the first comment script, without `defer`, so `fetch` is wrapped before comments-ui or Ghost's `comment-counts.min.js` runs. Ghost's `comment-counts.min.js` (a site file) and the `[data-ghost-comment-count]` elements on listing pages are kept as they are.

## Replay script behaviour

`comments-replay.js` wraps `window.fetch` and answers only requests to this site's own `/members/api/` and `/ghost/api/content/settings/`. Everything else goes to the real `fetch`.

| Request from comments-ui                                                                | Answer                                  |
| --------------------------------------------------------------------------------------- | --------------------------------------- |
| `members/api/comments/post/:id/` with `order`, `page`, `limit`, `filter=created_at:<=…` | slice of the saved list for that order  |
| `members/api/comments/:id/replies/` with `page`, `limit`, or `filter=id:>'…'`           | slice of the saved replies              |
| `members/api/comments/counts/`                                                          | from `counts.json`                      |
| `members/api/member/`, `members/api/session/`                                           | logged-out response (`204`, empty body) |
| `ghost/api/content/settings/`                                                           | `settings.json`, saved at archive time  |
| any `POST`, `PUT` or `DELETE`                                                           | `403`; nothing is sent anywhere         |

Responses use Ghost's own JSON shape, including `meta.pagination`.

## Read-only appearance

comments-ui has no read-only mode. Logged-out visitors always see the "join the discussion" box, plus reply and like buttons that open Portal, which does not exist in the archive.

- **For now:** the replay script watches for comments-ui's frames (iframes without a `src`) and injects a stylesheet into each. It hides the call-to-action box, the comment forms and the reply and "more" buttons (`data-testid` `cta-box`, `main-form`, `form`, `reply-button`, `more-button`), and makes the like and dislike buttons display-only (`like-button`, `dislike-button`), so their counts still show. The selectors are comments-ui's test ids, which are more stable than its class names. A new comments-ui version still needs checking once, when the first archive uses it.
- **Upstream:** propose a `data-readonly` attribute to Ghost that makes comments-ui render without any input controls. Once it ships, the replay script sets it and drops the CSS for those versions.

## Options

| Option     | Default | Effect                                                             |
| ---------- | ------- | ------------------------------------------------------------------ |
| `comments` | `true`  | `false` removes the comments script tags and saves no comment data |

## Search

The search index is built from the posts and pages in Ghost's Content API, which has no comments, so comments are never in it.

## Removing a comment later

Removal requests (for example a GDPR erasure request) need no re-crawl. Delete the comment from `/_archive/comments/<post_id>.json`, adjust `counts.json`, then purge the CDN cache for those two files.

## Behaviour worth knowing

- comments-ui only loads its comments when the comments section scrolls into view. That's Ghost's own behaviour, and the replay keeps it.
- Comments made in the same second sort the same way in every order, because Ghost stores `created_at` to the second. The archive matches what Ghost returned.

## Open questions

- Which comments-ui versions are currently live across Synaps Media and Magic Pages sites. Each one should be checked once against the read-only selectors.
