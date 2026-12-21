# Chrome Web Store: what to enter

Dashboard: https://chrome.google.com/webstore/devconsole

## Package

Upload `dist/fab-and-unity-assets-<version>.zip`. Name, short description and the toolbar title come from `extension/_locales/*/messages.json` (English and Russian).

## Store listing tab

- Description: `store/listing/en.txt`.
- Category: Productivity → Tools.
- Language: English.
- Store icon: `extension/icons/icon-128.png` (source: `store/source/icon.svg`).
- Screenshots (1280×800, 24-bit PNG), in this order:
  1. `store/screenshots/1-fab.png`: the panel on FAB's Limited-Time Free page.
  2. `store/screenshots/2-unity.png`: the panel on the Unity Asset Store free list.
  3. `store/screenshots/3-stats.png`: lifetime stats and accounts.
  4. `store/screenshots/4-fab-giveaways.png`: the current FAB giveaway in the settings.
  5. `store/screenshots/5-unity-weekly.png`: the Unity weekly free asset with its coupon code.
  The stats, history and account name `demo_artist` on them are made up; the store pages are public pages opened without signing in.
- Small promo tile (440×280): `store/promo-440x280.png` (source: `store/source/tile.html`).
- Homepage URL: https://tessermind.github.io/Fab-and-Unity-Assets/
- Support URL: https://github.com/tessermind/Fab-and-Unity-Assets/issues
- Mature content: No.

## Privacy practices tab

Single purpose:
> Claim free assets on FAB and the Unity Asset Store (and add free Superhive products to the cart) for the account the user is signed in to, and keep a local history of the claims.

Permission justification:
- `storage`: Keeps the user's settings, claim history and lifetime counters in the browser.
- `unlimitedStorage`: The optional library index stores the user's FAB and Unity library, which can be thousands of entries, in IndexedDB.
- `alarms`: Checks the current FAB limited-time giveaway and the Unity weekly free asset every six hours, and claims the FAB giveaway if the user turned on auto-claim.
- `notifications`: Tells the user about a new FAB giveaway and when a claiming run finishes or fails.
- `scripting`: Registers the Superhive content script only after the user grants the optional superhivemarket.com permission, and removes it when the permission is revoked.
- Host permissions (`https://www.fab.com/*`, `https://assetstore.unity.com/*`): The panel runs on these stores and uses their own web endpoints, with the user's existing session, to find free assets, check which ones the user owns and claim them. The background script reads the current giveaways from the same two sites, and for a giveaway claim it opens a fab.com tab in the background (closed when done) so the claim runs with the user's session.
- Optional host permission (`https://superhivemarket.com/*`, `https://*.superhivemarket.com/*`): Requested only when the user clicks Grant Access; used to add free products to the user's cart. Nothing is bought.

Remote code: **No, I am not using remote code.** All code is in the package; there is no eval and nothing is loaded from the network.

Data usage, check:
- **Personally identifiable information**: the account name shown on each store is read and kept locally so the settings page can show which account the claims go to.
- **Website content**: asset names, links, prices and thumbnails from the stores.

Leave the others unchecked (no health, financial or payment, authentication, personal communications, location, web history, user activity tracking).

Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

Privacy policy URL: https://tessermind.github.io/Fab-and-Unity-Assets/privacy.html

## Distribution tab

- Free.
- Visibility: Public (or Unlisted first, to test the store build yourself).
- Regions: all.

## Notes for the reviewer (optional field)

> The extension needs a signed-in account on fab.com and/or assetstore.unity.com. Open https://www.fab.com/limited-time-free, click the small panel at the top of the page and press Start to claim the free assets shown. On the Unity Asset Store, open the asset list filtered to free assets and do the same. The settings page (right-click the icon, Options) shows the current giveaways and the claim history. Superhive support is optional: it needs the user to click Grant Access in the settings and only adds free products to the cart. No data leaves the browser except requests to these stores.
