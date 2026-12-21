// First-run tour: a 4-step slider. Finishing (or skipping to the end and
// pressing Get Started) marks onboardingShown so it never reopens by itself.
(() => {
  'use strict';

  const STEP_COUNT = 4;
  let active = 0;

  const rail = document.getElementById('eu-rail');
  const steps = [...document.querySelectorAll('.eu-step')];
  const skipButton = document.getElementById('eu-skip');

  // Shared i18n runtime when its locale file has loaded, chrome.i18n otherwise.
  const t = (key, ...subs) => {
    if (!key) return '';
    const shared = window.__euGrabber && window.__euGrabber.i18n;
    const message = shared
      ? shared.getMessage(key, subs)
      : chrome.i18n.getMessage(key, subs);
    return message || key;
  };

  const paintStepLabels = () => {
    steps.forEach((step, position) => {
      const kicker = step.querySelector('.eu-kicker');
      if (kicker) {
        kicker.textContent = t('onboarding_step_label', String(position + 1), String(STEP_COUNT));
      }
    });
  };

  const goTo = (target) => {
    if (target < 0 || target >= STEP_COUNT) return;
    steps[active].classList.remove('is-now');
    active = target;
    steps[active].classList.add('is-now');
    rail.style.transform = `translateX(-${active * (100 / STEP_COUNT)}%)`;
    // No point offering Skip once the finish screen is up.
    skipButton.style.visibility = active === STEP_COUNT - 1 ? 'hidden' : 'visible';
  };

  const finish = () => {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'ONBOARDING_COMPLETE' }, location.origin);
      }
    } catch (error) {
      console.warn('[Fab and Unity Assets] could not notify host about onboarding completion:', error);
    }
    try {
      chrome.storage.local.set({ onboardingShown: true });
    } catch (error) {
      console.warn('[Fab and Unity Assets] could not persist onboardingShown:', error);
    }
  };

  // Delegated so every Next/Back button works without per-step wiring.
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    if (button.dataset.action === 'next') goTo(active + 1);
    if (button.dataset.action === 'prev') goTo(active - 1);
  });

  skipButton.addEventListener('click', () => goTo(STEP_COUNT - 1));
  document.getElementById('eu-begin').addEventListener('click', finish);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') goTo(active + 1);
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') goTo(active - 1);
  });

  // Step labels are dynamic, so repaint them whenever the locale (re)loads.
  document.addEventListener('i18n-ready', paintStepLabels);
  document.addEventListener('i18n-locale-changed', paintStepLabels);

  paintStepLabels();
})();
