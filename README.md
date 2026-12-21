# Fab and Unity Assets — Free Assets Auto Claim

Chrome extension (Manifest V3) that automatically redeems the weekly free
assets on **FAB / Unreal Engine** (fab.com) and the **Unity Asset Store**
(assetstore.unity.com), plus monthly FAB picks, local library indexes, and
(optionally) free assets from SuperHive. The account used is simply the one
you are signed in to in this Chrome profile. Everything is stored locally
(chrome.storage + IndexedDB); there is no backend and no data ever leaves
the browser.

## Layout
- `extension/` — source, loaded as an unpacked extension.
- `dist/` — store-ready zip (when published).
- `store/` — Chrome Web Store listing text, screenshots, promo tile and `SUBMIT.md` with what to enter in each field.
- `docs/` — GitHub Pages site: guide and privacy policy.

## Install (developer mode)
1. chrome://extensions → enable Developer mode.
2. "Load unpacked" → pick the `extension/` folder.
3. Sign in to fab.com and assetstore.unity.com with the account that
   should receive the assets.
4. A floating control appears on catalog pages; settings live in
   Options (right-click the toolbar icon → Options).

## Privacy
- Permissions: storage, unlimitedStorage, notifications, alarms, scripting.
- Hosts: fab.com and assetstore.unity.com; superhivemarket.com only after
  you explicitly enable it in options (optional permission).
- No remote code, no eval, no analytics.

## How it works
- Content scripts inject a draggable "island" panel on fab.com /
  assetstore.unity.com that scans the current catalog page, detects free
  assets you do not own yet, and claims them one at a time with safe,
  conservative pacing.
- A background scheduler checks for the current weekly FAB and Unity
  freebie, claims it automatically, and surfaces it via badge and popup.
- Claim history and library indexes are kept in IndexedDB.
