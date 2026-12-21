// Drives the FAB license-selection modal: picks the preferred free tier
// (personal vs professional) and confirms the add-to-library/cart action.
(function () {
  'use strict';

  const ns = (window.__euGrabber ??= {});
  if (!ns.utils) return;

  const { utils, config } = ns;

  const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]';
  const PRIMARY_BUTTON_SELECTOR =
    'button.fabkit-Button--primary, button[class*="primary"]';
  const ACTION_TEXT_RE = /add to (my )?library|add to cart|claim|get|download/i;

  const DIALOG_CONTENT_TIMEOUT_MS = 5000;
  const PRIMARY_BUTTON_TIMEOUT_MS = 5000;
  const RADIO_CHECK_TIMEOUT_MS = 2000;
  const CLOSE_AFTER_CLICK_MS = 1500;
  const CLOSE_REQUEST_TIMEOUT_MS = 1000;
  const POLL_STEP_MS = 50;

  // Set when selectLicenseAndAdd already pressed the dialog's primary button,
  // so a follow-up clickAddToCartButton() does not double-submit.
  let primaryActionConsumed = false;

  function findModal() {
    return document.querySelector(MODAL_SELECTOR);
  }

  function findRadioGroup(dialog) {
    return dialog.querySelector('[role="radiogroup"]')
      || dialog.querySelector('.fabkit-RadioGroup-root');
  }

  // The modal mounts its body asynchronously; treat any of radiogroup,
  // form fields, or an enabled primary button as "ready".
  async function waitForModalBody(dialog) {
    const started = Date.now();
    while (Date.now() - started < DIALOG_CONTENT_TIMEOUT_MS) {
      if (findRadioGroup(dialog) || dialog.querySelectorAll('.fabkit-FormField-root').length > 0) {
        utils.log(`[License] Dialog content loaded at ${Date.now() - started}ms`);
        return true;
      }
      const btn = dialog.querySelector('button.fabkit-Button--primary');
      if (btn && !btn.disabled) {
        utils.log(`[License] Dialog content loaded (button) at ${Date.now() - started}ms`);
        return true;
      }
      await utils.wait(POLL_STEP_MS);
    }
    utils.log(
      `[License] Dialog content did not load within ${DIALOG_CONTENT_TIMEOUT_MS}ms`,
      'warn'
    );
    return false;
  }

  function readPriceHint(field) {
    const hint = field.querySelector('.fabkit-FormField-hint');
    if (!hint) return '';
    const priceEl =
      hint.querySelector('.fabkit-Typography--intent-primary.fabkit-Text--bold')
      || hint.querySelector('.fabkit-Text--bold')
      || hint.querySelector('.fabkit-Typography--intent-primary');
    return priceEl ? priceEl.textContent.trim() : '';
  }

  function describeParsedTiers(options) {
    const fmt = (opt) => (!opt ? 'N/A' : (opt.isFree ? 'Free' : opt.priceText));
    utils.log(`[License] Fields parsed: personal=${fmt(options.personal)} pro=${fmt(options.professional)}`);
  }

  // Parses the radiogroup into { personal, professional } tier descriptors.
  function findLicenseOptions(dialog) {
    utils.debug(
      `[License:Debug] Dialog HTML length: ${dialog.outerHTML.length}; ` +
      `radiogroups: ${dialog.querySelectorAll('[role="radiogroup"]').length}; ` +
      `form fields: ${dialog.querySelectorAll('.fabkit-FormField-root').length}; ` +
      `radio inputs: ${dialog.querySelectorAll('input[type="radio"]').length}`
    );

    const radioGroup = findRadioGroup(dialog);
    if (!radioGroup) {
      utils.log(`[License] No radiogroup; dialog HTML: ${dialog.outerHTML.substring(0, 800)}`, 'warn');
      return { personal: null, professional: null };
    }

    const fields = radioGroup.querySelectorAll('.fabkit-FormField-root');
    utils.debug(`[License] Found ${fields.length} license fields.`);

    const options = { personal: null, professional: null };
    const unnamed = [];

    for (const field of fields) {
      const label = field.querySelector('label.fabkit-FormField-label');
      const input = field.querySelector('input[type="radio"]');
      if (!label || !input) continue;

      const priceText = readPriceHint(field);
      const tierName = label.textContent.trim().toLowerCase();

      const descriptor = {
        label,
        input,
        isFree: utils.isFreeLabel(priceText),
        priceText
      };

      if (tierName.includes('personal')) options.personal = descriptor;
      else if (tierName.includes('professional')) options.professional = descriptor;
      else unnamed.push(descriptor);
    }

    // Tier names are translated on a non-English FAB; the dialog always lists
    // Personal first and Professional second.
    if (!options.personal && !options.professional && unnamed.length === 2) {
      [options.personal, options.professional] = unnamed;
    }

    describeParsedTiers(options);
    if (!options.personal && !options.professional) {
      utils.log('[License] No license options found in dialog.', 'warn');
    }
    return options;
  }

  async function findPrimaryActionButton(dialog) {
    utils.debug('[License] Waiting for primary action button...');
    try {
      const btn = await utils.waitForCondition(() => {
        for (const candidate of dialog.querySelectorAll(PRIMARY_BUTTON_SELECTOR)) {
          if (candidate.disabled) continue;
          if (ACTION_TEXT_RE.test(candidate.textContent.trim().toLowerCase())) {
            return candidate;
          }
        }
        return null;
      }, PRIMARY_BUTTON_TIMEOUT_MS, POLL_STEP_MS);
      utils.debug(`[License] Button found: '${btn.textContent.trim()}' (enabled)`);
      return btn;
    } catch (_) {
      utils.log('[License] Primary action button never appeared or never enabled.', 'warn');
      return null;
    }
  }

  // Resolves as soon as the modal disappears instead of sleeping a fixed time.
  async function waitForModalClose(timeoutMs = CLOSE_AFTER_CLICK_MS) {
    try {
      await utils.waitForCondition(() => !findModal(), timeoutMs, POLL_STEP_MS);
      utils.debug('[License] Dialog closed, claim confirmed.');
      return true;
    } catch (_) {
      utils.log('[License] Dialog still present after clicking add.', 'warn');
      return false;
    }
  }

  async function closeDialog() {
    const dialog = findModal();
    if (!dialog) return true;

    const closeBtn = dialog.querySelector(
      'button[aria-label="Close"], button[aria-label*="close" i], button[class*="closeButton"]'
    );
    if (closeBtn) {
      utils.safeClick(closeBtn, 'dialog close button');
    } else {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    return waitForModalClose(CLOSE_REQUEST_TIMEOUT_MS);
  }

  function normalizePreference(preferred) {
    let key = String(preferred || '').toLowerCase();
    if (key.includes('personal')) return 'personal';
    if (key.includes('professional')) return 'professional';
    return 'professional';
  }

  function otherTier(key) {
    return key === 'personal' ? 'professional' : 'personal';
  }

  // Preferred tier -> other tier when free -> any available tier.
  function resolveSelectableTier(options, preferredKey) {
    if (options[preferredKey]) return { selected: options[preferredKey], preferredKey };

    const altKey = otherTier(preferredKey);
    if (options[altKey]?.isFree) {
      utils.log(`[License] Preferred "${preferredKey}" not found, using free ${altKey}.`);
      return { selected: options[altKey], preferredKey: altKey };
    }
    if (options[altKey]) {
      utils.log(`[License] Falling back to ${altKey}.`);
      return { selected: options[altKey], preferredKey: altKey };
    }
    return { selected: null, preferredKey };
  }

  async function ensureRadioChecked(selected, tierKey) {
    if (selected.input.checked) {
      utils.debug('[License] Radio pre-checked: true');
      return;
    }

    utils.debug('[License] Clicking label...');
    utils.safeClick(selected.label, `${tierKey} license label`);

    try {
      await utils.waitForCondition(() => selected.input.checked === true, RADIO_CHECK_TIMEOUT_MS, POLL_STEP_MS);
      utils.debug('[License] Radio checked successfully.');
    } catch (_) {
      utils.log('[License] Label click did not check radio, fallback to input.click().', 'warn');
      selected.input.click();
      selected.input.dispatchEvent(new Event('change', { bubbles: true }));
      await utils.wait(300);
      if (!selected.input.checked) {
        utils.log('[License] Radio still not checked after fallback click.', 'warn');
      }
    }
  }

  /**
   * @param {Element|string|null} dialogOrPreferred modal element, preferred
   *        tier name, or nothing (current modal + config default tier).
   */
  async function selectLicenseAndAdd(dialogOrPreferred) {
    let dialog;
    let preferred;

    if (typeof dialogOrPreferred === 'string' || !dialogOrPreferred) {
      preferred = dialogOrPreferred || config.preferredLicense || 'professional';
      dialog = findModal();
    } else {
      dialog = dialogOrPreferred;
      preferred = config.preferredLicense || 'professional';
    }

    primaryActionConsumed = false;

    if (!dialog) {
      utils.log('[License] No dialog found.', 'warn');
      return { success: false, error: 'No dialog found' };
    }

    utils.debug('[License] Dialog detected, polling for content...');
    await waitForModalBody(dialog);
    await utils.wait(POLL_STEP_MS);

    const options = findLicenseOptions(dialog);

    if (!options.personal && !options.professional) {
      utils.log('[License] No license options found, attempting direct primary button click.');
      const directBtn = await findPrimaryActionButton(dialog);
      if (directBtn) {
        utils.log('[License] Free asset, clicking primary button directly.');
        utils.safeClick(directBtn, 'direct primary action button');
        primaryActionConsumed = true;
        await waitForModalClose();
        return { success: true, method: 'direct-add' };
      }
      return { success: false, error: 'No license options and no primary button' };
    }

    const requestedKey = normalizePreference(preferred);
    const resolution = resolveSelectableTier(options, requestedKey);
    let selected = resolution.selected;
    let preferredKey = resolution.preferredKey;

    if (!selected) {
      utils.log('[License] Could not find any selectable license option.', 'warn');
      return { success: false, error: 'No selectable license option' };
    }

    if (!selected.isFree && !options.personal?.isFree && !options.professional?.isFree) {
      utils.log('[License] No free license available. Skipping asset.');
      return { success: false, error: 'No free license available', skip: true };
    }

    if (!selected.isFree) {
      const altKey = otherTier(preferredKey);
      if (options[altKey]?.isFree) {
        utils.log(`[License] Preferred "${preferredKey}" is not free, switching to free ${altKey}.`);
        selected = options[altKey];
        preferredKey = altKey;
      }
    }

    utils.log(`[License] Selected tier: ${preferredKey} (${selected.isFree ? 'Free' : selected.priceText})`);

    await ensureRadioChecked(selected, preferredKey);

    const bothFree = options.personal?.isFree && options.professional?.isFree;
    const chosenOnlyFreeTier = selected.isFree && options[otherTier(preferredKey)]?.isFree !== true;
    if (bothFree || chosenOnlyFreeTier) {
      utils.debug('[License] Free asset — button may already be enabled, checking...');
    }

    const addBtn = await findPrimaryActionButton(dialog);
    if (!addBtn) {
      utils.log('[License] Primary action button never found.', 'warn');
      return { success: false, error: 'Primary action button never found' };
    }

    utils.log('[License] Clicking button...');
    utils.safeClick(addBtn, 'primary action button');
    primaryActionConsumed = true;

    await waitForModalClose();
    return { success: true, method: 'license-select' };
  }

  async function clickPrimaryAction() {
    if (primaryActionConsumed) {
      utils.debug('[License] Primary action already handled by selectLicenseAndAdd, skipping.');
      primaryActionConsumed = false;
      return true;
    }

    const dialog = findModal();
    if (!dialog) {
      utils.log('[License] No dialog for clickPrimaryAction.', 'warn');
      return false;
    }

    const btn = await findPrimaryActionButton(dialog);
    if (!btn) {
      utils.log('[License] Could not find enabled primary action button.', 'warn');
      return false;
    }

    utils.log('[License] Clicking primary action button (standalone).');
    utils.safeClick(btn, 'primary action button standalone');
    await waitForModalClose();
    return true;
  }

  ns.licenseProcessor = {
    findLicenseOptions,
    selectLicenseAndAdd,
    clickAddToCartButton: clickPrimaryAction,
    clickPrimaryAction,
    findPrimaryActionButton,
    closeDialog
  };
})();
