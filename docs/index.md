---
title: Fab and Unity Assets
description: A Chrome extension that claims free FAB and Unity Asset Store assets on the account you are signed in to.
lang: en
---

[Privacy policy](privacy.html)

Fab and Unity Assets is a Chrome extension that claims free assets on FAB (fab.com) and the Unity Asset Store for the account you are signed in to, and keeps a history of what it claimed. It can also add free Superhive products to your cart.

The extension is free, unofficial, and not affiliated with Epic Games, Unity Technologies or Superhive.

## Install

**From the Chrome Web Store.** The link will appear here after the store review.

**From the source** (for testing before the store release):

1. Download this repository and unzip it into a folder you won't delete.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** in the top right corner.
4. Click **Load unpacked** and choose the `extension` folder (the one with `manifest.json` inside).

## How to use it

Sign in to fab.com and assetstore.unity.com in the same browser first. Claims go to whichever account is signed in. The panel on the store page, the extension popup and the giveaway list in the settings show that account's name, or say that you are not signed in.

### FAB

1. Open a FAB catalog page, for example [Limited-Time Free](https://www.fab.com/limited-time-free).
2. A small panel appears at the top of the page with the number of free assets you don't own yet. Click it to open the full panel.
3. Press **Start**. The extension claims the assets one at a time. **Stop** ends the run.

In the panel you can choose the license you prefer (Personal or Professional) and hide the assets you already own.

### Unity Asset Store

1. Open the asset list filtered to free assets.
2. Open the panel and press **Start**. With **Auto-Paginate** on, the extension moves to the next page when it finishes one.

### Superhive

Open the extension settings, go to **SuperHive** and click **Grant Access**. Chrome asks for permission to use superhivemarket.com. After that, the panel on Superhive listings can add the free products to your cart. Nothing is bought; you check out yourself.

### Settings page

Right-click the extension icon and choose **Options**. There you can see:

- the current FAB limited-time giveaway with a Claim button on each asset, and the Unity weekly free asset with its coupon code;
- **Auto-Claim Monthly Free** on the Fab tab: the extension claims each new FAB giveaway by itself while you are signed in to fab.com;
- your claim history for each store, with search and JSON export;
- how many assets you have claimed and roughly how much they would have cost;
- an optional index of the assets in your FAB and Unity libraries.

## Privacy

Everything the extension stores stays in your browser, and it talks only to the stores themselves. Details are in the [privacy policy](privacy.html).

Source code: [github.com/tessermind/Fab-and-Unity-Assets](https://github.com/tessermind/Fab-and-Unity-Assets)
