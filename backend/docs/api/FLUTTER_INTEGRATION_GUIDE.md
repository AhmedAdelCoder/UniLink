# Flutter Integration Guide

This guide follows the backend as currently implemented. For each route’s full contract, see [API_DOCUMENTATION.md](./API_DOCUMENTATION.md) and the [endpoint index](./API_ENDPOINTS_SUMMARY.md). Socket chat/presence uses [SOCKET_IO_DOCUMENTATION.md](./SOCKET_IO_DOCUMENTATION.md).

## Base URL and HTTP client

The Express app mounts routes under `/api/v1`. `PORT` defaults to `5000` and the server binds `0.0.0.0`; the Flutter app must configure the correct environment host. Use a platform-specific base URL (emulator, simulator, device, staging, production) rather than hardcoding localhost in shared app code. Example final URL: `https://api.example.com/api/v1/auth/login`.

For JSON endpoints, send `Content-Type: application/json` and `Accept: application/json`. Protected endpoints require:

```http
Authorization: Bearer <accessToken>
```

Do not add this header for register/login/OAuth/OTP/refresh/logout unless desired; those endpoints are anonymous. Logout authenticates with its JSON `refreshToken`, not the bearer token.

## Authentication lifecycle

1. Register with `fullName`, `email`, `password`, and role (`student` or `recruiter`). Backend returns a public user and sends a six-digit OTP by email.
2. Verify using `POST /auth/verify_email`; OTP expiration is 10 minutes, resend cooldown is 60 seconds, and after five wrong codes a new code is required.
3. Login returns `accessToken` and `refreshToken`. Keep both in secure platform storage; never log or include them in analytics.
4. Add the access token as Bearer on protected REST calls and as Socket.IO handshake auth (below).
5. On HTTP `401` caused by token expiry, call `/auth/refresh` with the refresh token and replace the access token. Refresh returns only a new access token; it does not rotate the refresh token. Configured defaults: access lifetime `15m`, refresh expiry `7` days; deployments can override these values.
6. On refresh `401`, clear local auth state and require login. Logout revokes the refresh token; the endpoint itself does not require an access token.

The access token is HS256 JWT. Protected REST middleware checks the JWT and the current user record/role, so deleted accounts are rejected and a role changed in the DB takes effect without relying on the token’s role claim.

Google expects a Google ID token in `idToken`. GitHub expects an OAuth authorization `code`, not a GitHub API access token. Both accept optional role; the backend requires role only for a brand-new account. Provider configuration and redirect/code exchange are environment-dependent.

## JSON keys and generated values

- Most newer modules use camelCase: `fullName`, `photoUrl`, `createdAt`.
- Feed retains snake_case: `image_urls`, `skills_tags`, `created_at`, `next_cursor`, `parent_comment_id`, `is_read` is chat DTO camelCase. Respect each endpoint’s documented casing.
- The client supplies user/job IDs only where path/body says so. PostgreSQL IDs are UUIDs. Feed post/comment and chat/message IDs are Mongo ObjectId hex. Do not generate server resource IDs.
- Message `clientMessageId` is an optional client-generated idempotency key (up to 64 chars), unique per sender and chat. Reuse the exact same value when retrying one message; do not reuse for a different message.
- Server supplies `id`, timestamps, counters, status defaults where actually configured, response metadata, and tokens. Do not submit hidden database columns such as `passwordHash`, `photoPublicId`, `cvPublicId`, or `companyLogoPublicId`.
- Date strings are ISO-8601 UTC, for example `2026-12-14T12:30:00.000Z`. For job `deadline`, send an ISO datetime with timezone, such as `2026-12-20T23:59:59.000Z`.
- `null` is meaningful for optional photo/CV/logo URLs, last message/read date, profile attributes, reaction state, and deleted placeholders. A missing property and explicit `null` are not interchangeable unless a schema says `null` is allowed.

## IDs and enum values

- PostgreSQL entities: UUID (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`). Most Feed/connection/profile paths validate ID format. Some job/application/profile UUID path parameters are not validated and may fail as `500` if malformed; send valid IDs.
- Mongo entities: 24 hex characters (e.g. `507f1f77bcf86cd799439011`). Used by Feed post/comment and Chat chat IDs.
- User role: `student | recruiter`.
- Job type: `full_time | part_time | internship | contract`.
- Work mode: `remote | onsite | hybrid`.
- Job status: `open | closed | draft`; legal transitions are draft→open/closed, open→closed, closed→open.
- Application status: `pending | reviewed | accepted | rejected | withdrawn`; recruiter can move pending to reviewed/accepted/rejected and reviewed to accepted/rejected; student can withdraw pending/reviewed.
- Connection REST status: underlying lowercase values `pending | accepted | rejected | removed`; status endpoint maps them to `NONE | PENDING_SENT | PENDING_RECEIVED | CONNECTED`.
- Reaction type: `like | love | celebrate | support | insightful | funny`.

## Pagination and cursor handling

- PostgreSQL lists use `limit` default 20, min1/max50. Jobs can also accept `search` (trimmed, max100). `cursor` is a UUID of a row from that list. Pass the returned `nextCursor` verbatim. `nextCursor:null` means no next page. Generic Postgres page objects currently do **not** include `hasMore`.
- Feed list uses `limit` default20 max50. Feed/comment/reaction cursor is opaque Base64URL data; treat it as a string, do not decode or construct it. Feed-style response key is `next_cursor` (underscore). For another page, pass it as `cursor`.
- Chat list accepts only `limit` and has no cursor. Chat messages use `limit` default30 max50 and opaque `nextCursor` (camelCase).
- Some application/job pagination schemas accept `search`, but their service ignores it. Job search is on `GET /jobs` and applies to title and skill values; people search is on `GET /people/search` and applies to full name.
- People search uses `GET /people/search?q=<text>&limit=20&cursor=<uuid>`; `q` must be 2..100 characters. It matches full name only, case-insensitively, and returns the existing connection states `NONE`, `PENDING_SENT`, `PENDING_RECEIVED`, `CONNECTED` with each result.
- Limit invalid values return `400`; do not send `0`, negative values, decimals, or values over 50.

## Multipart file upload

Use `multipart/form-data` and let the HTTP library set the boundary. Do not JSON-encode the file or manually set a boundary-less multipart content type.

| Route | File field | Accepted | Limits |
|---|---|---|---|
| `PATCH /profile/me/photo` | `photo` | JPEG, PNG, WebP | One file, 5 MiB; sanitized and stored as WebP |
| `PATCH /profile/me/company-logo` | `logo` | JPEG, PNG, WebP | One file, 5 MiB; recruiter only |
| `PATCH /profile/me/cv` | `cv` | PDF | One file, 5 MiB, 1–10 pages; student only |
| `POST /jobs/:jobId/applications` | `cv` | PDF | Same PDF rules; student only |

Errors: `400` missing/invalid file or unsupported MIME, `413` over size limit, `502` Cloudinary failure, `401/403` auth or role. Post creation does not upload images; use preexisting HTTP(S) image URLs in JSON.

## Error parsing

Do not assume every endpoint uses the same envelope:

- Most service errors: `{ "success":false, "message":"..." }`.
- Zod errors: `{ "success":false, "message":"Validation error", "errors":[...] }`.
- Profile JSON validation: `{ "success":false, "msg":"Validation failed", "error":{...} }`.
- Auth limiter: `{ "msg":"Too many attempts, please try again later" }`.
- Server/parser failures: `{ "success":false, "message":"Internal server error" }` or `Bad request`.

Treat status codes as primary and parse known optional fields defensively. Common codes: `400` validation/business input, `401` unauthenticated/token, `403` role/ownership/business access, `404` absent/invisible resource, `409` duplicate/state conflict/concurrent update, `413` too large, `429` limit/cooldown, `502` provider/upload failure, `500` unexpected backend error.

## Implementation caveats Flutter should account for

- `GET /profile/me` currently returns a wider user record than public profiles (all fields except password hash); do not rely on every returned field being part of a stable public profile contract.
- Profile update accepts `linkedinUrl` but the Prisma model has no matching field; sending it may yield `500`. Avoid sending it until backend schema/API is corrected.
- A few job/application/profile path IDs have no Zod UUID validation. Always send correctly formatted IDs.
- `PATCH /applications/:applicationId/withdraw` returns a JSON object with `success` and `msg`; its `data` is undefined and is omitted during JSON encoding.
- The auth service logs OTP values in backend console output. Flutter should never display or expect an OTP in API response; it arrives through configured email.
- Responses may include email in login and recruiter application lists. Keep such data within the relevant UI and do not expose it in public profile cards.
- No Notifications API is registered. People and job search are available through their documented REST endpoints; Socket.IO events cover chat and presence only.

## Network request examples

### Authenticated JSON

```dart
final response = await dio.get(
  '$baseUrl/api/v1/connections',
  queryParameters: {'limit': 20},
  options: Options(headers: {'Authorization': 'Bearer $accessToken'}),
);
```

### Chat message with retry key

```dart
await dio.post(
  '$baseUrl/api/v1/chat/$chatId/messages',
  data: {'content': 'Hi!', 'clientMessageId': stableRetryId},
  options: Options(headers: {'Authorization': 'Bearer $accessToken'}),
);
```

### Multipart photo

```dart
final form = FormData.fromMap({
  'photo': await MultipartFile.fromFile(path, filename: 'profile.jpg'),
});
await dio.patch(
  '$baseUrl/api/v1/profile/me/photo',
  data: form,
  options: Options(headers: {'Authorization': 'Bearer $accessToken'}),
);
```
