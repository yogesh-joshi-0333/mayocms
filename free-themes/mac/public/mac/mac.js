// MAC theme behaviour (static file: CSP script-src 'self'). Progressive enhancement only:
// every section is readable without it. Mega menus, testimonial slider, FAQ, mobile menu, forms.
(function () {
  'use strict';
  var root = document.documentElement;
  root.classList.add('mac-js');

  function ready() {
    // Header mega menus: click/Enter toggles, Escape closes, closes when focus leaves.
    document.querySelectorAll('[data-mac-dropdown]').forEach(function (wrap) {
      var btn = wrap.querySelector('button');
      var menu = wrap.querySelector('.dropdown-menu');
      function set(open) {
        btn.setAttribute('aria-expanded', String(open));
        menu.classList.toggle('show', open);
      }
      btn.addEventListener('click', function () { set(btn.getAttribute('aria-expanded') !== 'true'); });
      wrap.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && btn.getAttribute('aria-expanded') === 'true') { set(false); btn.focus(); }
      });
      wrap.addEventListener('focusout', function (e) { if (!wrap.contains(e.relatedTarget)) set(false); });
      if (window.matchMedia('(hover: hover)').matches) {
        wrap.addEventListener('mouseenter', function () { set(true); });
        wrap.addEventListener('mouseleave', function () { set(false); });
      }
    });

    // Mobile menu: #menu target works without JS; here add aria-expanded, focus and Escape.
    var menu = document.getElementById('menu');
    var opener = document.querySelector('[data-mac-menu-open]');
    if (menu && opener) {
      var close = function () {
        menu.classList.remove('show');
        opener.setAttribute('aria-expanded', 'false');
        if (location.hash === '#menu') history.replaceState(null, '', location.pathname + location.search);
        opener.focus();
      };
      opener.addEventListener('click', function (e) {
        e.preventDefault();
        menu.classList.add('show');
        opener.setAttribute('aria-expanded', 'true');
        menu.focus();
      });
      menu.querySelector('[data-mac-menu-close]').addEventListener('click', function (e) { e.preventDefault(); close(); });
      menu.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    }

    // Testimonials: one quote at a time with previous/next buttons and arrow keys.
    document.querySelectorAll('[data-testimonials]').forEach(function (box) {
      var slides = box.querySelectorAll('[data-slide]');
      var controls = box.querySelector('[data-controls]');
      if (!controls || slides.length < 2) return;
      var current = box.querySelector('[data-current]');
      var index = 0;
      function show(n) {
        index = (n + slides.length) % slides.length;
        slides.forEach(function (s, i) {
          s.toggleAttribute('data-hidden', i !== index);
          if (i === index) s.removeAttribute('aria-hidden'); else s.setAttribute('aria-hidden', 'true');
        });
        current.textContent = String(index + 1).padStart(2, '0');
      }
      box.classList.add('is-ready');
      controls.hidden = false;
      show(0);
      box.querySelector('[data-prev]').addEventListener('click', function () { show(index - 1); });
      box.querySelector('[data-next]').addEventListener('click', function () { show(index + 1); });
      box.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft') show(index - 1);
        if (e.key === 'ArrowRight') show(index + 1);
      });
    });

    // FAQ: keep one answer open, like the template's accordion.
    document.querySelectorAll('[data-faq]').forEach(function (list) {
      list.addEventListener('toggle', function (e) {
        if (!e.target.open) return;
        list.querySelectorAll('details[open]').forEach(function (d) { if (d !== e.target) d.open = false; });
      }, true);
    });

    // Form block and comments: submit as JSON to Mayo's API.
    function submit(form, url, extra, okText) {
      var data = {};
      new FormData(form).forEach(function (v, k) { data[k] = v; });
      for (var k in extra) data[k] = extra[k];
      var status = form.querySelector('.form-status');
      var say = function (t) { if (status) status.textContent = t; };
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (json) {
            if (res.ok && json.success) { say((json.data && json.data.message) || okText); form.reset(); }
            else say((json.error && json.error.message) || 'Something went wrong. Please try again.');
          });
        })
        .catch(function () { say('Network error. Please try again.'); });
    }
    document.querySelectorAll('form[data-mayo-form]').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        submit(form, '/api/v1/forms/' + encodeURIComponent(form.getAttribute('data-mayo-form')) + '/submit', {}, 'Thanks, we got it.');
      });
    });
    document.querySelectorAll('form[data-mayo-comment]').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        submit(form, '/api/v1/comments', { postId: form.getAttribute('data-mayo-comment') }, 'Thanks, your comment is awaiting moderation.');
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
