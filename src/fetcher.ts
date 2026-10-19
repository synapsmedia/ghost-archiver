import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from './log.js';
import type { Site } from './site.js';

export interface FetchedResponse {
  /** Public URL that was requested. */
  url: URL;
  status: number;
  contentType: string;
  /** Set for 3xx responses from the site: where Ghost redirected to (public URL). */
  redirectTo?: URL;
  response: Response;
}

export interface FetcherOptions {
  userAgent: string;
  timeoutMs: number;
  retries?: number;
  log: Logger;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * All HTTP goes through here. Requests for the site are sent to the upstream
 * Ghost with `X-Forwarded-Proto` set to the public protocol, so Ghost treats
 * them as secure and doesn't redirect plain-HTTP requests to the public
 * https URL. Redirects from the site are never followed automatically: a
 * redirect to the public origin would otherwise reach the live site. They
 * are returned to the caller, which maps them back onto the upstream.
 */
export class Fetcher {
  private readonly retries: number;

  constructor(
    private readonly site: Site,
    private readonly options: FetcherOptions,
  ) {
    this.retries = options.retries ?? 3;
  }

  async get(
    url: URL,
    {
      timeoutMs = this.options.timeoutMs,
      headers: extra = {},
    }: { timeoutMs?: number; headers?: Record<string, string> } = {},
  ): Promise<FetchedResponse> {
    const internal = this.site.isInternal(url);
    const target = internal ? this.site.toUpstream(url) : url;
    const headers: Record<string, string> = { 'user-agent': this.options.userAgent };
    if (internal) {
      headers['x-forwarded-proto'] = this.site.url.protocol.slice(0, -1);
      // Extra headers (the Admin API token) only ever go to the site itself.
      Object.assign(headers, extra);
    }

    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(target, {
          headers,
          redirect: internal ? 'manual' : 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if ((response.status >= 500 || response.status === 429) && attempt < this.retries) {
          await response.body?.cancel();
          await this.backoff(attempt, url, `HTTP ${response.status}`);
          continue;
        }
        const result: FetchedResponse = {
          url,
          status: response.status,
          contentType: response.headers.get('content-type') ?? '',
          response,
        };
        const location = response.headers.get('location');
        if (internal && REDIRECT_STATUSES.has(response.status) && location) {
          result.redirectTo = this.site.toPublic(new URL(location, target));
          await response.body?.cancel();
        }
        return result;
      } catch (err) {
        if (attempt >= this.retries) throw err;
        await this.backoff(attempt, url, (err as Error).message);
      }
    }
  }

  private async backoff(attempt: number, url: URL, reason: string): Promise<void> {
    const delay = 500 * 2 ** attempt;
    this.options.log.debug('retrying', { url: url.href, reason, delayMs: delay });
    await sleep(delay);
  }
}
