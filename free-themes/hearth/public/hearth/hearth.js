// The theme's only script (free-themes/_shared/public/forms.js). Sends form blocks, the footer sign-up
// and the comment form to Mayo's API as JSON and shows the answer in the form's status line. Loaded
// with defer from /<theme>/<theme>.js (CSP script-src 'self'); pages read and navigate fine without it.
(function () {
  'use strict';
  function submit(form, url, extra, okText) {
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    for (var k in extra) data[k] = extra[k];
    var status = form.querySelector('.form-status');
    var button = form.querySelector('button[type="submit"]');
    var say = function (t) { if (status) status.textContent = t; };
    if (button) button.disabled = true;
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (json) {
          if (res.ok && json.success) { say((json.data && json.data.message) || okText); form.reset(); }
          else say((json.error && json.error.message) || 'Something went wrong. Please try again.');
        });
      })
      .catch(function () { say('Network error. Please try again.'); })
      .then(function () { if (button) button.disabled = false; });
  }
  function ready() {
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
    // Close an open submenu when focus or a click moves outside it, or on Escape.
    var subs = document.querySelectorAll('.has-sub details');
    function closeOthers(target) {
      subs.forEach(function (d) { if (d.open && !d.contains(target)) d.open = false; });
    }
    document.addEventListener('click', function (e) { closeOthers(e.target); });
    document.addEventListener('focusin', function (e) { closeOthers(e.target); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      subs.forEach(function (d) { if (d.open) { d.open = false; d.querySelector('summary').focus(); } });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
