# UniLink Chat: Client Contract (REST + Socket.IO)

Scope: one-to-one chat only. This document describes what the backend does today, taken from the code
(branch `feature/chat-backend`). If something here disagrees with the code, the code wins; please tell the
backend owner.

> `docs/chat/CHAT_IMPLEMENTATION_AUDIT.md` is outdated (old event names, snake_case, chat-room broadcast).
> Do not use it. Use this file.

## 1. Quick start

1. Log in (section 8) and keep the **access token** and the **refresh token**.
2. Open the Socket.IO connection with the token in the handshake auth (see section 4).
3. Open or reuse a chat with `POST /api/v1/chat`, load history with `GET /api/v1/chat/:chatId/messages`.
4. Send with the socket event `message:send` (or REST as a fallback). Always send a stable `clientMessageId`.
5. Listen for `message:new`, `message:read`, `presence:update`, `auth:expired`.

Base URL for REST: `/api/v1/chat`. All timestamps are ISO 8601 strings (UTC).

## 2. Rules that apply everywhere

- You can only chat with **accepted connections**. Rules are enforced on the server for REST and sockets alike.
- A chat where the connection was removed, or the other user was deleted, stays **readable** but sending is
  rejected. `canSend` (REST chat details) tells you which case you are in.
- A user who is not a participant of a chat gets the same "not found" answer as for a chat that does not
  exist. Do not rely on distinguishing them.
- The sender is always the authenticated user. Never send a `senderId`; unknown fields are rejected (HTTP 400 /
  socket `VALIDATION_ERROR`).
- `clientMessageId` makes sending **idempotent**: repeating the same `(chat, sender, clientMessageId)` returns
  the original message and creates nothing new.
- The server runs as a single process today (presence and rooms are in memory).

## 3. REST

All routes need `Authorization: Bearer <access-token>`.
Success body: `{ "success": true, "data": ... }`. Error body: `{ "success": false, "message": "..." }`.

| Method and path | Request | Success |
|---|---|---|
| `POST /api/v1/chat` | JSON `{ "userId": "<uuid>" }` (strict) | `200` `data: { chat: ChatDto }` |
| `GET /api/v1/chat` | query `limit?` (integer 1 to 50, default 30) | `200` `data: { chats: ChatDto[] }` |
| `GET /api/v1/chat/:chatId` | `chatId` = 24 hex chars | `200` `data: { chat: ChatDto & { canSend: boolean } }` |
| `GET /api/v1/chat/:chatId/messages` | query `limit?` (1 to 50, default 30), `cursor?` (1 to 200 chars) | `200` `data: { messages: MessageDto[], nextCursor: string \| null }` |
| `POST /api/v1/chat/:chatId/messages` | JSON `{ "content": string, "clientMessageId"?: string }` (strict) | `201` new message, `200` retry of an already saved one; `data: { message: MessageDto }` |
| `PATCH /api/v1/chat/:chatId/read` | no body | `200` `data: { updated: number }` |

Notes:
- `content` is trimmed and must be 1 to 2000 characters. `clientMessageId` is trimmed, 1 to 64 characters
  (optional on REST, **required on the socket**).
- Messages are returned **newest first**. Pass the returned `nextCursor` as `cursor` for the next (older) page;
  `nextCursor` is `null` when there are no more. Treat the cursor as an opaque string.
- `PATCH .../read` marks only the **other** participant's unread messages. REST returns a **number** (how many
  were changed); the socket `message:read` ack returns a **boolean**. Treat `> 0` / `true` as "something changed".

### Shapes

```text
ChatDto {
  id: string
  otherUser: OtherUser
  lastMessage: { content: string, senderId: string, createdAt: string } | null
  lastMessageAt: string | null
  unreadCount: number        // present in GET /chat list entries
  canSend: boolean           // present in GET /chat/:chatId
}

OtherUser (active user) {
  id, fullName, role, photoUrl, companyName, companyLogoUrl   // nullable profile fields stay null
  isOnline?: boolean         // only when the connection is accepted
  lastSeen?: string | null   // only when accepted; null while online
}
OtherUser (deleted user)  { id: string, deleted: true }

MessageDto {
  id: string, chatId: string, senderId: string, content: string,
  clientMessageId: string | null,
  isRead: boolean, readAt: string | null, createdAt: string
}
```

**Presence keys can be absent.** For a pending, rejected, removed or missing connection, `isOnline` and
`lastSeen` are not present at all (not `false`, not `null`). Absent means "hidden", not "offline".

### REST errors

| Status | `message` | When |
|---|---|---|
| 400 | `Validation error` (+ `errors: [...]`) | invalid body, query or path |
| 400 | `Invalid user ID` / `You cannot start a chat with yourself` | `POST /chat` |
| 400 | `Invalid chat ID` | malformed chat id |
| 400 | `Invalid cursor` | bad `cursor` |
| 400 | `Invalid message content` / `Invalid client message ID` | `POST .../messages` |
| 401 | `Unauthorized`, `Invalid token`, `Invalid token payload`, `Token expired` | auth |
| 403 | `You can only chat with your accepted connections` | `POST /chat` |
| 403 | `You can only message your accepted connections` | send (also when the recipient was deleted) |
| 404 | `User not found` | `POST /chat`, target does not exist or was deleted |
| 404 | `Chat not found` | unknown chat, or you are not a participant |
| 413 | `Payload too large` | oversized JSON |
| 500 | `Internal server error` | unexpected failure |

## 4. Socket.IO

### Connecting

The access token goes in the handshake `auth` object (not in the query string, not in a header):

```js
// socket.io client syntax; the Flutter socket_io_client package takes the same auth map
const socket = io(BASE_URL, { auth: { token: accessToken } });
```

- Missing, invalid or expired token, or a deleted account: `connect_error` with message `Unauthorized`.
- Database problem while checking the account: `connect_error` with message `Internal error`. This is **not**
  an authentication failure; retry later, do not log the user out.
- The server puts each socket in the room `user:<userId>` automatically. All events below are delivered through
  that room, so **every device of a user receives them**. You do not need `chat:join` to receive messages.

### Token expiry (important for the app)

The access token has a limited lifetime (the server default is 15 minutes). The server checks sockets every
**60 seconds**: an expired socket receives `auth:expired` (no payload) and is disconnected right after. A deleted
account is disconnected without that event.

On `auth:expired` (or any disconnect with an expired token): get a fresh access token with
`POST /api/v1/auth/refresh` (section 8), then reconnect with it.
Expiry can be detected up to about a minute late, so do not depend on the exact moment.

### Acknowledgements

Every client event accepts an optional ack callback. The ack is always one of:

```text
{ ok: true,  data: ... }
{ ok: false, error: { code: string, message: string } }
```

Error codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `CHAT_NOT_FOUND`, `NOT_CONNECTED`, `INTERNAL_ERROR`.
Switch on `code`, not on `message`. `INTERNAL_ERROR` always has a generic message.

### Client to server

| Event | Payload | Ack `data` | Possible error codes |
|---|---|---|---|
| `message:send` | `{ chatId, content, clientMessageId }` (all required) | `{ message: MessageDto, created: boolean }` | `VALIDATION_ERROR`, `UNAUTHORIZED`, `NOT_CONNECTED`, `CHAT_NOT_FOUND`, `INTERNAL_ERROR` |
| `message:read` | `{ chatId }` | `{ updated: boolean }` | `VALIDATION_ERROR`, `UNAUTHORIZED`, `CHAT_NOT_FOUND`, `INTERNAL_ERROR` |
| `presence:query` | `{ userIds: string[] }` (1 to 50 UUIDs) | `{ users: PresenceInfo[] }` | `VALIDATION_ERROR`, `UNAUTHORIZED`, `INTERNAL_ERROR` |
| `chat:join` | `{ chatId }` | `{ chatId }` | `VALIDATION_ERROR`, `CHAT_NOT_FOUND` |
| `chat:leave` | `{ chatId }` | `{ chatId }` | `VALIDATION_ERROR` |

- Payloads are strict: extra fields are rejected. `chatId` is 24 hex characters.
- `message:send`: `created: false` means the ack is for a retry; the message already existed and nothing new
  was announced.
- `NOT_CONNECTED` also covers "recipient deleted". Do not show a different message for it.
- `presence:query` only returns accepted contacts. Any id that is not an accepted contact (or does not exist)
  is silently omitted, with no error. Do not treat a missing entry as "offline".
- `chat:join` / `chat:leave` only manage the room `chat:<chatId>`. Nothing is currently emitted to chat
  rooms, so they are optional and have no effect on message delivery.

```text
PresenceInfo { userId: string, online: boolean, lastSeen: string | null }  // lastSeen is null while online
```

### Server to client

| Event | Payload | Who receives it |
|---|---|---|
| `message:new` | `{ message: MessageDto }` | all devices of the sender and the recipient, **except the socket that sent it** (that socket gets the ack) |
| `message:read` | `{ chatId, readerId }` | the other participant (all devices), only when at least one unread message really changed |
| `presence:update` | `{ userId, online, lastSeen }` | accepted contacts of that user |
| `auth:expired` | none | the expiring socket only, just before disconnect |

Details:
- `message:new` is **not** sent for a retry (`created: false`) or for a rejected send.
- A message sent through **REST** also produces `message:new` for the sender's devices (there is no
  originating socket to skip) and for the recipient. **Always de-duplicate by `message.id`.**
- `presence:update`: going online is sent immediately (`online: true`, `lastSeen: null`) when the user's first
  device connects. Going offline is sent only after the **last** device has been gone for a 5 second grace
  period (`online: false`, `lastSeen` = ISO time). A quick reconnect inside the grace period sends nothing.
- Use `presence:query` for the initial snapshot (for example when opening the chat list) and
  `presence:update` to keep it fresh.

## 5. Recommended client flows

**Sending (socket; prefer it over REST, keep REST as a fallback):**
1. Generate a `clientMessageId` (UUID) once per message and keep it for every retry of that message.
2. Show the message as "sending" locally, emit `message:send`.
3. Ack `ok: true`: replace the local message with `data.message` (match on `clientMessageId`).
4. No ack (timeout or disconnect): emit again with the **same** `clientMessageId`. This is safe; at most one
   message is ever stored.
5. Ack `ok: false`: do not retry for `VALIDATION_ERROR`, `NOT_CONNECTED`, `CHAT_NOT_FOUND`; the chat is not
   writable, show it as read-only. `UNAUTHORIZED` means refresh the token. `INTERNAL_ERROR` may be retried later.

**Receiving:** on `message:new`, ignore it if a message with the same `id` is already shown; otherwise add it
and, if the chat is open, send `message:read`.

**Reading:** when the user opens a chat, call `message:read` (or `PATCH .../read`). The other side gets
`message:read` and can update its ticks. Only messages from the other participant are ever marked.

**Reconnecting:** the socket library reconnects by itself, but after `auth:expired` you must supply a new
token. Messages sent while you were offline are **not** pushed; fetch them with
`GET .../messages` (and `GET /chat` for the list) after reconnecting.

## 6. Limits

| Item | Limit |
|---|---|
| Message `content` | 1 to 2000 characters (after trim) |
| `clientMessageId` | 1 to 64 characters |
| Chat / message list page size | 1 to 50 (default 30) |
| `presence:query` ids | 1 to 50 UUIDs |
| Session check interval | every 60 seconds |
| Presence offline grace period | 5 seconds |

## 7. Not available yet

Push notifications, typing indicators, media or attachments, message edit or delete, group chats.
Rate limiting on chat is not in place yet. CORS is open (`*`) for now.

## 8. Authentication

Base path `/api/v1/auth`. All endpoints are `POST` with a JSON body validated by Zod. They share one rate limit of
**10 requests per 15 minutes**; when it trips, the body is `{ "msg": "Too many attempts, please try again later" }`
(note the `msg` key; expect HTTP 429). During development, avoid logging in on every app start.

Auth success bodies use the keys `msg` and `data` (`{ success: true, msg: "...", data: ... }`), while errors use
the shared shape `{ success: false, message: "..." }` described in section 3. Validation failures are
`400 { success: false, message: "Validation error", errors: [...] }`.

| Endpoint | Request body | Success | Endpoint-specific errors |
|---|---|---|---|
| `POST /register` | `{ fullName (min 2), email, password (min 8), role: "student" \| "recruiter" }` | `201` `{ msg, data: { id, email, fullName, role } }` | `409` `User already registered`; `429` `Please wait a minute before requesting another code`; `502` `Could not send verification email. Try resending the code.` |
| `POST /verify_email` | `{ email, code }` (code = six digits) | `200` `{ success, msg }` | `400` `Invalid or expired code`; `429` `Too many attempts. Please request a new code` |
| `POST /resend-otp` | `{ email }` | `200` `{ success, msg }` (same message whether or not the account exists) | `429` / `502` as in register |
| `POST /login` | `{ email, password }` | `200` `{ success, msg, data: { user: { id, email, fullName, role }, accessToken, refreshToken } }` | `401` `Invalid email or password`; `403` `Please verify your email first` or `This account has been deleted` |
| `POST /google` | `{ idToken, role? }` (`role` required when the account is new) | `200` same shape as login | `400` `Google email is not verified` / `Role is required when creating an account with OAuth`; `401` `Invalid Google ID token` (and two "missing" variants); `403` `This account has been deleted` |
| `POST /refresh` | `{ refreshToken }` | `200` `{ success, msg, data: { accessToken } }` | `401` `Invalid refresh token`, `Refresh token has been revoked`, `Refresh token expired` |
| `POST /logout` | `{ refreshToken }` | `200` `{ success, msg }` | `401` `Invalid refresh token`, `Refresh token already revoked` |
| `POST /forgot-password` | `{ email }` | `200` `{ success, msg }` (same message whether or not the account exists) | `429` / `502` as in register |
| `POST /reset-password` | `{ email, code, newPassword (min 8) }` | `200` `{ success, msg }` | `400` `Invalid or expired code`; `429` `Too many attempts. Please request a new code` |

How tokens work:
- Send the access token as `Authorization: Bearer <accessToken>` on chat REST, and in the socket handshake `auth.token`.
- The access token is a JWT (HS256) carrying `userId` and `role`. Its lifetime is set by the server
  (`JWT_ACCESS_EXPIRES_IN`, default **15 minutes**).
- The refresh token is returned in the JSON body of login and google. `POST /refresh` returns a **new access
  token only**; the refresh token is **not rotated**, so keep using the same one until it expires or is revoked
  (`JWT_REFRESH_EXPIRES_IN` days, default 7). After that the user must log in again.
- Logout and password reset revoke refresh tokens, but they do **not** disconnect a socket that is already open;
  that socket keeps working until its access token expires (then `auth:expired`). Disconnect it from the app.

Typical session:
1. `register` then `verify_email` (the code arrives by email), or log in with Google.
2. `login`, store both tokens securely.
3. Use the access token for chat. When a REST call returns `401 Token expired` (or the socket emits
   `auth:expired`), call `refresh` and retry once with the new access token; reconnect the socket with it.
4. If `refresh` itself returns 401, send the user to the login screen.

Local development accounts and setup: see `docs/chat/DEV_SETUP.md`.

## 9. Changes

Add an entry here (date, what changed) whenever the backend changes behavior described in this file.

