import { describe, expect, it } from 'vitest';
import { parseCli, type CliOptions } from '../../src/options.js';

const parse = (argv: string[], env: NodeJS.ProcessEnv = {}) => parseCli(argv, env) as CliOptions;

describe('parseCli', () => {
  it('needs a site URL and defaults the Ghost URL to it', () => {
    expect(() => parseCli([], {})).toThrow('--site-url is required');
    const { archive } = parse(['--site-url', 'https://example.com']);
    expect(archive.ghostUrl.href).toBe('https://example.com/');
    expect(archive).toMatchObject({ outDir: '/out', concurrency: 4, localizeExternalAssets: true });
  });

  it('reads environment variables, with flags taking precedence', () => {
    const { archive, logFormat } = parse(['--concurrency', '8'], {
      SITE_URL: 'https://example.com',
      GHOST_URL: 'http://ghost:2368',
      CONCURRENCY: '2',
      LOCALIZE_EXTERNAL_ASSETS: 'false',
      LOG_FORMAT: 'json',
    });
    expect(archive.ghostUrl.href).toBe('http://ghost:2368/');
    expect(archive.concurrency).toBe(8);
    expect(archive.localizeExternalAssets).toBe(false);
    expect(logFormat).toBe('json');
  });

  it('supports --no-external-assets', () => {
    const { archive } = parse(['--site-url', 'https://example.com', '--no-external-assets']);
    expect(archive.localizeExternalAssets).toBe(false);
  });

  it('rejects bad values', () => {
    expect(() => parse(['--site-url', 'ftp://example.com'])).toThrow('http(s)');
    expect(() => parse(['--site-url', 'https://example.com', '--concurrency', '0'])).toThrow('positive');
    expect(() => parse(['--site-url', 'https://example.com', '--log-format', 'xml'])).toThrow('text or json');
  });

  it('handles --help and --version without other options', () => {
    expect(parseCli(['--help'], {})).toEqual({ help: true });
    expect(parseCli(['--version'], {})).toEqual({ version: true });
  });
});

describe('gated content options', () => {
  it('needs an Admin API key', () => {
    expect(() => parse(['--site-url', 'https://example.com', '--include-gated-content'])).toThrow(
      '--admin-api-key',
    );
    const { archive } = parse(['--site-url', 'https://example.com', '--include-gated-content'], {
      ADMIN_API_KEY: 'id:abcd',
    });
    expect(archive).toMatchObject({ includeGatedContent: true, adminApiKey: 'id:abcd' });
  });
});

describe('retarget command', () => {
  it('reads the target and the archive directory', () => {
    expect(parseCli(['retarget', '--target-url', 'https://x.example'], { OUT_DIR: '/data' })).toMatchObject({
      command: 'retarget',
      outDir: '/data',
      targetUrl: new URL('https://x.example/'),
    });
    expect(() => parseCli(['retarget'], {})).toThrow('--target-url is required');
    expect(parseCli(['retarget', '--help'], {})).toEqual({ help: true });
  });
});
