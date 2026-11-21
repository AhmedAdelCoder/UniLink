# Local chat development setup

## Prerequisites

- Node.js/npm, PostgreSQL, and MongoDB running locally.
- Configure the environment variables used by the server: `PORT`, `NODE_ENV`, `DATABASE_URL`, `MONGODB_URI`, `JWT_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `GOOGLE_CLIENT_ID`, `OTP_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `CLEANUP_WORKER_INTERVAL_MS`, `CLEANUP_WORKER_BATCH_SIZE`, `CLEANUP_WORKER_COMMENT_BATCH_SIZE`, `CLEANUP_WORKER_LEASE_MS`, `CLEANUP_WORKER_MAX_ATTEMPTS`.
- For seed safety, use a local/dev/test PostgreSQL host. The seed refuses production and remote-looking database URLs.

## Run

From the backend directory:

```sh
npx prisma migrate deploy
npm run seed:chat
npm run dev
```

The default backend port is `5000` (`PORT` can override it). The seed creates or updates four users and their listed connection statuses; it does not create chats or messages. The shared development password is `ChatDev123!`.

For an Android emulator, use `10.0.2.2:5000` to reach the host machine. A physical device should use the host computer's LAN IP address and port `5000`.

## Seed users and chat matrix

| User | Email | Password | Expected chat create result |
|---|---|---|---|
| A | `chat.a@unilink.test` | `ChatDev123!` | A-B: 200; A-C: 403; A-D: 403 |
| B | `chat.b@unilink.test` | `ChatDev123!` | B-C: 200; B-D: 403 |
| C | `chat.c@unilink.test` | `ChatDev123!` | C-D: 403 |
| D | `chat.d@unilink.test` | `ChatDev123!` | — |

Connection statuses set by the seed: A-B accepted, A-C pending, A-D removed, and B-C accepted. Unlisted pairs have no connection. The create-chat endpoint is `POST /api/v1/chat` with `{ "userId": "<other user's UUID>" }`.

| Pair | Connection status | Expected `POST /api/v1/chat` result |
|---|---|---|
| A-B | accepted | 200 |
| A-C | pending | 403 |
| A-D | removed | 403 |
| B-C | accepted | 200 |
| B-D | none | 403 |
| C-D | none | 403 |
