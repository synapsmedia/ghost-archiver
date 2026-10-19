# Serving archives

An archive is a folder of static files. Any static host works, but four things need handling that plain "serve this folder" setups often get wrong:

| What                               | Why                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `/about/` → `about/index.html`     | every Ghost page is stored as a folder with an `index.html`                   |
| `/about` → `/about/` (301)         | Ghost's URLs end in a slash; links inside the archive are relative to it      |
| `404.html` with status 404         | missing pages get the site's own 404 page                                     |
| RSS feeds as `application/rss+xml` | feeds are stored at `rss/index.html`, which would otherwise be served as HTML |

`_redirects` and `_headers` (rules for Netlify and Cloudflare Pages) are kept private. Redirects work everywhere anyway: every old URL has a small redirect page in the archive.

There are tested configurations for [Caddy](https://caddyserver.com) and [nginx](https://nginx.org), each with a `compose.yaml`:

| Setup                                   | Caddy                                        | nginx                                        |
| --------------------------------------- | -------------------------------------------- | -------------------------------------------- |
| One archive in a folder                 | [caddy/folder](caddy/folder)                 | [nginx/folder](nginx/folder)                 |
| Archives in object storage (B2, R2, S3) | [caddy/object-storage](caddy/object-storage) | [nginx/object-storage](nginx/object-storage) |

## One archive from a folder

Put the archive in `./archive` next to the `compose.yaml` and run `docker compose up -d`. The site is at `http://localhost:8080`. To serve several archives from one server, mount a folder of archives and use the host name as the folder name; the comments in each config show the one-line change.

## Many archives from object storage

For hosting many archives, keep them in a bucket, one folder per archive, and let the server fetch files from the bucket on request. Nothing is stored on the server itself (nginx can keep a bounded cache). The bucket must be publicly readable.

The server picks the archive folder from the `X-Archive` request header, or from the host name when there's no header. Having the CDN in front set `X-Archive` per site means one folder serves every host name that site has, and moving an archive to a new domain (see [Serving from another address](../../README.md#serving-from-another-address)) doesn't involve the server at all. Archive names are restricted to lowercase letters, digits, dots and dashes.

Settings, as environment variables:

| Variable                 | Example                        | Meaning                                                                                                                   |
| ------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `ARCHIVE_STORAGE_URL`    | `https://f003.backblazeb2.com` | the bucket's public origin                                                                                                |
| `ARCHIVE_STORAGE_PATH`   | `/file/my-archives-bucket`     | path to the bucket on that origin (B2's download URL); empty for an S3-style `https://<bucket>.s3.<region>.amazonaws.com` |
| `ARCHIVE_CACHE_MAX_SIZE` | `10g`                          | nginx only: size of the local cache                                                                                       |
| `ARCHIVE_RESOLVER`       | `127.0.0.11`                   | nginx only: DNS resolver (Docker's own inside Compose)                                                                    |

**Caddy or nginx?** Both serve the same results. Caddy's configuration is shorter. nginx adds a local cache of a fixed maximum size, and keeps serving cached files if the bucket can't be reached; with Caddy, the CDN in front is the only cache. Either way, put a CDN in front: archives don't change, so it can cache them for a long time.

## Testing a setup

These requests should behave as listed (with `-H 'X-Archive: <name>'` for the object-storage setups):

```bash
curl -I http://localhost:8080/                  # 200, the home page
curl -I http://localhost:8080/some-post         # 301 to /some-post/
curl -I http://localhost:8080/rss/              # 200, Content-Type: application/rss+xml
curl -I http://localhost:8080/no-such-page/     # 404, with the archive's 404.html as the body
curl -I http://localhost:8080/_redirects        # 404
```
