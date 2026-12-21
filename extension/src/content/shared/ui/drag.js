(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;

  // Dragging must never swallow clicks meant for controls inside the handle.
  const INTERACTIVE_SELECTOR =
    'button, input, select, textarea, a, label, .eu-toggle, .eu-toggle-slider, .eu-assets-list, .eu-search';

  function isInteractive(target, handle) {
    for (let node = target; node && node !== handle; node = node.parentElement) {
      if (node.matches && node.matches(INTERACTIVE_SELECTOR)) return true;
    }
    return false;
  }

  // Repositions `el` by switching from centered placement to explicit
  // left/top while the pointer is down; released afterwards restores easing.
  function makeDraggable(el, handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    const begin = (x, y) => {
      const box = el.getBoundingClientRect();
      dragging = true;
      startX = x;
      startY = y;
      originLeft = box.left;
      originTop = box.top;
      el.style.transition = 'none'; // no easing lag while following the pointer
    };

    const move = (x, y) => {
      if (!dragging) return;
      el.style.left = originLeft + (x - startX) + 'px';
      el.style.top = originTop + (y - startY) + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.transform = 'none';
    };

    const end = () => {
      if (!dragging) return;
      dragging = false;
      el.style.transition = '';
    };

    handle.addEventListener('mousedown', (e) => {
      if (isInteractive(e.target, handle)) return;
      begin(e.clientX, e.clientY);
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => move(e.clientX, e.clientY));
    document.addEventListener('mouseup', end);

    handle.addEventListener(
      'touchstart',
      (e) => {
        if (isInteractive(e.target, handle)) return;
        const touch = e.touches[0];
        begin(touch.clientX, touch.clientY);
        e.preventDefault();
      },
      { passive: false },
    );
    document.addEventListener(
      'touchmove',
      (e) => {
        if (!dragging) return;
        const touch = e.touches[0];
        move(touch.clientX, touch.clientY);
      },
      { passive: true },
    );
    document.addEventListener('touchend', end);
  }

  ns.ui = ns.ui || {};
  ns.ui.drag = { makeDraggable };
})();
