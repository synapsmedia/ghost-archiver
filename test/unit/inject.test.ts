import { describe, expect, it } from 'vitest';
import { compileInjection } from '../../src/inject.js';

const page = '<html><head></head><body class="post"><p>Hi</p></body></html>';

describe('compileInjection', () => {
  it('goes before </body> by default', () => {
    expect(compileInjection({ html: '<script src="/b.js"></script>' })(page)).toBe(
      '<html><head></head><body class="post"><p>Hi</p><script src="/b.js"></script></body></html>',
    );
  });

  it('takes other search text and a replacement template', () => {
    const inject = compileInjection({
      html: '<meta name="x">',
      search: '</head>',
      replace: '{match}{inject}',
    });
    expect(inject(page)).toBe('<html><head></head><meta name="x"><body class="post"><p>Hi</p></body></html>');
  });

  it('takes a regular expression, e.g. right after the opening body tag', () => {
    const inject = compileInjection({
      html: '<div id="notice"></div>',
      search: '/<body[^>]*>/',
      replace: '{match}{inject}',
    });
    expect(inject(page)).toContain('<body class="post"><div id="notice"></div><p>Hi</p>');
  });

  it('can replace the match entirely, and says when it finds nothing', () => {
    expect(
      compileInjection({ html: 'Hello', search: '<p>Hi</p>', replace: '<p>{inject}</p>' })(page),
    ).toContain('<p>Hello</p>');
    expect(compileInjection({ html: 'x', search: '</main>' })(page)).toBeNull();
  });

  it('treats search text literally unless it is a /regex/', () => {
    expect(compileInjection({ html: 'x', search: '(Hi)' })('<p>(Hi)</p>')).toBe('<p>x(Hi)</p>');
  });
});
