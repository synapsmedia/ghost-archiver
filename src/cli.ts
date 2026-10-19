import { archive } from './archive.js';
import { createLogger } from './log.js';
import { HELP, parseCli } from './options.js';
import { retargetArchive } from './retarget.js';
import { VERSION } from './version.js';

/**
 * Container entrypoint. Logs go to stderr; stdout gets one JSON line with
 * the result, for hosts to read. Exit codes: 0 complete, 1 failed,
 * 2 archive written but incomplete.
 */
async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseCli(process.argv.slice(2), process.env);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n\n${HELP}\n`);
    return 1;
  }
  if ('help' in parsed) {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  if ('version' in parsed) {
    process.stdout.write(VERSION + '\n');
    return 0;
  }

  const log = createLogger({ format: parsed.logFormat, debug: parsed.debug });
  if ('command' in parsed) {
    try {
      const result = await retargetArchive(parsed.outDir, parsed.targetUrl, log);
      process.stdout.write(JSON.stringify({ ok: true, ...result }) + '\n');
      return 0;
    } catch (err) {
      log.error('retarget failed', { reason: (err as Error).message });
      process.stdout.write(JSON.stringify({ ok: false, error: (err as Error).message }) + '\n');
      return 1;
    }
  }
  try {
    const result = await archive(parsed.archive, log);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        complete: result.complete,
        stats: result.manifest.stats,
        completeness: result.manifest.completeness,
      }) + '\n',
    );
    if (!result.complete)
      log.warn('archive is incomplete', { missing: result.manifest.completeness.missing });
    return result.complete ? 0 : 2;
  } catch (err) {
    log.error('archive failed', { reason: (err as Error).message });
    process.stdout.write(JSON.stringify({ ok: false, error: (err as Error).message }) + '\n');
    return 1;
  }
}

process.exitCode = await main();
