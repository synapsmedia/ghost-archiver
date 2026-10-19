/*
 * Ghost Archiver: read-only comments for archived Ghost sites.
 *
 * Ghost's comments app (comments-ui) and its comment-count script load
 * everything from the site's members API, which an archive doesn't have.
 * This script runs before them and answers those requests from the JSON
 * files saved in the archive, so the real app draws the comments exactly as
 * it did on the live site. Nothing is sent anywhere: every request to the
 * members API is answered here, and anything that would change data is
 * refused. See docs/design/comments-replay.md in the ghost-archiver repo.
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var archiveDir = new URL('./', script.src); // .../_archive/
  var archiveRoot = new URL('../', archiveDir);
  var dataDir = new URL('comments/', archiveDir);
  var realFetch = window.fetch.bind(window);
  var files = {};

  function load(name) {
    if (!files[name]) {
      files[name] = realFetch(new URL(name, dataDir).href).then(function (res) {
        return res.ok ? res.json() : null;
      });
    }
    return files[name];
  }

  function respond(status, body) {
    var init = { status: status, headers: { 'content-type': 'application/json' } };
    return Promise.resolve(new Response(body == null ? null : JSON.stringify(body), init));
  }

  function notFound() {
    return respond(404, { errors: [{ message: 'Not found' }] });
  }

  /** Avatars are stored as archive paths; resolve them against wherever the archive is served. */
  function localized(comment) {
    var copy = Object.assign({}, comment);
    if (copy.member && copy.member.avatar_image && !/^https?:/.test(copy.member.avatar_image)) {
      copy.member = Object.assign({}, copy.member, {
        avatar_image: new URL(copy.member.avatar_image, archiveRoot).href,
      });
    }
    if (Array.isArray(copy.replies)) copy.replies = copy.replies.map(localized);
    return copy;
  }

  function paginate(items, params, defaultLimit) {
    var limit =
      params.get('limit') === 'all' ? items.length || 1 : Number(params.get('limit')) || defaultLimit;
    var page = Number(params.get('page')) || 1;
    var pages = Math.max(1, Math.ceil(items.length / limit));
    return respond(200, {
      comments: items.slice((page - 1) * limit, page * limit).map(localized),
      meta: {
        pagination: {
          page: page,
          limit: limit,
          pages: pages,
          total: items.length,
          next: page < pages ? page + 1 : null,
          prev: page > 1 ? page - 1 : null,
        },
      },
    });
  }

  function orderName(order) {
    if (!order) return 'best';
    if (order.indexOf('count__') !== -1) return 'best';
    if (order.indexOf('created_at asc') !== -1) return 'oldest';
    return 'newest';
  }

  /** The filters comments-ui sends: `created_at:<=<date>` and `id:>'<id>'`. */
  function applyFilter(items, filter) {
    if (!filter) return items;
    var createdAt = /created_at:<=['"]?([^'"+]+)/.exec(filter);
    if (createdAt) {
      var limit = new Date(createdAt[1]).getTime();
      items = items.filter(function (c) {
        return new Date(c.created_at).getTime() <= limit;
      });
    }
    var after = /id:>['"]?([0-9a-f]+)/.exec(filter);
    if (after) {
      items = items.filter(function (c) {
        return c.id > after[1];
      });
    }
    return items;
  }

  function currentPostId() {
    var tag = document.querySelector('script[data-ghost-comments]');
    return tag && tag.getAttribute('data-post-id');
  }

  function findComment(data, id) {
    if (data.comments[id]) return data.comments[id];
    for (var parent in data.replies) {
      var found = data.replies[parent].filter(function (c) {
        return c.id === id;
      })[0];
      if (found) return found;
    }
    return null;
  }

  function members(path, params) {
    if (path === 'member/' || path === 'session/') return respond(204, null); // nobody is signed in
    if (path === 'comments/counts/') {
      return load('counts.json').then(function (counts) {
        var ids = (params.get('ids') || '').split(',').filter(Boolean);
        var result = {};
        ids.forEach(function (id) {
          result[id] = (counts && counts[id]) || 0;
        });
        return respond(200, result);
      });
    }
    var match = /^comments\/post\/([0-9a-f]+)\/$/.exec(path);
    if (match) {
      return load(match[1] + '.json').then(function (data) {
        if (!data) return paginate([], params, 20);
        var ids = data.orders[orderName(params.get('order'))] || data.orders.newest;
        var items = ids.map(function (id) {
          return data.comments[id];
        });
        return paginate(applyFilter(items, params.get('filter')), params, 20);
      });
    }
    match = /^comments\/([0-9a-f]+)\/replies\/$/.exec(path);
    if (match) {
      var commentId = match[1];
      return load(currentPostId() + '.json').then(function (data) {
        var replies = (data && data.replies[commentId]) || [];
        return paginate(applyFilter(replies, params.get('filter')), params, 5);
      });
    }
    match = /^comments\/([0-9a-f]+)\/$/.exec(path);
    if (match) {
      var id = match[1];
      return load(currentPostId() + '.json').then(function (data) {
        var comment = data && findComment(data, id);
        return comment ? respond(200, { comments: [localized(comment)] }) : notFound();
      });
    }
    return notFound();
  }

  window.fetch = function (input, init) {
    var url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var membersAt = url.pathname.indexOf('/members/api/');
    var isSettings = /\/ghost\/api\/content\/settings\/?$/.test(url.pathname);
    if (membersAt === -1 && !isSettings) return realFetch(input, init);
    if (method !== 'GET') return respond(403, { errors: [{ message: 'This site is archived.' }] });
    if (isSettings) {
      return load('settings.json').then(function (settings) {
        return settings ? respond(200, settings) : notFound();
      });
    }
    var path = url.pathname.slice(membersAt + '/members/api/'.length);
    if (path.charAt(path.length - 1) !== '/') path += '/';
    return members(path, url.searchParams);
  };

  /*
   * comments-ui has no read-only mode. Inside its frames, hide everything
   * that would add, reply, report or sign in, and make likes display-only.
   */
  var READ_ONLY_CSS =
    '[data-testid="cta-box"],[data-testid="main-form"],[data-testid="form"],' +
    '[data-testid="reply-button"],[data-testid="more-button"]{display:none!important}' +
    '[data-testid="like-button"],[data-testid="dislike-button"]{pointer-events:none!important}';

  function makeReadOnly(frame) {
    function inject() {
      var doc;
      try {
        doc = frame.contentDocument;
      } catch {
        return;
      }
      if (!doc || !doc.head || doc.getElementById('ghost-archiver-read-only')) return;
      var style = doc.createElement('style');
      style.id = 'ghost-archiver-read-only';
      style.textContent = READ_ONLY_CSS;
      doc.head.appendChild(style);
    }
    frame.addEventListener('load', inject);
    inject();
  }

  new MutationObserver(function (mutations) {
    mutations.forEach(function (mutation) {
      mutation.addedNodes.forEach(function (node) {
        if (node.nodeType !== 1) return;
        if (node.tagName === 'IFRAME' && !node.getAttribute('src')) makeReadOnly(node);
        if (node.querySelectorAll) node.querySelectorAll('iframe:not([src])').forEach(makeReadOnly);
      });
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
