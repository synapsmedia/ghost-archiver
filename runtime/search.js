/*
 * Ghost Archiver: site search for archived Ghost sites.
 *
 * Ghost themes open search with any element carrying `data-ghost-search`.
 * This script keeps those buttons working by opening Pagefind's search
 * modal instead of Ghost's search, which needs a running Ghost. Pagefind's
 * files load on first use only.
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var bundle = new URL('pagefind/', script.src);
  var baseUrl = script.getAttribute('data-base-url') || '/';
  var ready = null;

  function load() {
    if (ready) return ready;
    ready = new Promise(function (resolve, reject) {
      var css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = new URL('pagefind-component-ui.css', bundle).href;
      document.head.appendChild(css);

      var config = document.createElement('pagefind-config');
      config.setAttribute('bundle-path', bundle.pathname);
      config.setAttribute('base-url', baseUrl);
      document.body.appendChild(config);
      var modal = document.createElement('pagefind-modal');
      modal.setAttribute('reset-on-close', '');
      document.body.appendChild(modal);

      var ui = document.createElement('script');
      ui.type = 'module';
      ui.src = new URL('pagefind-component-ui.js', bundle).href;
      ui.onerror = reject;
      document.head.appendChild(ui);
      customElements.whenDefined('pagefind-modal').then(function () {
        resolve(modal);
      });
    });
    return ready;
  }

  document.addEventListener('click', function (event) {
    var trigger = event.target.closest && event.target.closest('[data-ghost-search]');
    if (!trigger) return;
    event.preventDefault();
    load().then(function (modal) {
      // The element upgrades asynchronously after it's defined.
      requestAnimationFrame(function () {
        modal.open();
      });
    });
  });
})();
