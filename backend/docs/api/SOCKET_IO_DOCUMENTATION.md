# UniLink Socket.IO: Chat and Presence

Socket.IO is initialized by `src/server.ts` on the same HTTP server as REST, using the default Socket.IO path. Connect to the configured backend origin (same host/port as REST), e.g. `https://api.example.com`, with Socket.IO’s normal `/socket.io` path. `initSocket` currently permits CORS origin `*` and methods `GET, POST`. There is no separate socket port.

## Authentication and connection lifecycle

Pass the access JWT in the Socket.IO handshake `auth` object:

```js
io(API_ORIGIN, { auth: { token: accessToken } });
```

It must be a valid HS256 access token. The server verifies signature and expiry, then checks that the user exists and is not soft-deleted. The DB role is stored on the socket; client-supplied identity or role is never trusted. Missing/invalid/expired token or inactive user rejects connection with a Socket.IO `connect_error` whose message is `Unauthorized`. A database lookup failure returns connection error `Internal error`.

The token expiry is monitored both on state-changing events and by a server sweep every 60 seconds. On expiry the server emits `auth:expired` and disconnects that socket. Message send/read also re-check active account and expiry when invoked. Client should refresh via REST and reconnect with the new access token. Socket.IO’s normal reconnection behavior applies; the backend does not provide a separate reconnect protocol. After reconnection the per-user room is joined again automatically; re-join a chat room if the client needs that room membership.

Each socket automatically joins `user:<userId>`. `chat:<chatId>` is joined only after `chat:join`. The current server-side message/read/presence announcements target per-user rooms; `chat:join` does not itself initiate message history or a push stream.

## Acknowledgment envelope and errors

Every client event handler accepts an optional acknowledgment callback. If provided, it receives:

```json
{"ok":true,"data":{"chatId":"507f1f77bcf86cd799439011"}}
```

or

```json
{"ok":false,"error":{"code":"VALIDATION_ERROR","message":"Invalid chat ID"}}
```

Error codes emitted by the wrapper: `UNAUTHORIZED`, `VALIDATION_ERROR`, `CHAT_NOT_FOUND`, `NOT_CONNECTED`, `INTERNAL_ERROR`. Unexpected details are hidden. `403` from chat connectivity maps to `NOT_CONNECTED`; `404` maps to `CHAT_NOT_FOUND`; `400`/Zod errors map to `VALIDATION_ERROR`. If the client omits an acknowledgment callback, no ack is sent, but events may still be emitted.

## Client-to-server events

### `chat:join`

Payload is strict `{ "chatId":"507f1f77bcf86cd799439011" }`. Chat ID must be 24 hex chars. Caller must be one of the chat participants. On success joins `chat:<chatId>` and ack data is `{ "chatId":"..." }`. Errors: `VALIDATION_ERROR` for malformed payload/ID; `CHAT_NOT_FOUND` for missing chat or nonparticipant.

### `chat:leave`

Payload `{ "chatId":"..." }` with valid Mongo ID. Leaves `chat:<chatId>` and acknowledges `{ "chatId":"..." }`. There is intentionally no participant check because leaving discloses no chat data. Invalid payload returns `VALIDATION_ERROR`.

### `message:send`

Strict payload:

```json
{"chatId":"507f1f77bcf86cd799439011","content":"Hello","clientMessageId":"local-message-42"}
```

`content` is trimmed and must be 1..2000 chars. `clientMessageId` is required for socket send, trimmed 1..64 chars; clients should reuse it for retries. Authenticated user ID is used as sender. Caller must be a participant and the other user must exist and be an accepted connection. On success ack:

```json
{"ok":true,"data":{"message":{"id":"507f...","chatId":"507f...","senderId":"uuid","content":"Hello","clientMessageId":"local-message-42","isRead":false,"readAt":null,"createdAt":"2026-12-14T12:00:00.000Z"},"created":true}}
```

Duplicate retry of the same `(chatId,senderId,clientMessageId)` returns the existing message with `created:false` and emits no duplicate `message:new`. Errors: `VALIDATION_ERROR`, `UNAUTHORIZED`, `NOT_CONNECTED`, `CHAT_NOT_FOUND`, `INTERNAL_ERROR`.

### `message:read`

Payload `{ "chatId":"..." }`, valid chat ObjectId. Marks unread messages from the *other* participant as read; own messages are never touched. Ack `{ "ok":true,"data":{"updated":true} }` where `updated` is a boolean indicating whether any rows changed. If changed, server emits `message:read` to other participant’s personal room. Errors: validation, unauthorized, chat not found/nonparticipant, internal.

### `presence:query`

Payload strict `{ "userIds":["uuid", "uuid"] }`; array length 1..50, each UUID. The server intersects the requested IDs with the caller’s accepted connections and silently drops all others (including unknown IDs). Ack:

```json
{"ok":true,"data":{"users":[{"userId":"uuid","online":true,"lastSeen":null},{"userId":"uuid-2","online":false,"lastSeen":"2026-12-14T12:00:00.000Z"}]}}
```

`lastSeen` is null while online or if the database has no last-seen timestamp. Errors: `VALIDATION_ERROR`, `UNAUTHORIZED`, `INTERNAL_ERROR`.

## Server-to-client events

### `message:new`

Payload `{ "message": <MessageDto> }`, where `MessageDto` has `{id,chatId,senderId,content,clientMessageId,isRead,readAt,createdAt}`. Emitted to both sender and recipient’s `user:<id>` rooms for a newly created message. Socket-originated send excludes the sending socket (it already receives the ack) but reaches the sender’s other devices; REST-originated sends reach all sender devices, including the sending device. Dedupe client display by `message.id`; retries do not emit a second event.

### `message:read`

Payload `{ "chatId":"507f...", "readerId":"uuid" }`. Sent to the other participant’s `user:<id>` room only when unread incoming messages were actually updated. REST and socket read operations share this event.

### `presence:update`

Payload `{ "userId":"uuid", "online":true, "lastSeen":null }` or offline with ISO `lastSeen`. Emitted only to accepted contacts’ user rooms. Presence is best effort. First active socket transitions account online; disconnect of the last device waits a 5-second grace period before setting offline. Additional devices do not create repeated online/offline changes. Current presence counters are in-memory per server instance; multi-instance deployment would require shared presence storage.

### `auth:expired`

No payload. Emitted when token expiry is detected; socket is force-disconnected. Client should refresh token over REST and reconnect.

## Rooms and events at a glance

| Event | Direction | Payload | Ack data / effect |
|---|---|---|---|
| `chat:join` | Client → server | `{chatId}` | `{chatId}`; joins `chat:<id>` |
| `chat:leave` | Client → server | `{chatId}` | `{chatId}`; leaves `chat:<id>` |
| `message:send` | Client → server | `{chatId,content,clientMessageId}` | `{message,created}`; may emit `message:new` |
| `message:read` | Client → server | `{chatId}` | `{updated}`; may emit `message:read` |
| `presence:query` | Client → server | `{userIds}` | `{users}`; accepted contacts only |
| `message:new` | Server → client | `{message}` | Newly persisted message |
| `message:read` | Server → client | `{chatId,readerId}` | Read receipt |
| `presence:update` | Server → client | `{userId,online,lastSeen}` | Accepted contact presence |
| `auth:expired` | Server → client | none | Refresh and reconnect |

## REST and Socket.IO relationship

REST chat endpoints are independently usable and authenticate with the same access token via Bearer header. `POST /api/v1/chat/:chatId/messages` emits `message:new` for newly created messages, returning `201`; duplicate `clientMessageId` retries return `200` and do not emit a duplicate. `PATCH /api/v1/chat/:chatId/read` emits the same read receipt when it updates rows. Chat list/history remain REST APIs; there is no socket history request event.

## Verification scope

Event names and payload shapes above are from `chat.events.ts`, socket Zod schemas, handler registration, emitter, presence service/store, and session sweeper. Existing `chat.socket.validation`, `chat.socket.unit`, `chat.socket.live`, HTTP, and service tests cover these paths. Do not infer unlisted events or acknowledgments.
