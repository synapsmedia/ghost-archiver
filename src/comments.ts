import type { LocalizeAsset } from './css.js';
import type { Fetcher } from './fetcher.js';
import type { Site } from './site.js';

/**
 * Read-only comments: the comments are saved from the same public members
 * API endpoints Ghost's comments app (comments-ui) uses, and replayed on the
 * archived pages by `runtime/comments-replay.js`, which answers that app's
 * requests from these files. See docs/design/comments-replay.md.
 */
export const COMMENTS_DIR = '_archive/comments/';
export const REPLAY_SCRIPT_PATH = '_archive/comments-replay.js';

/** comments-ui's sort options, in the order the replay script looks them up. */
const ORDERS = {
  best: ['count__net_score desc, created_at desc', 'count__likes desc, created_at desc'],
  newest: ['created_at desc'],
  oldest: ['created_at asc'],
} as const;
type Order = keyof typeof ORDERS;

const PAGE_LIMIT = 100;
const COUNT_BATCH = 50;

interface Comment {
  id: string;
  member?: { avatar_image?: string | null } | null;
  count?: { replies?: number };
  replies?: Comment[];
  liked?: boolean;
  disliked?: boolean;
  [field: string]: unknown;
}

interface Page {
  comments: Comment[];
  meta?: { pagination?: { next?: number | null; total?: number } };
}

/** What `<post id>.json` holds. */
export interface PostComments {
  postId: string;
  /** Top-level comments as the API returned them (with their first replies), by id. */
  comments: Record<string, Comment>;
  /** Comment ids for each sort order, as Ghost sorted them. */
  orders: Record<Order, string[]>;
  /** Every reply of each top-level comment, oldest first, as Ghost returned them. */
  replies: Record<string, Comment[]>;
  /** Top-level comments plus replies. */
  total: number;
}

export class CommentsCapture {
  constructor(
    private readonly site: Site,
    private readonly fetcher: Fetcher,
    private readonly localize: LocalizeAsset,
  ) {}

  /** Every comment and reply on a post. */
  async post(postId: string): Promise<PostComments> {
    const result: PostComments = {
      postId,
      comments: {},
      orders: { best: [], newest: [], oldest: [] },
      replies: {},
      total: 0,
    };
    for (const order of Object.keys(ORDERS) as Order[]) {
      const comments = await this.allInOrder(postId, order);
      result.orders[order] = comments.map((comment) => comment.id);
      for (const comment of comments) result.comments[comment.id] ??= comment;
    }

    for (const comment of Object.values(result.comments)) {
      if (comment.count?.replies) {
        result.replies[comment.id] = await this.collect(`comments/${comment.id}/replies/`, {});
      }
    }

    const all = [
      ...Object.values(result.comments),
      ...Object.values(result.replies).flat(),
      ...Object.values(result.comments).flatMap((comment) => comment.replies ?? []),
    ];
    for (const comment of new Set(all)) await this.clean(comment);
    result.total = Object.keys(result.comments).length + Object.values(result.replies).flat().length;
    return result;
  }

  /** Comment counts, as `comment-counts.min.js` and comments-ui read them. */
  async counts(postIds: string[]): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (let i = 0; i < postIds.length; i += COUNT_BATCH) {
      const url = this.endpoint('comments/counts/');
      url.searchParams.set('ids', postIds.slice(i, i + COUNT_BATCH).join(','));
      Object.assign(counts, await this.json<Record<string, number>>(url));
    }
    return counts;
  }

  /** The Content API settings comments-ui reads when it starts. */
  async settings(apiUrl: string, key: string): Promise<unknown> {
    const url = new URL('settings/', apiUrl.endsWith('/') ? apiUrl : apiUrl + '/');
    url.searchParams.set('key', key);
    return this.json(url);
  }

  private async allInOrder(postId: string, order: Order): Promise<Comment[]> {
    let lastError: unknown;
    for (const variant of ORDERS[order]) {
      try {
        return await this.collect(`comments/post/${postId}/`, { order: variant });
      } catch (err) {
        // Older Ghost versions sort "best" by likes; newer ones by net score.
        lastError = err;
      }
    }
    throw lastError;
  }

  private async collect(path: string, params: Record<string, string>): Promise<Comment[]> {
    const comments: Comment[] = [];
    for (let page = 1; ; page++) {
      const url = this.endpoint(path);
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
      url.searchParams.set('limit', String(PAGE_LIMIT));
      url.searchParams.set('page', String(page));
      const body = await this.json<Page>(url);
      comments.push(...body.comments);
      if (!body.meta?.pagination?.next || body.comments.length === 0) return comments;
    }
  }

  /** Copies avatars into the archive and drops what was specific to the visitor. */
  private async clean(comment: Comment): Promise<void> {
    comment.liked = false;
    if ('disliked' in comment) comment.disliked = false;
    const avatar = comment.member?.avatar_image;
    if (avatar && comment.member) {
      const resolved = this.site.resolve(avatar, this.site.url);
      const archived = resolved ? await this.localize(resolved) : null;
      // An archive path; the replay script turns it into a URL on whatever host serves the archive.
      if (archived !== null) comment.member.avatar_image = archived;
    }
  }

  private endpoint(path: string): URL {
    return this.site.urlFor(`members/api/${path}`);
  }

  private async json<T>(url: URL): Promise<T> {
    const fetched = await this.fetcher.get(url);
    if (fetched.status !== 200) {
      await fetched.response.body?.cancel();
      throw new Error(`${url.pathname} returned HTTP ${fetched.status}`);
    }
    return (await fetched.response.json()) as T;
  }
}
