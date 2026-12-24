// Loupe's photo viewer (free-themes/loupe/public/loupe/lightbox.js). Every photo inside a story
// ([data-lightbox]: the lead photo, image blocks and gallery pictures) becomes a button that opens it
// full screen in a <dialog>: Previous / Next buttons and the arrow keys step through the story, Escape
// or Close shuts it and focus returns to the photo. No network, no HTML strings: elements are built
// with createElement. Loaded with defer (CSP script-src 'self'); without it the photos stay plain.
(function () {
  'use strict';
  var story = document.querySelector('[data-lightbox]');
  if (!story || typeof HTMLDialogElement === 'undefined') return;
  var imgs = Array.prototype.slice.call(story.querySelectorAll('.stage-photo, .blk-figure img, .blk-gallery img'));
  if (imgs.length === 0) return;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  var dialog = el('dialog', 'lightbox');
  dialog.setAttribute('aria-label', 'Photo viewer');
  var figure = el('figure', 'lightbox-figure');
  var big = el('img', 'lightbox-photo');
  var caption = el('figcaption', 'lightbox-caption');
  var count = el('p', 'lightbox-count');
  count.setAttribute('aria-live', 'polite');
  var prev = el('button', 'lightbox-btn lightbox-prev', 'Previous');
  var next = el('button', 'lightbox-btn lightbox-next', 'Next');
  var close = el('button', 'lightbox-btn lightbox-close', 'Close');
  [prev, next, close].forEach(function (b) { b.type = 'button'; });
  figure.appendChild(big);
  figure.appendChild(caption);
  dialog.appendChild(close);
  dialog.appendChild(figure);
  dialog.appendChild(prev);
  dialog.appendChild(next);
  dialog.appendChild(count);
  document.body.appendChild(dialog);

  var current = 0;
  var opener = null;

  function show(i) {
    current = (i + imgs.length) % imgs.length;
    var img = imgs[current];
    big.src = img.currentSrc || img.src;
    big.alt = img.alt;
    caption.textContent = img.alt;
    caption.hidden = !img.alt;
    count.textContent = 'Photo ' + (current + 1) + ' of ' + imgs.length;
    prev.hidden = next.hidden = imgs.length < 2;
  }

  imgs.forEach(function (img, i) {
    var button = el('button', 'lightbox-open');
    button.type = 'button';
    button.setAttribute('aria-label', img.alt ? 'View full screen: ' + img.alt : 'View photo ' + (i + 1) + ' full screen');
    img.parentNode.insertBefore(button, img);
    button.appendChild(img);
    button.addEventListener('click', function () {
      opener = button;
      show(i);
      dialog.showModal();
      close.focus();
    });
  });

  prev.addEventListener('click', function () { show(current - 1); });
  next.addEventListener('click', function () { show(current + 1); });
  close.addEventListener('click', function () { dialog.close(); });
  dialog.addEventListener('click', function (e) { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(current - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); show(current + 1); }
  });
  dialog.addEventListener('close', function () {
    big.removeAttribute('src');
    if (opener) opener.focus();
  });
})();
