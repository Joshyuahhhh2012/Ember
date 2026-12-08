import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { mkdirSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket, WebSocketServer } from "ws";
import { fileURLToPath } from "node:url";
import express from "express";

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const sessionCookie = "ember_chat_session";
const sessionLifetimeMs = 365 * 24 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const messageLimit = 2000;
const profilePictureLimit = 256 * 1024;
const historyLimit = 100;
const retainedMessageLimit = 20_000;
const usernamePattern = /^[A-Za-z0-9_]{3,24}$/;
const passwordMinimumLength = 10;
const passwordMaximumLength = 128;
const passwordHashBytes = 64;
const passwordHashOptions = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scryptAsync = promisify(scrypt);

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function derivePassword(password, salt) {
  return scryptAsync(password, Buffer.from(salt, "hex"), passwordHashBytes, passwordHashOptions)
    .then((hash) => hash.toString("hex"));
}

function derivePasswordSync(password, salt) {
  return scryptSync(password, Buffer.from(salt, "hex"), passwordHashBytes, passwordHashOptions)
    .toString("hex");
}

function isValidPassword(password) {
  const length = typeof password === "string" ? password.length : 0;
  return length >= passwordMinimumLength && length <= passwordMaximumLength;
}

function getHeader(request, name) {
  if (typeof request.get === "function") return request.get(name);
  return request.headers[name.toLowerCase()];
}

function getCookie(request, name) {
  const cookies = request.headers.cookie?.split(";") ?? [];
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(cookie.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
}

function isSecureRequest(request, trustProxy) {
  if (request.secure || request.socket.encrypted) return true;
  return trustProxy && getHeader(request, "x-forwarded-proto")?.split(",")[0].trim() === "https";
}

function requestProtocol(request, trustProxy) {
  if (isSecureRequest(request, trustProxy)) return "https:";
  return "http:";
}

function hasSameOrigin(request, trustProxy) {
  const origin = getHeader(request, "origin");
  const host = getHeader(request, "host");
  if (!origin || !host) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === host.toLowerCase()
      && parsedOrigin.protocol === requestProtocol(request, trustProxy);
  } catch {
    return false;
  }
}

function getClientAddress(request, trustProxy) {
  if (trustProxy) {
    const forwardedFor = getHeader(request, "x-forwarded-for");
    if (forwardedFor) return forwardedFor.split(",")[0].trim();
  }
  return request.socket.remoteAddress ?? "unknown";
}

function isLoopbackAddress(address) {
  const normalized = address?.replace(/^::ffff:/i, "");
  if (normalized === "::1") return true;
  return isIP(normalized) === 4 && normalized.startsWith("127.");
}

function createDatabase(dataDirectory) {
  const directory = dataDirectory || process.env.EMBER_DATA_DIR || join(moduleDirectory, "data");
  mkdirSync(directory, { recursive: true });

  const database = new DatabaseSync(join(directory, "chat.sqlite"));
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS chat_users (
      id TEXT PRIMARY KEY,
      nickname TEXT NOT NULL COLLATE NOCASE UNIQUE,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      username TEXT,
      profile_picture TEXT,
      password_salt TEXT,
      password_hash TEXT,
      is_owner INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room TEXT NOT NULL CHECK (room IN ('general', 'dm')),
      sender_id TEXT NOT NULL REFERENCES chat_users(id),
      recipient_id TEXT REFERENCES chat_users(id),
      body TEXT NOT NULL CHECK (length(body) <= ${messageLimit}),
      created_at INTEGER NOT NULL,
      CHECK ((room = 'general' AND recipient_id IS NULL) OR (room = 'dm' AND recipient_id IS NOT NULL))
    );
  `);

  const columns = new Set(database.prepare("PRAGMA table_info(chat_users)").all().map((column) => column.name));
  const migrations = [
    ["username", "TEXT"],
    ["profile_picture", "TEXT"],
    ["password_salt", "TEXT"],
    ["password_hash", "TEXT"],
    ["is_owner", "INTEGER NOT NULL DEFAULT 0"],
  ];
  for (const [name, definition] of migrations) {
    if (!columns.has(name)) database.exec(`ALTER TABLE chat_users ADD COLUMN ${name} ${definition}`);
  }

  const legacyShopColumns = ["coins", "last_daily_reward", "equipped_decoration"]
    .filter((name) => columns.has(name));
  const hasLegacyDecorations = database.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_user_decorations'
  `).get();
  if (legacyShopColumns.length || hasLegacyDecorations) {
    database.exec("BEGIN IMMEDIATE");
    try {
      database.exec("DROP TABLE IF EXISTS chat_user_decorations");
      for (const name of legacyShopColumns) database.exec(`ALTER TABLE chat_users DROP COLUMN ${name}`);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS chat_users_username
      ON chat_users(username COLLATE NOCASE) WHERE username IS NOT NULL;
    CREATE INDEX IF NOT EXISTS chat_messages_general ON chat_messages(room, id);
    CREATE INDEX IF NOT EXISTS chat_messages_dm ON chat_messages(sender_id, recipient_id, id);
    CREATE TABLE IF NOT EXISTS chat_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES chat_users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_sessions_user ON chat_sessions(user_id, created_at DESC);
    INSERT OR IGNORE INTO chat_sessions (token_hash, user_id, created_at, expires_at)
      SELECT token_hash, id, created_at, created_at + ${sessionLifetimeMs}
      FROM chat_users
      WHERE username IS NULL AND password_hash IS NULL;
  `);
  return database;
}

function createMessageSelect(whereClause, limitResults = true) {
  return `
    SELECT
      message.id AS id,
      message.room AS room,
      message.sender_id AS senderId,
      COALESCE(sender.username, sender.nickname) AS senderNickname,
      sender.profile_picture AS senderAvatar,
      sender.created_at AS senderCreatedAt,
      sender.is_owner AS senderIsOwner,
      message.recipient_id AS recipientId,
      COALESCE(recipient.username, recipient.nickname) AS recipientNickname,
      message.body AS body,
      message.created_at AS timestamp
    FROM chat_messages AS message
    JOIN chat_users AS sender ON sender.id = message.sender_id
    LEFT JOIN chat_users AS recipient ON recipient.id = message.recipient_id
    WHERE ${whereClause}
    ORDER BY message.id DESC
    ${limitResults ? "LIMIT ?" : ""}
  `;
}

export function createChatService({ dataDirectory } = {}) {
  const trustProxy = process.env.TRUST_PROXY === "1";
  const devLoginEnabled = process.env.NODE_ENV !== "production";
  const database = createDatabase(dataDirectory);
  const getUserById = database.prepare("SELECT * FROM chat_users WHERE id = ?");
  const getUserByUsername = database.prepare("SELECT * FROM chat_users WHERE username = ? COLLATE NOCASE");
  const getLegacyUserByNickname = database.prepare("SELECT * FROM chat_users WHERE nickname = ? COLLATE NOCASE");
  const getUserByToken = database.prepare(`
    SELECT user.*
    FROM chat_sessions AS session
    JOIN chat_users AS user ON user.id = session.user_id
    WHERE session.token_hash = ? AND session.expires_at > ?
  `);
  const insertUser = database.prepare(`
    INSERT INTO chat_users (
      id, nickname, token_hash, created_at, username, password_salt, password_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const claimLegacyUser = database.prepare(`
    UPDATE chat_users
    SET username = ?, password_salt = ?, password_hash = ?
    WHERE id = ? AND username IS NULL AND password_hash IS NULL
  `);
  const setOwnerOnLegacyUser = database.prepare(`
    UPDATE chat_users
    SET username = ?, password_salt = ?, password_hash = ?, is_owner = 1
    WHERE id = ? AND username IS NULL AND password_hash IS NULL
  `);
  const updateChatProfile = database.prepare(`
    UPDATE chat_users
    SET username = ?, nickname = ?, profile_picture = ?
    WHERE id = ?
  `);
  const insertMessage = database.prepare(`
    INSERT INTO chat_messages (room, sender_id, recipient_id, body, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const getMessageById = database.prepare(createMessageSelect("message.id = ?", false));
  const getGeneralHistory = database.prepare(createMessageSelect("message.room = 'general'"));
  const getDmHistory = database.prepare(createMessageSelect(`
    message.room = 'dm'
    AND (
      (message.sender_id = ? AND message.recipient_id = ?)
      OR (message.sender_id = ? AND message.recipient_id = ?)
    )
  `));
  const getContactRecords = database.prepare(`
    SELECT
      user.id AS id,
      MAX(message.created_at) AS lastMessageAt
    FROM chat_messages AS message
    JOIN chat_users AS user
      ON user.id = CASE
        WHEN message.sender_id = ? THEN message.recipient_id
        ELSE message.sender_id
      END
    WHERE message.room = 'dm'
      AND (message.sender_id = ? OR message.recipient_id = ?)
    GROUP BY user.id
    ORDER BY lastMessageAt DESC
    LIMIT 100
  `);
  const insertSession = database.prepare(`
    INSERT INTO chat_sessions (token_hash, user_id, created_at, expires_at)
    VALUES (?, ?, ?, ?)
  `);
  const deleteSession = database.prepare("DELETE FROM chat_sessions WHERE token_hash = ?");
  const deleteUserSessions = database.prepare("DELETE FROM chat_sessions WHERE user_id = ?");
  const onlineUsers = new Map();
  const authAttempts = new Map();
  const messageTimes = new Map();
  const dummySalt = randomBytes(16).toString("hex");
  const dummyPasswordHash = derivePasswordSync("ember-invalid-login", dummySalt);
  let closed = false;
  const websocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    perMessageDeflate: false,
  });

  function getBadge(user) {
    if (user.is_owner) return "Owner";
    return Date.now() - user.created_at < dayMs ? "NEW" : "MEMBER";
  }

  function toChatPerson(user) {
    return {
      id: user.id,
      nickname: user.username ?? user.nickname,
      avatarUrl: user.profile_picture ? `/api/chat/users/${encodeURIComponent(user.id)}/avatar` : null,
      badge: getBadge(user),
      isOwner: Boolean(user.is_owner),
    };
  }

  function toProfile(user) {
    return {
      ...toChatPerson(user),
      username: user.username ?? user.nickname,
      createdAt: user.created_at,
      badge: getBadge(user),
    };
  }

  function toMessage(message) {
    return {
      id: message.id,
      room: message.room,
      senderId: message.senderId,
      senderNickname: message.senderNickname,
      senderAvatar: message.senderAvatar
        ? `/api/chat/users/${encodeURIComponent(message.senderId)}/avatar`
        : null,
      senderBadge: getBadge({
        is_owner: message.senderIsOwner,
        created_at: message.senderCreatedAt,
      }),
      recipientId: message.recipientId,
      recipientNickname: message.recipientNickname,
      body: message.body,
      timestamp: message.timestamp,
    };
  }

  function userFromRequest(request) {
    const token = getCookie(request, sessionCookie);
    if (!token || token.length > 128) return null;
    return getUserByToken.get(hashToken(token), Date.now()) ?? null;
  }

  function isPublicRequestSecure(request) {
    if (isSecureRequest(request, trustProxy)) return true;
    return isLoopbackAddress(request.socket.remoteAddress);
  }

  function setSessionCookie(response, request, token) {
    const secure = isSecureRequest(request, trustProxy);
    response.append(
      "Set-Cookie",
      `${sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionLifetimeMs / 1000}${secure ? "; Secure" : ""}`,
    );
  }

  function expireSessionCookie(response, request) {
    const secure = isSecureRequest(request, trustProxy);
    response.append(
      "Set-Cookie",
      `${sessionCookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`,
    );
  }

  function consumeAuthAttempt(address) {
    const now = Date.now();
    const recent = (authAttempts.get(address) ?? []).filter((time) => now - time < 10 * 60 * 1000);
    if (recent.length >= 10) {
      authAttempts.set(address, recent);
      return false;
    }
    recent.push(now);
    if (!authAttempts.has(address) && authAttempts.size >= 10_000) {
      authAttempts.delete(authAttempts.keys().next().value);
    }
    authAttempts.set(address, recent);
    return true;
  }

  function createSession(userId) {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    insertSession.run(hashToken(token), userId, now, now + sessionLifetimeMs);
    database.prepare(`
      DELETE FROM chat_sessions
      WHERE user_id = ?
        AND token_hash NOT IN (
          SELECT token_hash FROM chat_sessions
          WHERE user_id = ?
          ORDER BY created_at DESC LIMIT 10
        )
    `).run(userId, userId);
    return token;
  }

  function getOnlineUsers() {
    return [...onlineUsers.keys()]
      .map((id) => getUserById.get(id))
      .filter((user) => user && user.password_hash)
      .map(toChatPerson)
      .sort((left, right) => left.nickname.localeCompare(right.nickname));
  }

  function getContacts(userId) {
    return getContactRecords.all(userId, userId, userId)
      .map((record) => {
        const user = getUserById.get(record.id);
        return user?.password_hash ? { ...toChatPerson(user), lastMessageAt: record.lastMessageAt } : null;
      })
      .filter(Boolean);
  }

  function getHistory(userId, room, peerId) {
    if (room === "general") {
      return getGeneralHistory.all(historyLimit).reverse().map(toMessage);
    }
    if (room !== "dm" || typeof peerId !== "string" || peerId === userId || !getUserById.get(peerId)) {
      return null;
    }
    return getDmHistory.all(userId, peerId, peerId, userId, historyLimit).reverse().map(toMessage);
  }

  function sendJson(socket, payload) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1_000_000) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(payload));
  }

  function sendToUser(userId, payload) {
    for (const socket of onlineUsers.get(userId) ?? []) sendJson(socket, payload);
  }

  function broadcastPresence() {
    const payload = { type: "presence", users: getOnlineUsers() };
    for (const sockets of onlineUsers.values()) {
      for (const socket of sockets) sendJson(socket, payload);
    }
  }

  function sendContacts(userId) {
    sendToUser(userId, { type: "contacts", contacts: getContacts(userId) });
  }

  function sendError(socket, message) {
    sendJson(socket, { type: "error", message });
  }

  function acceptsMessage(userId) {
    const now = Date.now();
    const recent = (messageTimes.get(userId) ?? []).filter((time) => now - time < 10_000);
    if (recent.length >= 10) {
      messageTimes.set(userId, recent);
      return false;
    }
    recent.push(now);
    messageTimes.set(userId, recent);
    return true;
  }

  function saveMessage(room, senderId, recipientId, body) {
    const result = insertMessage.run(room, senderId, recipientId, body, Date.now());
    const message = toMessage(getMessageById.get(Number(result.lastInsertRowid)));
    database.exec(`
      DELETE FROM chat_messages
      WHERE id < (
        SELECT id FROM chat_messages
        ORDER BY id DESC
        LIMIT 1 OFFSET ${retainedMessageLimit - 1}
      )
    `);
    return message;
  }

  function handleSocketMessage(socket, rawData, isBinary) {
    if (isBinary) {
      socket.close(1003, "Only text chat messages are supported.");
      return;
    }

    let payload;
    try {
      payload = JSON.parse(rawData.toString());
    } catch {
      sendError(socket, "Message must be valid JSON.");
      return;
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      sendError(socket, "Invalid chat message.");
      return;
    }

    if (payload.type === "subscribe") {
      const history = getHistory(socket.chatUser.id, payload.room, payload.peerId);
      if (!history) {
        sendError(socket, "That conversation is unavailable.");
        return;
      }
      sendJson(socket, {
        type: "history",
        room: payload.room,
        peerId: payload.room === "dm" ? payload.peerId : null,
        messages: history,
      });
      return;
    }

    if (payload.type !== "send") {
      sendError(socket, "Unknown chat action.");
      return;
    }
    if (typeof payload.body !== "string") {
      sendError(socket, "Enter a text message.");
      return;
    }
    const body = payload.body.trim();
    if (!body || [...body].length > messageLimit) {
      sendError(socket, `Messages must be between 1 and ${messageLimit} characters.`);
      return;
    }
    if (!acceptsMessage(socket.chatUser.id)) {
      sendError(socket, "You're sending messages too quickly. Try again shortly.");
      return;
    }

    if (payload.room === "general") {
      const message = saveMessage("general", socket.chatUser.id, null, body);
      for (const sockets of onlineUsers.values()) {
        for (const recipient of sockets) sendJson(recipient, { type: "message", message });
      }
      return;
    }

    if (payload.room !== "dm" || typeof payload.peerId !== "string" || payload.peerId === socket.chatUser.id) {
      sendError(socket, "Choose someone else to message.");
      return;
    }
    const recipient = getUserById.get(payload.peerId);
    if (!recipient || !recipient.password_hash) {
      sendError(socket, "That user is unavailable.");
      return;
    }

    const message = saveMessage("dm", socket.chatUser.id, recipient.id, body);
    sendToUser(socket.chatUser.id, { type: "message", message });
    sendToUser(recipient.id, { type: "message", message });
    sendContacts(socket.chatUser.id);
    sendContacts(recipient.id);
  }

  function createOwnerAccount(password) {
    if (!isValidPassword(password)) {
      throw new Error(`EMBER_OWNER_PASSWORD must be between ${passwordMinimumLength} and ${passwordMaximumLength} characters.`);
    }
    const existing = getUserByUsername.get("Joshyuah");
    if (existing) {
      if (!existing.is_owner) {
        throw new Error("Cannot initialize the Owner account: the reserved username already belongs to a non-owner account.");
      }
      return;
    }

    const legacyUser = getLegacyUserByNickname.get("Joshyuah");
    const salt = randomBytes(16).toString("hex");
    const passwordHash = derivePasswordSync(password, salt);
    if (legacyUser && !legacyUser.username && !legacyUser.password_hash) {
      const result = setOwnerOnLegacyUser.run("Joshyuah", salt, passwordHash, legacyUser.id);
      if (Number(result.changes) !== 1) {
        throw new Error("Cannot initialize the Owner account from the existing chat identity.");
      }
      deleteUserSessions.run(legacyUser.id);
      return;
    }
    if (legacyUser) {
      throw new Error("Cannot initialize the Owner account because the reserved username is already in use.");
    }
    insertUser.run(
      randomUUID(),
      "Joshyuah",
      hashToken(randomBytes(32).toString("base64url")),
      Date.now(),
      "Joshyuah",
      salt,
      passwordHash,
    );
    database.prepare("UPDATE chat_users SET is_owner = 1 WHERE username = ? COLLATE NOCASE").run("Joshyuah");
  }

  const configuredOwnerPassword = process.env.EMBER_OWNER_PASSWORD;
  if (configuredOwnerPassword !== undefined) {
    createOwnerAccount(configuredOwnerPassword);
  } else if (!getUserByUsername.get("Joshyuah")?.is_owner) {
    console.warn("Owner account is not initialized. Set EMBER_OWNER_PASSWORD before restarting Ember.");
  }

  function requirePostOrigin(request, response) {
    if (!hasSameOrigin(request, trustProxy)) {
      response.status(403).json({ error: "This action must be submitted from Ember." });
      return false;
    }
    if (!isPublicRequestSecure(request)) {
      response.status(426).json({ error: "Accounts and chat require HTTPS when accessed remotely." });
      return false;
    }
    return true;
  }

  function requireAccount(request, response) {
    const user = userFromRequest(request);
    if (!user || !user.password_hash) {
      response.status(401).json({ error: "Sign in to continue." });
      return null;
    }
    return user;
  }

  function isLocalDevLoginRequest(request) {
    return devLoginEnabled
      && (!trustProxy || Boolean(request.headers["x-forwarded-for"]))
      && isLoopbackRequest(request);
  }

  function installRoutes(app) {
    app.set("trust proxy", trustProxy);
    app.use(express.json({ limit: "400kb", strict: true }));

    app.get("/api/chat/dev-login", (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!isLocalDevLoginRequest(request)) return response.sendStatus(404);
      return response.json({ enabled: true });
    });

    app.post("/api/chat/dev-login", async (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!isLocalDevLoginRequest(request)) return response.sendStatus(404);
      if (!requirePostOrigin(request, response)) return;
      if (!consumeAuthAttempt(getClientAddress(request, trustProxy))) {
        return response.status(429).json({ error: "Too many account attempts from this address. Try again later." });
      }

      const currentUser = userFromRequest(request);
      if (currentUser?.password_hash) {
        return response.status(409).json({ error: "This browser is already signed in." });
      }

      const username = `Dev_${randomBytes(6).toString("hex")}`;
      const password = randomBytes(32).toString("base64url");
      const salt = randomBytes(16).toString("hex");
      const passwordHash = await derivePassword(password, salt);
      let userId = currentUser?.id;
      if (currentUser) {
        const claimed = claimLegacyUser.run(username, salt, passwordHash, currentUser.id);
        if (Number(claimed.changes) !== 1) {
          return response.status(409).json({ error: "This saved chat identity can no longer be claimed." });
        }
        deleteUserSessions.run(currentUser.id);
      } else {
        userId = randomUUID();
        insertUser.run(
          userId,
          username,
          hashToken(randomBytes(32).toString("base64url")),
          Date.now(),
          username,
          salt,
          passwordHash,
        );
      }

      const user = getUserById.get(userId);
      const token = createSession(userId);
      setSessionCookie(response, request, token);
      return response.status(201).json({ user: toProfile(user) });
    });

    app.get("/api/chat/session", (request, response) => {
      response.set("Cache-Control", "no-store");
      const user = userFromRequest(request);
      if (!user) {
        expireSessionCookie(response, request);
        return response.status(401).json({ error: "Sign in or create an account to chat." });
      }
      return response.json({
        user: toProfile(user),
        requiresAccount: !user.password_hash,
      });
    });

    app.post("/api/chat/register", async (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!requirePostOrigin(request, response)) return;

      const currentUser = userFromRequest(request);
      if (currentUser?.password_hash) {
        return response.status(409).json({ error: "This browser is already signed in." });
      }
      const username = typeof request.body?.username === "string" ? request.body.username.trim() : "";
      const password = request.body?.password;
      if (!usernamePattern.test(username)) {
        return response.status(400).json({ error: "Usernames must be 3–24 letters, numbers, or underscores." });
      }
      if (!isValidPassword(password)) {
        return response.status(400).json({ error: `Passwords must be ${passwordMinimumLength}–${passwordMaximumLength} characters.` });
      }
      if (username.toLowerCase() === "joshyuah") {
        return response.status(409).json({ error: "That username is reserved for the Owner account." });
      }
      if (!consumeAuthAttempt(getClientAddress(request, trustProxy))) {
        return response.status(429).json({ error: "Too many account attempts from this address. Try again later." });
      }
      if (getUserByUsername.get(username)) {
        return response.status(409).json({ error: "That username is already taken." });
      }

      const salt = randomBytes(16).toString("hex");
      const passwordHash = await derivePassword(password, salt);
      let userId = currentUser?.id;
      try {
        if (currentUser) {
          const result = claimLegacyUser.run(username, salt, passwordHash, currentUser.id);
          if (Number(result.changes) !== 1) {
            return response.status(409).json({ error: "This saved chat identity can no longer be claimed." });
          }
          deleteUserSessions.run(currentUser.id);
        } else {
          userId = randomUUID();
          insertUser.run(
            userId,
            username,
            hashToken(randomBytes(32).toString("base64url")),
            Date.now(),
            username,
            salt,
            passwordHash,
          );
        }
      } catch (reason) {
        if (reason.code === "ERR_SQLITE_ERROR" && /username|nickname/i.test(reason.message)) {
          return response.status(409).json({ error: "That username is already taken." });
        }
        throw reason;
      }

      const user = getUserById.get(userId);
      const token = createSession(userId);
      setSessionCookie(response, request, token);
      return response.status(201).json({ user: toProfile(user) });
    });

    app.post("/api/chat/login", async (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!requirePostOrigin(request, response)) return;
      if (!consumeAuthAttempt(getClientAddress(request, trustProxy))) {
        return response.status(429).json({ error: "Too many account attempts from this address. Try again later." });
      }

      const username = typeof request.body?.username === "string" ? request.body.username.trim() : "";
      const password = typeof request.body?.password === "string" && request.body.password.length <= passwordMaximumLength
        ? request.body.password
        : "";
      const user = getUserByUsername.get(username);
      const salt = user?.password_salt ?? dummySalt;
      const candidate = await derivePassword(password, salt);
      const expected = user?.password_hash ? Buffer.from(user.password_hash, "hex") : Buffer.from(dummyPasswordHash, "hex");
      const matches = expected.length === passwordHashBytes
        && timingSafeEqual(Buffer.from(candidate, "hex"), expected);
      if (!user || !user.password_hash || !matches) {
        return response.status(401).json({ error: "Username or password is incorrect." });
      }

      const token = createSession(user.id);
      setSessionCookie(response, request, token);
      return response.json({ user: toProfile(user) });
    });

    app.post("/api/chat/logout", (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!requirePostOrigin(request, response)) return;
      const token = getCookie(request, sessionCookie);
      if (token && token.length <= 128) {
        const tokenHash = hashToken(token);
        deleteSession.run(tokenHash);
        for (const socket of websocketServer.clients) {
          if (socket.sessionHash === tokenHash) socket.terminate();
        }
      }
      expireSessionCookie(response, request);
      return response.json({ ok: true });
    });

    app.get("/api/chat/users/:id", (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!requireAccount(request, response)) return;
      const profile = getUserById.get(request.params.id);
      if (!profile || !profile.password_hash) return response.sendStatus(404);
      return response.json({ profile: toProfile(profile) });
    });

    app.get("/api/chat/users/:id/avatar", (request, response) => {
      response.set("Cache-Control", "private, no-store");
      if (!requireAccount(request, response)) return;
      const profile = getUserById.get(request.params.id);
      if (!profile?.profile_picture) return response.sendStatus(404);
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(profile.profile_picture);
      if (!match) return response.sendStatus(404);
      const contentType = match[1] === "jpeg" ? "image/jpeg" : `image/${match[1]}`;
      return response.set("Content-Type", contentType).send(Buffer.from(match[2], "base64"));
    });

    app.put("/api/chat/profile", (request, response) => {
      response.set("Cache-Control", "no-store");
      if (!requirePostOrigin(request, response)) return;
      const currentUser = requireAccount(request, response);
      if (!currentUser) return;

      const username = typeof request.body?.username === "string" ? request.body.username.trim() : "";
      if (!usernamePattern.test(username)) {
        return response.status(400).json({ error: "Usernames must be 3–24 letters, numbers, or underscores." });
      }
      if (currentUser.is_owner && username !== currentUser.username) {
        return response.status(403).json({ error: "The Owner username cannot be changed." });
      }
      if (username.toLowerCase() === "joshyuah" && !currentUser.is_owner) {
        return response.status(409).json({ error: "That username is reserved for the Owner account." });
      }

      const avatarUrl = request.body?.avatarUrl;
      let profilePicture = currentUser.profile_picture ?? null;
      if (avatarUrl === null) profilePicture = null;
      if (avatarUrl !== null && avatarUrl !== undefined) {
        if (typeof avatarUrl !== "string") {
          return response.status(400).json({ error: "Choose a PNG, JPEG, or WebP profile picture." });
        }
        const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(avatarUrl);
        if (!match) {
          return response.status(400).json({ error: "Choose a PNG, JPEG, or WebP profile picture." });
        }
        const image = Buffer.from(match[2], "base64");
        const signatureMatches = match[1] === "png"
          ? image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : match[1] === "jpeg"
            ? image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff
            : image.toString("ascii", 0, 4) === "RIFF" && image.toString("ascii", 8, 12) === "WEBP";
        if (image.length > profilePictureLimit || !signatureMatches) {
          return response.status(400).json({ error: "Profile pictures must be valid PNG, JPEG, or WebP images under 256 KB." });
        }
        profilePicture = avatarUrl;
      }

      try {
        updateChatProfile.run(username, username, profilePicture, currentUser.id);
      } catch (reason) {
        if (reason.code === "ERR_SQLITE_ERROR" && /UNIQUE constraint failed/i.test(reason.message)) {
          return response.status(409).json({ error: "That username is already taken." });
        }
        throw reason;
      }

      const updatedUser = getUserById.get(currentUser.id);
      for (const socket of onlineUsers.get(currentUser.id) ?? []) {
        socket.chatUser = updatedUser;
      }
      broadcastPresence();
      for (const userId of onlineUsers.keys()) sendContacts(userId);
      return response.json({ user: toProfile(updatedUser) });
    });

    app.use((error, request, response, next) => {
      if (!request.path.startsWith("/api/chat/")) return next(error);
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
        ? error.status
        : 500;
      if (status >= 500) console.error("Chat API error:", error);
      return response.status(status).json({
        error: status < 500 ? "Invalid chat request." : "Chat service error.",
      });
    });
  }

  function handleUpgrade(request, socket, head) {
    if (request.url !== "/chat/ws") return false;
    if (!hasSameOrigin(request, trustProxy)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return true;
    }
    if (!isPublicRequestSecure(request)) {
      rejectUpgrade(socket, 426, "HTTPS required");
      return true;
    }

    const user = userFromRequest(request);
    if (!user?.password_hash) {
      rejectUpgrade(socket, 401, "Sign in first");
      return true;
    }
    const token = getCookie(request, sessionCookie);
    const sessionHash = hashToken(token);
    if ((onlineUsers.get(user.id)?.size ?? 0) >= 5) {
      rejectUpgrade(socket, 429, "Too many chat connections");
      return true;
    }

    websocketServer.handleUpgrade(request, socket, head, (websocket) => {
      websocketServer.emit("connection", websocket, request, user, sessionHash);
    });
    return true;
  }

  function rejectUpgrade(socket, status, message) {
    if (socket.destroyed) return;
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const socket of websocketServer.clients) socket.terminate();
    websocketServer.close();
    database.close();
  }

  websocketServer.on("connection", (socket, request, user, sessionHash) => {
    socket.chatUser = user;
    socket.sessionHash = sessionHash;
    const sockets = onlineUsers.get(user.id) ?? new Set();
    sockets.add(socket);
    onlineUsers.set(user.id, sockets);

    sendJson(socket, {
      type: "ready",
      user: toChatPerson(user),
      users: getOnlineUsers(),
      contacts: getContacts(user.id),
    });
    broadcastPresence();

    socket.on("message", (data, isBinary) => {
      try {
        handleSocketMessage(socket, data, isBinary);
      } catch (error) {
        console.error("Chat WebSocket request failed:", error);
        sendError(socket, "The chat request could not be completed.");
      }
    });
    socket.on("error", (error) => console.warn("Chat WebSocket error:", error));
    socket.on("close", () => {
      const currentSockets = onlineUsers.get(user.id);
      currentSockets?.delete(socket);
      if (currentSockets?.size === 0) {
        onlineUsers.delete(user.id);
        messageTimes.delete(user.id);
      }
      if (!closed) broadcastPresence();
    });
  });

  function isSignedIn(request) {
    if (!hasSameOrigin(request, trustProxy)) return false;
    return Boolean(userFromRequest(request)?.password_hash);
  }

  return { close, handleUpgrade, installRoutes, isSignedIn };
}

export function isLoopbackRequest(request) {
  const trustProxy = process.env.TRUST_PROXY === "1";
  const forwardedFor = trustProxy ? request.headers["x-forwarded-for"]?.split(",")[0].trim() : null;
  return isLoopbackAddress(forwardedFor || request.socket.remoteAddress);
}
