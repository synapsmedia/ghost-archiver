import { describe, expect, it } from 'vitest';
import { Referrers } from '../../src/referrers.js';
import { Site } from '../../src/site.js';

const site = new Site(new URL('https://example.com/'), new URL('http://ghost:2368'));

describe('Referrers', () => {
  it('matches pages however the link was written', () => {
    const referrers = new Referrers(site);
    referrers.add(new URL('https://example.com/missing#top'), 'https://example.com/a/');
    referrers.add(new URL('https://example.com/missing/'), 'https://example.com/b/');
    expect(referrers.get('https://example.com/missing/')).toEqual([
      'https://example.com/a/',
      'https://example.com/b/',
    ]);
  });

  it('matches files without their query string, and keeps external URLs whole', () => {
    const referrers = new Referrers(site);
    referrers.add(new URL('https://example.com/content/a.jpg?v=1'), 'https://example.com/a/');
    referrers.add(new URL('https://cdn.example.net/x.css?v=2'), 'https://example.com/b/');
    expect(referrers.get('https://example.com/content/a.jpg')).toEqual(['https://example.com/a/']);
    expect(referrers.get('https://cdn.example.net/x.css?v=2')).toEqual(['https://example.com/b/']);
    expect(referrers.get('https://cdn.example.net/x.css')).toEqual([]);
  });

  it('keeps at most ten places per URL', () => {
    const referrers = new Referrers(site);
    for (let i = 0; i < 15; i++)
      referrers.add(new URL('https://example.com/x/'), `https://example.com/${i}/`);
    expect(referrers.get('https://example.com/x/')).toHaveLength(10);
  });
});
