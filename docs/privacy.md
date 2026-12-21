---
title: Privacy policy · Fab and Unity Assets
lang: en
---

[Back to the guide](./)

# Privacy policy

Last updated: December 21, 2026

This policy covers the Fab and Unity Assets extension for Chrome, published by TSRMD. The extension has no servers, so the developer never receives your data.

## What the extension reads

The extension works on fab.com and assetstore.unity.com, and on superhivemarket.com only after you grant access to it in the settings.

On these sites it reads the catalog page you have open to find free assets, and it uses the sites' own web endpoints to claim them, check which assets you already own and, if you turn on the library index, list the assets in your library. It uses the session you are already signed in with. It never sees or stores your password and does not read your cookies.

It also reads the name of the account you are signed in with on each site, so the panel on the store page, the popup and the settings page can show which account the claims go to.

In the background, about every six hours, it loads the current FAB limited-time giveaway from fab.com and the Unity weekly free asset from assetstore.unity.com. When you click Claim on a giveaway asset, or turn on Auto-Claim Monthly Free, the claim runs in a fab.com tab: one you already have open, or a background tab the extension opens and closes when it is done.

## What it stores, and where

Everything stays in your browser:

- Claim history: the name, store, link, date, license and original price of each asset the extension claimed, and the account it was claimed on. Up to 500 entries.
- Lifetime counters: how many assets were claimed per store and their total original price.
- The account name detected on each site.
- The latest FAB giveaway and Unity weekly asset, and which of them you have already seen.
- If you turn on the library index: the names, links and thumbnails of the assets in your FAB and Unity libraries.
- Your settings. Chrome syncs these between your own browsers if Chrome sync is on; nothing else is synced.

You can clear the history with the Clear All button in the settings and the library index with its own clear button. Removing the extension deletes all of this data.

## What it sends

The extension sends requests only to fab.com, assetstore.unity.com and, if you allowed it, superhivemarket.com: to read catalog pages and giveaways, to claim free assets, and to add free Superhive products to your cart. It never buys anything. Thumbnails are loaded from the image servers these stores use.

It contains no analytics, advertising or tracking code and loads no code from the internet. The exported history file is saved to your downloads folder and is not uploaded anywhere.

## Permissions

- `storage` and `unlimitedStorage`: keep the settings, the history and the library index in your browser. The library index can hold thousands of entries.
- `alarms`: check the FAB and Unity giveaways every six hours.
- `notifications`: tell you about a new FAB giveaway and when a claiming run finishes.
- `scripting`: turn the Superhive panel on and off when you grant or remove access to superhivemarket.com.
- Host access to fab.com and assetstore.unity.com: show the panel on these sites and claim free assets there. Access to superhivemarket.com is optional and requested only when you enable it.

## Sharing and selling data

The developer does not collect, sell or transfer your data to anyone, and does not use it for anything other than the extension's single purpose of claiming free store assets.

## Changes

If this policy changes, the new version will be published on this page with a new date.

## Contact

Questions about this policy: [open an issue on GitHub](https://github.com/tessermind/Fab-and-Unity-Assets/issues).
