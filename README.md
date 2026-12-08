# Ember

A full-window web browser with persistent controls for games, cloud gaming,
and chat.

Ember opens to a new-tab page with its logo, search, and shortcuts for Games,
Cloud, Chat, and VM. Search and the browser address bar use the same proxy
navigation; shortcuts stay on the new-tab page while browsing. GitHub and
settings remain in the browser chrome.

The browser chrome uses a compact Chrome-style tab strip and navigation
toolbar with back, forward, reload, and new-tab controls.
Settings provide color-only Ember, Firefox-inspired, Ocean, Aurora, and Light
themes, separately selectable CSS background patterns, and Libcurl or Epoxy
transport choices. Preferences are saved in the current browser profile.
Scramjet v2 is the supported proxy source; Ultraviolet and BareMux are shown as
unavailable because their legacy worker/backend setup is not compatible with
this build. Interface controls, panels, and dialogs use subtle fade transitions
that are disabled for users who request reduced motion.

## Desktop app

```sh
npm install
npm run setup:vm
npm start
```

The optional Ember VM runtime is downloaded from a pinned upstream release by
`npm run setup:vm` (about 55 MB); the installer verifies its SHA-256 digest.
Run it before packaging if Ember VM should be included.

`npm start` opens the Electron desktop shell. It starts Ember's local server on
port `4173`, or reuses an Ember server already running there. It never silently
switches ports. The server listens on localhost only; do not expose this port
to the public internet.

To package the current OS, run `npm run package`. Use `npm run package:dir` for
an unpacked test build. The `package:linux`, `package:win`, and `package:mac`
scripts target Linux, Windows, and macOS respectively; native signing and
platform tooling may be required. Run `npm test` for the chat account and
messaging integration tests.

## Web development

Run `npm run dev` and open [http://127.0.0.1:4173](http://127.0.0.1:4173).
Server code is watched, and the page refreshes after app files change.

Web browsing uses
[Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 with the local
Wisp transport. Libcurl is selected by default; Epoxy is available as an
alternative and also connects to Ember's local Wisp endpoint. The server binds
to `127.0.0.1` by default. Wisp connections
are accepted only from loopback clients to avoid exposing an unauthenticated
public proxy.

The original theme palettes take visual inspiration from
[CSS Mesh](https://github.com/stevesouth/css-mesh) and
[Gradient Backdrops](https://github.com/nonlineartom/gradient-backdrops); their
theme files are not copied into Ember. The selectable background patterns are
adapted from the MIT-licensed
[CSS Background Patterns](https://github.com/makeuseofcode/CSS-Background-Patterns)
repository; its notice is included in
[background-patterns.LICENSE](./public/background-patterns.LICENSE). No code from
[Frontend Craft](https://github.com/Kitolochi/frontend-craft) is included.
The supplied app glyphs are from Font Awesome Free 7.3.1
([license](https://fontawesome.com/license/free), Copyright 2026 Fonticons,
Inc.). The Epoxy transport package is distributed under AGPL-3.0-only; review
its terms before redistributing a build that includes it.

The VM shortcut launches Ember VM, a rebranded build based on the
[HeyPuter Firefox WASM](https://github.com/HeyPuter/firefox-wasm) Chrome demo
release 0.0.1. It uses Gecko compiled to WebAssembly; it is not a hardware
virtual machine, and the upstream project is experimental. The browser's
landing page and chrome use Ember branding, and its first-run tab opens
`about:home`. It opens in its own top-level window with the cross-origin
isolation headers needed for WebAssembly threads, and routes WISP traffic
through Ember's local Wisp endpoint rather than the upstream Puter-hosted
endpoint. The bundled build is licensed under MPL-2.0; its license and local
modification notice are included in [public/firefox-wasm.NOTICE](./public/firefox-wasm.NOTICE)
and [public/firefox-wasm.LICENSE](./public/firefox-wasm.LICENSE).

Chat requires a username and password. Passwords are stored as salted scrypt
hashes; the browser uses a one-year HTTP-only session cookie. There is no
password-reset flow yet. Profiles show an account's `(NEW)` badge for 24 hours,
then `(MEMBER)`; the configured owner has an `Owner` badge. Existing anonymous
chat sessions can claim their identity and keep their message history by
creating account credentials before their old session expires.

The Chat dialog lets users sign in to an existing account or create one.
The local development server (`npm run dev`) also offers a one-click Dev login;
it creates a regular development account and is only enabled for loopback
requests outside production. Set `NODE_ENV=production` to disable it. Chat
history, including DMs, is stored in SQLite. In Electron, data is kept in the
app's user-data directory; in web development, it is stored in `data/chat.sqlite`.

The reserved Owner account is created on first startup when
`EMBER_OWNER_PASSWORD` is configured. Set it in the runtime environment or a
secret manager before starting Ember; the password is not embedded in source
code. Stop and restart the server after changing the variable. If an Owner
account already exists, restarting Ember will not reset its password.

To host chat for other people, put Ember behind an HTTPS reverse proxy and
start the server with `NODE_ENV=production HOST=127.0.0.1 TRUST_PROXY=1 npm run web`, with
`EMBER_OWNER_PASSWORD` supplied by the deployment's secret manager. Configure
the reverse proxy to forward WebSocket upgrades for `/chat/ws`; do not forward
`/wisp/` from the public internet. The proxy trusts forwarded headers only
when `TRUST_PROXY=1`. Keep the server data directory private because it
contains public-room messages, account data, and direct-message history.

The Games dialog loads the UGS catalog from
[Nethywy-ui/ugs-singlefile](https://github.com/Nethywy-ui/ugs-singlefile) and
shows games as square cover cards. Cover IDs are matched from GN Math's catalog
([sealiee11/gnmath](https://github.com/sealiee11/gnmath)) and artwork is loaded
from [gn-math/covers](https://github.com/gn-math/covers). Regenerate the
checked-in mapping with `npm run setup:game-covers`. Titles without a matching
cover keep a square fallback tile. Selected games run in a sandboxed player
with a fullscreen control. Chat supports
account sign-in, public profiles, general chat, and direct messages; there is
no shop or avatar-decoration system. The cloud-games dialog routes the
requested Fortnite page and the official Roblox website through Ember's proxy.
Browser, games, chat, profile, and cloud dialogs open full-screen; the VM
dialog contains only its launch button, and the desktop app starts maximized.
Set `WISP_PUBLIC=1` to let any client, signed in or not, use the Wisp proxy.
Private and loopback destinations stay blocked, but the proxy is then open to
the internet.
