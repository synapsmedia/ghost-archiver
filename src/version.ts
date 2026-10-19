import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** Set by the Docker build to the released version; otherwise the source version with `-dev`. */
const { GHOST_ARCHIVER_VERSION = `${pkg.version}-dev` } = process.env;

export const VERSION = GHOST_ARCHIVER_VERSION;
export const USER_AGENT = `ghost-archiver/${VERSION} (+https://github.com/synapsmedia/ghost-archiver)`;
