# Ember

A full-window web browser built with integrated access to proxy browsing, browser games, cloud gaming, and real-time chat.

## Overview

Ember opens to a streamlined new-tab page featuring search and quick-access shortcuts for **Games**, **Cloud**, **Chat**, and **VM**. 

* **Browser Chrome:** Features a compact, Chrome-style tab strip and navigation toolbar (back, forward, reload, new tab) alongside persistent buttons for GitHub and Settings.
* **Customization & Accessibility:** Offers multiple color themes (Ember, Firefox-inspired, Ocean, Aurora, and Light), independently selectable CSS background patterns, and subtle fade transitions that automatically respect system reduced-motion preferences. Preferences are saved per browser profile.
* **Proxy Architecture:** Powered by [Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 with a local Wisp transport. Users can switch between **Libcurl** (default) and **Epoxy** transports. *(Note: Ultraviolet and BareMux are listed in settings as unavailable due to legacy worker incompatibilities).*

---

## Core Features

### Games & Cloud Gaming
* **Games Library:** Loads the UGS catalog from [Nethywy-ui/ugs-singlefile](https://github.com/Nethywy-ui/ugs-singlefile) using cover artwork mapped from [sealiee11/gnmath](https://github.com/sealiee11/gnmath) and [gn-math/covers](https://github.com/gn-math/covers). Games run inside a sandboxed player with fullscreen support.
* **Cloud Gaming:** Routes supported cloud-gaming destinations (such as Fortnite and Roblox) directly through Ember's local proxy.

### Real-Time Chat
* **Accounts & Security:** Supports account registration, sign-in, public profiles, general chat, and direct messages (DMs). Passwords are stored as salted `scrypt` hashes, and sessions use a one-year HTTP-only cookie. *(Note: Password resets, shops, and avatar decorations are not currently implemented).*
* **User Badges:** New accounts display a `(NEW)` badge for their first 24 hours before transitioning to `(MEMBER)`. The configured server administrator displays an `Owner` badge. Legacy anonymous sessions can claim an account to retain their message history before their session expires.
* **Storage:** Chat history and account data are persisted in SQLite (`data/chat.sqlite` during web development, or the OS user-data directory in the Electron app).

### Ember VM (Experimental)
* **WASM-Powered Browser:** Launches a rebranded build of [HeyPuter Firefox WASM](https://github.com/HeyPuter/firefox-wasm) (Gecko compiled to WebAssembly) in a dedicated top-level window with required cross-origin isolation headers.
* **Local Routing:** Routes all VM Wisp traffic through Ember's local Wisp endpoint rather than external hosted relays. *(Note: This is an experimental WebAssembly environment, not a hardware virtual machine).*

---

## Getting Started

### Desktop App (Electron)

```sh
npm install
npm run setup:vm   # Optional: Downloads & verifies the ~55 MB Ember VM runtime
npm start
```

* `npm start` launches the maximized Electron shell and binds Ember's local server strictly to `127.0.0.1:4173` (or reuses an existing instance on that port). **Do not expose this port directly to the public internet.**
* Run `npm run setup:vm` prior to packaging if you want the Ember VM runtime bundled in the build. The installer automatically verifies the download's SHA-256 digest.

### Web Development

```sh
npm run dev
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173) in your browser. Server files are watched automatically, and the page refreshes when app files change.

* **Dev Login:** In non-production environments (`NODE_ENV !== 'production'`), loopback requests have access to a one-click **Dev Login** button in the Chat dialog to quickly generate a standard test account.
* **Updating Game Covers:** Regenerate the checked-in cover art mapping anytime by running `npm run setup:game-covers`.

### Packaging & Testing

* **Build for Current OS:** `npm run package` (or `npm run package:dir` for an unpacked test build).
* **Platform-Specific Builds:** `npm run package:linux`, `npm run package:win`, or `npm run package:mac` *(native signing tools and platform dependencies may be required)*.
* **Run Tests:** `npm test` executes integration tests for chat accounts and messaging.

---

## Production & Self-Hosting

To host Ember's chat functionality for external users, place the application behind an HTTPS reverse proxy (such as Nginx or Caddy) and run the server in production mode:

```sh
NODE_ENV=production HOST=127.0.0.1 TRUST_PROXY=1 EMBER_OWNER_PASSWORD="your-secure-password" npm run web
```

### Deployment Checklist
1. **Reverse Proxy Routing:** Forward HTTP traffic and WebSocket upgrades for `/chat/ws` to `127.0.0.1:4173`. **Do not expose or forward `/wisp/` to the public internet** unless you explicitly intend to run an open proxy.
2. **Owner Account:** Supply `EMBER_OWNER_PASSWORD` via your environment or secret manager before first startup to generate the reserved `Owner` account. Restarting the server later will not overwrite an existing Owner password.
3. **Data Privacy:** Keep the SQLite data directory private and backed up, as it stores account credentials, public chat logs, and private DMs.
4. **Public Wisp Access (Optional):** By default, Wisp connections are restricted to loopback clients (`127.0.0.1`). Setting `WISP_PUBLIC=1` allows unauthenticated internet clients to use the Wisp proxy while continuing to block private and loopback network destinations.

---

## Licenses & Attributions

* **Scramjet:** Uses [Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 for web proxying.
* **Ember VM:** Bundled build based on [HeyPuter Firefox WASM](https://github.com/HeyPuter/firefox-wasm) (v0.0.1), licensed under **MPL-2.0**. See [public/firefox-wasm.LICENSE](./public/firefox-wasm.LICENSE) and [public/firefox-wasm.NOTICE](./public/firefox-wasm.NOTICE).
* **Epoxy Transport:** Distributed under **AGPL-3.0-only**. Review its licensing terms carefully before redistributing builds containing this package.
* **Background Patterns:** Adapted from [CSS Background Patterns](https://github.com/makeuseofcode/CSS-Background-Patterns) (MIT License). See [public/background-patterns.LICENSE](./public/background-patterns.LICENSE).
* **Icons:** App glyphs provided by Font Awesome Free 7.3.1 ([Free License](https://fontawesome.com/license/free), Copyright 2026 Fonticons, Inc.).
* **Theme Inspiration:** Original color palettes take visual inspiration from [CSS Mesh](https://github.com/stevesouth/css-mesh) and [Gradient Backdrops](https://github.com/nonlineartom/gradient-backdrops) (no upstream theme files are included). No code from [Frontend Craft](https://github.com/Kitolochi/frontend-craft) is used.
