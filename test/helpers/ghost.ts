import { deflateSync } from 'node:zlib';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

/** The public URL the test Ghost is configured with. It doesn't resolve, so nothing can reach it by accident. */
export const SITE_URL = 'https://archive-test.example/';
const { GHOST_TEST_IMAGE = 'ghost:6-alpine' } = process.env;

/** Uploaded to Ghost by `seedGhost`; tests pass the same file to the archiver. */
export const REDIRECTS_YAML = '301:\n  /old-post/: /first-post/\n302:\n';

export const OWNER = { email: 'owner@example.com', password: 'archiver-test-pass-123' };

export interface TestGhost {
  /** Where the test reaches Ghost, e.g. http://127.0.0.1:49153 */
  upstream: string;
  container: StartedTestContainer;
}

/** Boots a stock Ghost on SQLite with an https public URL, reachable over plain HTTP. */
export async function startGhost(): Promise<TestGhost> {
  const container = await new GenericContainer(GHOST_TEST_IMAGE)
    .withEnvironment({
      NODE_ENV: 'development',
      url: SITE_URL,
      // Logging in a second time would need a code from an email.
      security__staffDeviceVerification: 'false',
      database__client: 'sqlite3',
      database__connection__filename: '/var/lib/ghost/content/data/ghost.db',
    })
    .withExposedPorts(2368)
    .withWaitStrategy(
      Wait.forHttp('/', 2368).withHeaders({ 'X-Forwarded-Proto': 'https' }).forStatusCode(200),
    )
    .withStartupTimeout(180_000)
    .start();
  return { upstream: `http://${container.getHost()}:${container.getMappedPort(2368)}`, container };
}

export interface Seeded {
  posts: { id: string; slug: string; title: string; visibility: string }[];
  pages: { slug: string }[];
  tags: string[];
  /** A sentence only inside the members-only post's paywalled part. */
  secret: string;
  imageUrl: string;
  /** Comments on the first post: two top-level comments and a reply. */
  comments: { firstPostId: string; texts: string[]; total: number; ids: { first: string; second: string } };
  /** A comment on the members-only post; only archived with `includeGatedContent`. */
  gatedComment: string;
  /** Admin API key of a custom integration, `<id>:<secret>`. */
  adminApiKey: string;
  /** The Owner's staff access token, `<id>:<secret>`; unlike integration keys it can read themes and redirects. */
  staffToken: string;
}

/** Seeds a fresh Ghost through the Admin API: owner, image, tags, posts (one members-only), a page, redirects. */
export async function seedGhost(upstream: string): Promise<Seeded> {
  const admin = new AdminClient(upstream);
  await admin.request('POST', 'authentication/setup/', {
    setup: [{ name: 'Test Owner', blogTitle: 'Archive Test', ...OWNER }],
  });
  await admin.login();

  const upload = await admin.upload('images/upload/', 'file', 'cover.png', 'image/png', testPng());
  const imageUrl = (upload.images as { url: string }[])[0]!.url;

  const posts: Seeded['posts'] = [];
  const secret = 'The paywalled sentence nobody outside should see.';
  const create = async (post: Record<string, unknown>) => {
    const created = await admin.request('POST', 'posts/?source=html', {
      posts: [{ status: 'published', ...post }],
    });
    const saved = (created.posts as { id: string; slug: string; title: string; visibility: string }[])[0]!;
    posts.push({ id: saved.id, slug: saved.slug, title: saved.title, visibility: saved.visibility });
  };

  await create({
    title: 'First post',
    slug: 'first-post',
    feature_image: imageUrl,
    tags: [{ name: 'History' }],
    html: `<p>Read the <a href="${SITE_URL}old-post/">old link</a> and the <a href="/about/">about page</a>. This <a href="/no-such-page/">link is broken</a>.</p><figure class="kg-card kg-image-card"><img src="${imageUrl}" class="kg-image" alt="cover"></figure><p>Pagefind should find the word zeppelin.</p>`,
  });
  await create({
    title: 'Members only',
    slug: 'members-only',
    visibility: 'members',
    tags: [{ name: 'Science' }],
    html: `<p>A public teaser.</p><!--members-only--><p>${secret}</p>`,
  });
  for (let i = 1; i <= 14; i++) {
    await create({ title: `Filler ${i}`, slug: `filler-${i}`, html: `<p>Filler post number ${i}.</p>` });
  }

  const member = async (name: string, email: string) =>
    (
      (await admin.request('POST', 'members/', { members: [{ name, email }] })).members as { id: string }[]
    )[0]!.id;
  const rita = await member('Rita Reader', 'rita@example.com');
  const sam = await member('Sam Second', 'sam@example.com');
  const firstPostId = posts[0]!.id;
  const texts = [
    'Rita says the zeppelin chapter was the best part.',
    'Sam replies that airships deserve a sequel.',
    'Sam also left a second top-level comment.',
  ];
  const comment = async (fields: Record<string, unknown>) =>
    (
      (await admin.request('POST', 'comments/', { comments: [{ post_id: firstPostId, ...fields }] }))
        .comments as {
        id: string;
      }[]
    )[0]!.id;
  // Distinct dates, so "Newest" and "Oldest" give different orders.
  const first = await comment({
    member_id: rita,
    html: `<p>${texts[0]}</p>`,
    created_at: '2026-01-01T10:00:00.000Z',
  });
  await comment({
    member_id: sam,
    parent_id: first,
    html: `<p>${texts[1]}</p>`,
    created_at: '2026-01-02T10:00:00.000Z',
  });
  const second = await comment({
    member_id: sam,
    html: `<p>${texts[2]}</p>`,
    created_at: '2026-01-03T10:00:00.000Z',
  });

  const gatedComment = 'Rita discusses the paywalled sentence with other members.';
  await comment({ post_id: posts[1]!.id, member_id: rita, html: `<p>${gatedComment}</p>` });

  const integration = await admin.request('POST', 'integrations/?include=api_keys', {
    integrations: [{ name: 'Ghost Archiver test' }],
  });
  const keys = (
    integration.integrations as { api_keys: { type: string; id: string; secret: string }[] }[]
  )[0]!.api_keys;
  const adminKey = keys.find((key) => key.type === 'admin')!;

  const token = (await admin.request('GET', 'users/me/token/')).apiKey as { id: string; secret: string };

  const page = await admin.request('POST', 'pages/?source=html', {
    pages: [{ title: 'Contact', slug: 'contact', status: 'published', html: '<p>Write to us.</p>' }],
  });

  await admin.upload(
    'redirects/upload/',
    'redirects',
    'redirects.yaml',
    'application/x-yaml',
    Buffer.from(REDIRECTS_YAML),
  );

  return {
    posts,
    pages: (page.pages as { slug: string }[]).map(({ slug }) => ({ slug })),
    tags: ['history', 'science'],
    secret,
    imageUrl,
    comments: { firstPostId, texts, total: 3, ids: { first, second } },
    gatedComment,
    // Ghost already returns an admin key's secret as `<id>:<secret>`, as Ghost Admin shows it.
    adminApiKey: adminKey.secret,
    staffToken: token.secret.includes(':') ? token.secret : `${token.id}:${token.secret}`,
  };
}

/** Turns the seeded site into a Turkish one, with a post that has the letters search engines trip over. */
export async function makeTurkish(upstream: string): Promise<void> {
  const admin = new AdminClient(upstream);
  await admin.login();
  await admin.request('PUT', 'settings/', { settings: [{ key: 'locale', value: 'tr' }] });
  await admin.request('POST', 'posts/?source=html', {
    posts: [
      {
        title: 'Yurtdışında yaşam',
        slug: 'yurtdisinda-yasam',
        status: 'published',
        html: '<p>Göçmenler ılık bir akşamda buluştu.</p>',
      },
    ],
  });
}

class AdminClient {
  private cookie = '';

  constructor(private readonly upstream: string) {}

  async login(): Promise<void> {
    const res = await fetch(`${this.upstream}/ghost/api/admin/session/`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ username: OWNER.email, password: OWNER.password }),
    });
    if (!res.ok) throw new Error(`login failed: HTTP ${res.status} ${await res.text()}`);
    this.cookie = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ');
  }

  async request(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.upstream}/ghost/api/admin/${path}`, {
      method,
      headers: this.headers({ 'content-type': 'application/json' }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new Error(`${method} ${path} failed: HTTP ${res.status} ${await res.text()}`);
    return res.status === 204 ? {} : ((await res.json()) as Record<string, unknown>);
  }

  async upload(
    path: string,
    field: string,
    filename: string,
    type: string,
    data: Buffer,
  ): Promise<Record<string, unknown>> {
    const form = new FormData();
    form.append(field, new Blob([data], { type }), filename);
    const res = await fetch(`${this.upstream}/ghost/api/admin/${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
    });
    if (!res.ok) throw new Error(`upload ${path} failed: HTTP ${res.status} ${await res.text()}`);
    return (await res.json()) as Record<string, unknown>;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      origin: SITE_URL.slice(0, -1),
      'x-forwarded-proto': 'https',
      ...(this.cookie ? { cookie: this.cookie } : {}),
      ...extra,
    };
  }
}

/** A 1200×630 solid-colour PNG, large enough for Ghost to make resized copies. */
function testPng(): Buffer {
  const width = 1200;
  const height = 630;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([0x15, 0x17, 0x1a], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(data: Buffer): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
