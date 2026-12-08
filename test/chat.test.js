import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { WebSocket } from "ws";
import { createEmberServer } from "../server.js";

const ownerPassword = "owner-pass1";
const accountPassword = "correct-horse-battery-41";

function listen() {
  return new Promise((resolve, reject) => {
    const server = createEmberServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server);
    });
  });
}

function createWebSocket(cookie, origin) {
  const socket = new WebSocket(`${origin.replace("http:", "ws:")}/chat/ws`, {
    headers: { Cookie: cookie, Origin: origin },
  });
  const queue = [];
  const waiters = [];

  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    const index = waiters.findIndex((waiter) => waiter.predicate(message));
    if (index >= 0) waiters.splice(index, 1)[0].resolve(message);
    else queue.push(message);
  });

  socket.waitFor = (predicate, timeout = 3000) => {
    const index = queue.findIndex(predicate);
    if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for chat message.")), timeout);
      waiters.push({
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  };
  return socket;
}

test("browser settings, VM launcher, game covers, and Epoxy assets are served", async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), "ember-browser-settings-test-"));
  const oldDataDirectory = process.env.EMBER_DATA_DIR;
  process.env.EMBER_DATA_DIR = dataDirectory;
  let server;

  try {
    server = await listen();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.doesNotMatch(html, /id="(?:theme|background)-select"/);
    assert.match(html, /Black background · white text/);
    assert.match(html, /--app-bg:\s*#000/);
    assert.match(html, /--text:\s*#fff/);
    assert.match(html, /id="proxy-source-select"/);
    assert.match(html, /id="proxy-transport-select"/);
    assert.match(html, /id="open-vm"/);
    assert.match(html, /id="vm-dialog"/);
    assert.match(html, /Ember VM/);
    assert.match(html, /id="launch-ember-vm"/);
    const vmDialog = html.match(/<dialog id="vm-dialog"[\s\S]*?<\/dialog>/)?.[0] ?? "";
    assert.match(vmDialog, /Launch Ember VM/);
    assert.doesNotMatch(vmDialog, /<header|<p|provider-links|github\.com/);
    assert.match(html, /id="chat-login-mode"[^>]*>Sign in/);
    assert.doesNotMatch(html, /shop-dialog|chat-shop|Avatar shop|avatar decorations/i);
    assert.match(html, /M259\.1 73\.5/);
    assert.match(html, /animation: ember-fade-in/);
    assert.match(html, /@starting-style/);
    assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(html, /\/firefox-wasm\/wisp\//);
    assert.match(html, /id="browser-home"/);
    assert.match(html, /id="browser-tabs"[^>]*role="tablist"/);
    assert.match(html, /createBrowserTab\(\)/);
    assert.match(html, /page\.animate\(/);
    assert.match(html, /chatMessageInput\.addEventListener\("keydown"/);
    assert.match(html, /chatSendForm\.requestSubmit\(\)/);
    assert.match(html, /\/api\/chat\/profile/);
    assert.match(html, /profile-picture/);
    assert.match(html, /id="home-particles"/);
    assert.match(html, /!activeBrowserTab\.url/);
    assert.match(html, /startParticles\(\)/);
    assert.match(html, /id="home-search-form"/);
    assert.match(html, /id="home-search-input"[^>]*autofocus/);
    assert.match(html, /homeSearchForm\.addEventListener\("submit"/);
    assert.match(html, /browserAddress\.value = homeSearchInput\.value\.trim\(\)/);
    assert.match(html, /browserHome\.hidden = Boolean\(tab\.url\)/);
    assert.match(html, /id="proxy-frame"[^>]*hidden/);
    const homeApps = html.match(/<nav class="browser-feature-actions"[^>]*hidden[\s\S]*?<\/nav>/)?.[0] ?? "";
    assert.match(homeApps, /id="open-games"/);
    assert.match(homeApps, /id="open-cloud"/);
    assert.match(homeApps, /id="open-chat"/);
    assert.match(homeApps, /id="open-vm"/);
    assert.doesNotMatch(html, /class="topbar"/);
    assert.doesNotMatch(html, /:root\[data-theme="aurora"\] body::before/);
    assert.match(html, /github\.com\/Joshyuahhhh2012\/Ember/);

    const logo = await fetch(`${origin}/ember-logo.svg`);
    assert.equal(logo.status, 200);
    assert.match(await logo.text(), /fill="url\(#ember-outer\)"/);

    const firefoxWasm = await fetch(`${origin}/firefox-wasm/`);
    assert.match(firefoxWasm.headers.get("cross-origin-opener-policy"), /same-origin/);
    assert.match(firefoxWasm.headers.get("cross-origin-embedder-policy"), /require-corp/);
    assert.ok([200, 503].includes(firefoxWasm.status));
    if (firefoxWasm.status === 503) {
      assert.match(await firefoxWasm.text(), /npm run setup:vm/);
    } else {
      const vmHtml = await firefoxWasm.text();
      assert.match(vmHtml, /<title>Ember VM<\/title>/);
      assert.match(vmHtml, /href="ember-logo\.svg"/);
      assert.match(vmHtml, /src="ember-logo\.svg" alt="Ember"/);
    }

    const gamesPage = await fetch(`${origin}/games.html`);
    assert.equal(gamesPage.status, 200);
    const gamesHtml = await gamesPage.text();
    assert.match(gamesHtml, /animation: games-fade-in/);
    assert.match(gamesHtml, /prefers-reduced-motion: reduce/);
    assert.match(gamesHtml, /\.game-card\s*\{[^}]*aspect-ratio:\s*1/s);
    assert.match(gamesHtml, /raw\.githubusercontent\.com\/gn-math\/covers/);
    assert.match(gamesHtml, /requestPointerLock/);
    const coverMap = await fetch(`${origin}/gn-math-cover-map.json`);
    assert.equal(coverMap.status, 200);
    const covers = await coverMap.json();
    assert.ok(covers.length > 500);
    assert.ok(covers.some((game) => game.name === "Bowmasters" && game.coverId === 0));

    const backgrounds = await fetch(`${origin}/background-patterns.css`);
    assert.equal(backgrounds.status, 200);
    assert.match(await backgrounds.text(), /data-background="black-hexagons"/);

    const epoxyBundle = await fetch(`${origin}/epoxy/index.mjs`);
    assert.equal(epoxyBundle.status, 200);
    assert.match(epoxyBundle.headers.get("content-type"), /javascript/);
    assert.match(await epoxyBundle.text(), /EpoxyTransport/);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    rmSync(dataDirectory, { recursive: true, force: true });
    if (oldDataDirectory === undefined) delete process.env.EMBER_DATA_DIR;
    else process.env.EMBER_DATA_DIR = oldDataDirectory;
  }
});

async function postJson(origin, path, body, cookie, requestOrigin = origin) {
  const headers = { Origin: requestOrigin, "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const result = response.status === 204 ? {} : await response.json();
  return { response, result, cookie: response.headers.get("set-cookie")?.split(";")[0] };
}

async function createAccount(origin, username) {
  const result = await postJson(origin, "/api/chat/register", {
    username,
    password: accountPassword,
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.result));
  return { user: result.result.user, cookie: result.cookie };
}

test("development login is available only on a local development server", async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), "ember-dev-login-test-"));
  const oldDataDirectory = process.env.EMBER_DATA_DIR;
  const oldNodeEnv = process.env.NODE_ENV;
  process.env.EMBER_DATA_DIR = dataDirectory;
  process.env.NODE_ENV = "development";

  let server;
  async function closeServer() {
    if (!server) return;
    const closingServer = server;
    server = undefined;
    await new Promise((resolve) => closingServer.close(resolve));
  }

  try {
    server = await listen();
    const origin = `http://127.0.0.1:${server.address().port}`;
    const available = await fetch(`${origin}/api/chat/dev-login`);
    assert.equal(available.status, 200);
    assert.deepEqual(await available.json(), { enabled: true });

    const login = await postJson(origin, "/api/chat/dev-login", {});
    assert.equal(login.response.status, 201);
    assert.match(login.result.user.username, /^Dev_[a-f0-9]{12}$/);
    assert.equal("coins" in login.result.user, false);
    const session = await fetch(`${origin}/api/chat/session`, {
      headers: { Cookie: login.cookie },
    });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).user.id, login.result.user.id);

    await closeServer();
    process.env.NODE_ENV = "production";
    server = await listen();
    const unavailable = await fetch(`http://127.0.0.1:${server.address().port}/api/chat/dev-login`);
    assert.equal(unavailable.status, 404);
  } finally {
    await closeServer();
    rmSync(dataDirectory, { recursive: true, force: true });
    if (oldDataDirectory === undefined) delete process.env.EMBER_DATA_DIR;
    else process.env.EMBER_DATA_DIR = oldDataDirectory;
    if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNodeEnv;
  }
});

test("chat accounts, profiles, and messaging", async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), "ember-chat-test-"));
  const oldDataDirectory = process.env.EMBER_DATA_DIR;
  const oldOwnerPassword = process.env.EMBER_OWNER_PASSWORD;
  process.env.EMBER_DATA_DIR = dataDirectory;
  process.env.EMBER_OWNER_PASSWORD = ownerPassword;

  const legacyToken = randomBytes(32).toString("base64url");
  const legacyId = "legacy-user";
  const legacyCreatedAt = Date.now();
  const legacyDatabase = new DatabaseSync(join(dataDirectory, "chat.sqlite"));
  legacyDatabase.exec(`
    CREATE TABLE chat_users (
      id TEXT PRIMARY KEY,
      nickname TEXT NOT NULL COLLATE NOCASE UNIQUE,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      coins INTEGER NOT NULL DEFAULT 500 CHECK (coins >= 0),
      last_daily_reward INTEGER NOT NULL DEFAULT 0,
      equipped_decoration TEXT
    );
    CREATE TABLE chat_user_decorations (
      user_id TEXT NOT NULL REFERENCES chat_users(id),
      decoration_id TEXT NOT NULL,
      purchased_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, decoration_id)
    );
    CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room TEXT NOT NULL CHECK (room IN ('general', 'dm')),
      sender_id TEXT NOT NULL REFERENCES chat_users(id),
      recipient_id TEXT REFERENCES chat_users(id),
      body TEXT NOT NULL CHECK (length(body) <= 2000),
      created_at INTEGER NOT NULL,
      CHECK ((room = 'general' AND recipient_id IS NULL) OR (room = 'dm' AND recipient_id IS NOT NULL))
    );
  `);
  legacyDatabase.prepare(`
    INSERT INTO chat_users (id, nickname, token_hash, created_at)
    VALUES (?, ?, ?, ?)
  `).run(
    legacyId,
    "OldNick",
    createHash("sha256").update(legacyToken).digest("hex"),
    legacyCreatedAt,
  );
  legacyDatabase.prepare(`
    INSERT INTO chat_messages (room, sender_id, body, created_at)
    VALUES ('general', ?, 'history survives account claim', ?)
  `).run(legacyId, legacyCreatedAt);
  legacyDatabase.prepare(`
    INSERT INTO chat_user_decorations (user_id, decoration_id, purchased_at)
    VALUES (?, 'fire-crown', ?)
  `).run(legacyId, legacyCreatedAt);
  legacyDatabase.close();

  let server;
  let sockets = [];
  async function closeServer() {
    for (const socket of sockets) socket.terminate();
    sockets = [];
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = undefined;
    }
  }

  try {
    server = await listen();
    let origin = `http://127.0.0.1:${server.address().port}`;
    let alice;
    let bob;
    let carol;

    await t.test("registers securely, initializes Owner, and preserves a claimable legacy identity", async () => {
      const rejectedOrigin = await postJson(origin, "/api/chat/register", {
        username: "NopeUser",
        password: accountPassword,
      }, undefined, "https://attacker.invalid");
      assert.equal(rejectedOrigin.response.status, 403);

      const reserved = await postJson(origin, "/api/chat/register", {
        username: "Joshyuah",
        password: accountPassword,
      });
      assert.equal(reserved.response.status, 409);

      const weakPassword = await postJson(origin, "/api/chat/register", {
        username: "WeakPass",
        password: "short",
      });
      assert.equal(weakPassword.response.status, 400);

      [alice, bob, carol] = await Promise.all([
        createAccount(origin, "Alice"),
        createAccount(origin, "Bob"),
        createAccount(origin, "Carol"),
      ]);
      assert.equal("coins" in alice.user, false);
      assert.equal(alice.user.badge, "NEW");

      const legacySession = await fetch(`${origin}/api/chat/session`, {
        headers: { Cookie: `ember_chat_session=${legacyToken}` },
      });
      assert.equal((await legacySession.json()).requiresAccount, true);
      const claim = await postJson(origin, "/api/chat/register", {
        username: "LegacyKeeper",
        password: "legacy-account-password-41",
      }, `ember_chat_session=${legacyToken}`);
      assert.equal(claim.response.status, 201, JSON.stringify(claim.result));
      assert.equal(claim.result.user.id, legacyId);

      const migratedDatabase = new DatabaseSync(join(dataDirectory, "chat.sqlite"));
      const migratedColumns = new Set(
        migratedDatabase.prepare("PRAGMA table_info(chat_users)").all().map((column) => column.name),
      );
      assert.equal(["coins", "last_daily_reward", "equipped_decoration"].some((name) => migratedColumns.has(name)), false);
      assert.equal(migratedColumns.has("profile_picture"), true);
      assert.equal(
        migratedDatabase.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_user_decorations'").get(),
        undefined,
      );
      migratedDatabase.close();

      const ownerLogin = await postJson(origin, "/api/chat/login", {
        username: "Joshyuah",
        password: ownerPassword,
      });
      assert.equal(ownerLogin.response.status, 200);
      assert.equal(ownerLogin.result.user.badge, "Owner");
      assert.equal(ownerLogin.result.user.isOwner, true);

      const removedShop = await fetch(`${origin}/api/chat/shop`, {
        headers: { Cookie: alice.cookie },
      });
      assert.equal(removedShop.status, 404);
    });

    await t.test("returns public profiles and updates NEW to MEMBER after 24 hours", async () => {
      const profileResponse = await fetch(`${origin}/api/chat/users/${alice.user.id}`, {
        headers: { Cookie: alice.cookie },
      });
      const profile = (await profileResponse.json()).profile;
      assert.equal(profile.badge, "NEW");
      assert.equal(profile.password_hash, undefined);
      assert.equal(profile.avatarUrl, null);

      const unauthorizedUpdate = await fetch(`${origin}/api/chat/profile`, {
        method: "PUT",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username: "Alice", avatarUrl: null }),
      });
      assert.equal(unauthorizedUpdate.status, 401);

      const duplicateName = await fetch(`${origin}/api/chat/profile`, {
        method: "PUT",
        headers: {
          Origin: origin,
          Cookie: alice.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username: "Bob", avatarUrl: null }),
      });
      assert.equal(duplicateName.status, 409);

      const invalidAvatar = await fetch(`${origin}/api/chat/profile`, {
        method: "PUT",
        headers: {
          Origin: origin,
          Cookie: alice.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username: "Alice", avatarUrl: "data:image/svg+xml;base64,PHN2Zz4=" }),
      });
      assert.equal(invalidAvatar.status, 400);

      const updatedProfile = await fetch(`${origin}/api/chat/profile`, {
        method: "PUT",
        headers: {
          Origin: origin,
          Cookie: alice.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username: "Alice_Renamed",
          avatarUrl: "data:image/png;base64,iVBORw0KGgo=",
        }),
      });
      assert.equal(updatedProfile.status, 200);
      const updatedUser = (await updatedProfile.json()).user;
      assert.equal(updatedUser.username, "Alice_Renamed");
      assert.equal(updatedUser.avatarUrl, `/api/chat/users/${alice.user.id}/avatar`);
      const avatar = await fetch(`${origin}${updatedUser.avatarUrl}`, {
        headers: { Cookie: alice.cookie },
      });
      assert.equal(avatar.status, 200);
      assert.equal(avatar.headers.get("content-type"), "image/png");
      assert.deepEqual(Buffer.from(await avatar.arrayBuffer()), Buffer.from("iVBORw0KGgo=", "base64"));

      const database = new DatabaseSync(join(dataDirectory, "chat.sqlite"));
      database.prepare("UPDATE chat_users SET created_at = ? WHERE id = ?")
        .run(Date.now() - 86_400_001, alice.user.id);
      database.close();
      const memberResponse = await fetch(`${origin}/api/chat/users/${alice.user.id}`, {
        headers: { Cookie: alice.cookie },
      });
      assert.equal((await memberResponse.json()).profile.badge, "MEMBER");
    });

    await t.test("broadcasts general chat and keeps direct messages private", async () => {
      sockets = [alice, bob, carol].map((account) => createWebSocket(account.cookie, origin));
      await Promise.all(sockets.map((socket) => once(socket, "open")));
      const readyMessages = await Promise.all(sockets.map((socket) => socket.waitFor((message) => message.type === "ready")));
      assert.equal(readyMessages[0].user.avatarUrl, `/api/chat/users/${alice.user.id}/avatar`);
      for (const socket of sockets) {
        const history = socket.waitFor((message) => message.type === "history" && message.room === "general");
        socket.send(JSON.stringify({ type: "subscribe", room: "general" }));
        await history;
      }

      const broadcasts = sockets.map((socket) => socket.waitFor(
        (message) => message.type === "message" && message.message.room === "general",
      ));
      sockets[0].send(JSON.stringify({ type: "send", room: "general", body: "hello everyone" }));
      const generalMessages = await Promise.all(broadcasts);
      assert.ok(generalMessages.every((message) => message.message.body === "hello everyone"));
      assert.equal(generalMessages[0].message.senderNickname, "Alice_Renamed");
      assert.equal(generalMessages[0].message.senderAvatar, `/api/chat/users/${alice.user.id}/avatar`);

      const directMessages = sockets.slice(0, 2).map((socket) => socket.waitFor(
        (message) => message.type === "message" && message.message.room === "dm",
      ));
      const isolated = sockets[2].waitFor(
        (message) => message.type === "message" && message.message.room === "dm",
        300,
      ).then(() => false, () => true);
      sockets[0].send(JSON.stringify({
        type: "send",
        room: "dm",
        peerId: bob.user.id,
        body: "private message",
      }));
      assert.ok((await Promise.all(directMessages)).every((message) => message.message.body === "private message"));
      assert.equal(await isolated, true);
    });

    await t.test("keeps account sign-in and chat history across server restart", async () => {
      await closeServer();
      server = await listen();
      origin = `http://127.0.0.1:${server.address().port}`;
      const login = await postJson(origin, "/api/chat/login", {
        username: "Alice_Renamed",
        password: accountPassword,
      });
      assert.equal(login.response.status, 200);
      assert.equal("coins" in login.result.user, false);
      const oldLegacySession = await fetch(`${origin}/api/chat/session`, {
        headers: { Cookie: `ember_chat_session=${legacyToken}` },
      });
      assert.equal(oldLegacySession.status, 401);

      sockets = [createWebSocket(login.cookie, origin)];
      await once(sockets[0], "open");
      await sockets[0].waitFor((message) => message.type === "ready");
      const history = sockets[0].waitFor((message) => message.type === "history" && message.room === "general");
      sockets[0].send(JSON.stringify({ type: "subscribe", room: "general" }));
      const messages = (await history).messages;
      assert.ok(messages.some((message) => message.body === "hello everyone"));
      assert.ok(messages.some((message) => message.body === "history survives account claim"));

      const socketClosed = once(sockets[0], "close");
      const logout = await postJson(origin, "/api/chat/logout", {}, login.cookie);
      assert.equal(logout.response.status, 200);
      await socketClosed;
      const loggedOut = await fetch(`${origin}/api/chat/session`, {
        headers: { Cookie: login.cookie },
      });
      assert.equal(loggedOut.status, 401);
    });
  } finally {
    await closeServer();
    rmSync(dataDirectory, { recursive: true, force: true });
    if (oldDataDirectory === undefined) delete process.env.EMBER_DATA_DIR;
    else process.env.EMBER_DATA_DIR = oldDataDirectory;
    if (oldOwnerPassword === undefined) delete process.env.EMBER_OWNER_PASSWORD;
    else process.env.EMBER_OWNER_PASSWORD = oldOwnerPassword;
  }
});
