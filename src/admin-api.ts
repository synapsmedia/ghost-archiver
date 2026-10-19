import { createHmac } from 'node:crypto';
import type { FetchedResponse, Fetcher } from './fetcher.js';
import type { Site } from './site.js';

/**
 * Read-only use of Ghost's Admin API, with the Admin API key of a custom
 * integration or an Administrator's staff access token (both `<id>:<secret>`).
 * The archiver only ever sends GET requests with it.
 */

/** A short-lived Admin API token, signed with the key's secret (Ghost's documented JWT scheme). */
export function adminToken(key: string, now = Math.floor(Date.now() / 1000)): string {
  const [id, secret] = key.split(':');
  if (!id || !secret || !/^[0-9a-f]+$/i.test(secret)) {
    throw new Error('The Admin API key must look like <id>:<secret>');
  }
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT', kid: id })}.${encode({ iat: now, exp: now + 300, aud: '/admin/' })}`;
  const signature = createHmac('sha256', Buffer.from(secret, 'hex')).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

/** GET from the Admin API. Throws unless Ghost answers 200. */
export async function adminGet(
  site: Site,
  fetcher: Fetcher,
  key: string,
  path: string,
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<FetchedResponse> {
  const url = path.startsWith('http') ? new URL(path) : site.urlFor(`ghost/api/admin/${path}`);
  const fetched = await fetcher.get(url, {
    headers: { authorization: `Ghost ${adminToken(key)}` },
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  if (fetched.status !== 200) {
    await fetched.response.body?.cancel();
    const where = fetched.redirectTo ? ` (redirected to ${fetched.redirectTo.origin})` : '';
    throw new Error(`Admin API ${url.pathname} returned HTTP ${fetched.status}${where}`);
  }
  return fetched;
}
