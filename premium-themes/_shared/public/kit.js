// Premium theme kit: dark-mode preference, mobile menu, form and comment submission.
// Loaded from <head> without defer so the saved colour scheme applies before first paint.
(function () {
  var root = document.documentElement;
  var KEY = 'mayo-theme';
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { /* storage blocked */ }
  if (saved === 'dark' || saved === 'light') root.setAttribute('data-theme', saved);
  root.classList.add('js');

  function isDark() {
    var t = root.getAttribute('data-theme');
    if (t) return t === 'dark';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function status(form, ok, text) {
    var el = form.querySelector('.form-status');
    if (!el) return;
    el.textContent = text;
    el.className = 'form-status ' + (ok ? 'is-ok' : 'is-error');
  }

  function submitJson(form, url, extra, okFallback) {
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    for (var k in extra) data[k] = extra[k];
    var button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (json) {
          if (res.ok && json.success) {
            status(form, true, (json.data && json.data.message) || okFallback);
            form.reset();
          } else {
            status(form, false, (json.error && json.error.message) || 'Something went wrong. Please try again.');
          }
        });
      })
      .catch(function () { status(form, false, 'Network error. Please try again.'); })
      .then(function () { if (button) button.disabled = false; });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var toggle = document.querySelector('[data-theme-toggle]');
    if (toggle) {
      toggle.hidden = false;
      toggle.setAttribute('aria-pressed', String(isDark()));
      toggle.addEventListener('click', function () {
        var next = isDark() ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try { localStorage.setItem(KEY, next); } catch (e) { /* storage blocked */ }
        toggle.setAttribute('aria-pressed', String(next === 'dark'));
      });
    }

    document.querySelectorAll('.menu-toggle').forEach(function (btn) {
      var list = document.getElementById(btn.getAttribute('aria-controls'));
      if (!list) return;
      btn.hidden = false;
      btn.addEventListener('click', function () {
        var open = btn.getAttribute('aria-expanded') !== 'true';
        btn.setAttribute('aria-expanded', String(open));
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && btn.getAttribute('aria-expanded') === 'true') {
          btn.setAttribute('aria-expanded', 'false');
          btn.focus();
        }
      });
    });

    document.querySelectorAll('form[data-mayo-form]').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        submitJson(form, '/api/v1/forms/' + encodeURIComponent(form.getAttribute('data-mayo-form')) + '/submit', {}, 'Thanks, we got it.');
      });
    });

    document.querySelectorAll('form[data-mayo-comment]').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        submitJson(form, '/api/v1/comments', { postId: form.getAttribute('data-mayo-comment') }, 'Thanks, your comment is awaiting moderation.');
      });
    });
  });
})();
