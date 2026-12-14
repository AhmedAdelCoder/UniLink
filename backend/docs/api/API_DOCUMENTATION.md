# UniLink Backend REST API

This document describes the current implementation registered by `backend/src/app.ts`, with request validation and response behavior traced to the route, controller, service, and model. It documents implementation as found, including inconsistent or incomplete behavior. It does not describe planned features.

Base path: `/api/v1`. The app uses Express JSON parsing, CORS, Helmet, Morgan, and a common 404 handler. JSON endpoints should send `Content-Type: application/json`. Unless noted otherwise, successful JSON endpoints return JSON. Exact endpoint index: [API_ENDPOINTS_SUMMARY.md](./API_ENDPOINTS_SUMMARY.md). Flutter-specific guidance: [FLUTTER_INTEGRATION_GUIDE.md](./FLUTTER_INTEGRATION_GUIDE.md). Socket transport: [SOCKET_IO_DOCUMENTATION.md](./SOCKET_IO_DOCUMENTATION.md).

## Cross-cutting behavior

### Authentication and roles

Protected REST routes require `Authorization: Bearer <accessToken>`. JWTs are verified with HS256 and checked against the current active User record. Invalid/expired tokens and missing/deleted users return `401`. Role protected routes use the **current database role** and return `403` on a role mismatch. OAuth login and auth lifecycle endpoints do not require an access token. Logout takes a refresh token in its body and does not require bearer auth.

Roles are lowercase enum values `student` and `recruiter`. Routes not restricted to one role accept either role.

### Common error shapes

- `AppError`: `{ "success": false, "message": "..." }`.
- Zod via shared `validate`: `{ "success": false, "message": "Validation error", "errors": [ ...issues ] }`, status `400`.
- Profile body validation is separate: `{ "success": false, "msg": "Validation failed", "error": { ...fieldErrors } }`, status `400`.
- Profile role validation fallback: `{ "success": false, "msg": "Unauthorized role" }`, status `403`.
- Malformed JSON: `{ "success": false, "message": "Bad request" }`, status `400`; body too large: message `Payload too large`, status `413`.
- Unknown exceptions: `{ "success": false, "message": "Internal server error" }`, status `500`.
- Rate limiter (auth and most job/application/profile routes): status `429`, `{ "msg": "Too many attempts, please try again later" }`. It is configured at 100 requests per 15 minutes per IP.
- Unknown route: `404` `{ "success": false, "message": "Route not found" }`.

### IDs, dates, naming, and pagination

- PostgreSQL user/job/application/connection/follow identifiers are UUID strings. Feed Post/Comment identifiers and Chat/Mongo Message identifiers are 24-character Mongo ObjectId hex strings.
- REST JSON uses camelCase in newer modules, but Feed and comment fields retain snake_case names such as `image_urls`, `skills_tags`, `next_cursor`, and `created_at`. Do not normalize keys on the client.
- Dates are serialized by JSON as ISO-8601 UTC strings. Nullable date/profile fields may be `null`.
- Generic PostgreSQL pagination accepts `limit` default `20`, range `1..50`, UUID `cursor`, and optional trimmed `search` up to 100 chars. Its page shape is `{ items, nextCursor }`; no `hasMore` is returned. It fetches one extra row to decide `nextCursor`.
- Feed cursor values are opaque Base64URL encoding of `ISO timestamp|MongoObjectId`. Feed pages use `next_cursor` (snake_case). Chat messages use the same kind of opaque cursor, returned as `nextCursor`.

## 1. System

### `GET /api/v1/health`

- Auth: No. Roles: any.
- Request: no path/query/body.
- `200`: `{ "success": true, "message": "UniLink Backend is running" }`.
- Other errors: Express-level `500` only if middleware/runtime fails.

## 2. Authentication

All routes below are anonymous and use the auth rate limiter. JSON request bodies are Zod validated. Validation failures return `400` in the common Zod envelope.

### `POST /api/v1/auth/register`

Body (strictness is Zod default: unknown keys are stripped):

```json
{"fullName":"Jordan Rivera","email":"jordan@example.com","password":"a-long-password","role":"student"}
```

`fullName`: string min 2 (message says 3); `email`: valid email; `password`: min 8; `role`: `student|recruiter`.
`201`: `{ "msg":"User registered successfully", "data":{"id":"uuid","email":"jordan@example.com","fullName":"Jordan Rivera","role":"student"} }`.
Errors: `400` validation; `409` `{success:false,message:"User already registered"}` if an already verified email is registered; `429` OTP cooldown; `502` mail send failure. Existing unverified account is updated/reissued rather than duplicated. OTP is delivered by configured email service; implementation also logs the OTP value to server console.

### `POST /api/v1/auth/verify_email`

Body `{ "email":"jordan@example.com", "code":"012345" }`; code is exactly six digits. `200`: `{ "success":true,"msg":"Email verified successfully. You can login now" }`. Errors: `400` invalid, expired, unknown, or already-used code; `429` after five failed attempts; `400` validation.

### `POST /api/v1/auth/resend-otp`

Body `{ "email":"jordan@example.com" }`. `200`: `{ "success":true,"msg":"If the account exists and is not verified, a new code was sent" }`. Unknown/already-verified email gets the same response. Errors: `400` validation, `429` one-minute resend cooldown, `502` mail failure.

### `POST /api/v1/auth/login`

Body `{ "email":"jordan@example.com", "password":"a-long-password" }`; password must be nonempty. `200`:

```json
{"success":true,"msg":"Login successful","data":{"user":{"id":"uuid","email":"jordan@example.com","fullName":"Jordan Rivera","role":"student"},"accessToken":"<jwt>","refreshToken":"<opaque-token>"}}
```

Errors: `400` validation; `401` invalid email/password; `403` unverified email or deleted account. Refresh token is stored hashed server-side.

### `POST /api/v1/auth/refresh`

Body `{ "refreshToken":"<opaque-token>" }`. `200`: `{ "success":true,"msg":"Access token refreshed successfully","data":{"accessToken":"<jwt>"} }`. Errors: `400` validation, `401` unknown/revoked/expired refresh token. This endpoint does not rotate the refresh token.

### `POST /api/v1/auth/logout`

Body `{ "refreshToken":"<opaque-token>" }`. `200`: `{ "success":true,"msg":"Logout successfully" }`. Errors: `400` validation; `401` unknown or already revoked token. It revokes the supplied token.

### `POST /api/v1/auth/forgot-password`

Body `{ "email":"jordan@example.com" }`. `200`: `{ "success":true,"msg":"If an account exists, a reset code has been sent" }`, including when no eligible verified, nondeleted account exists. Errors: `400` validation, `429` cooldown, `502` mail delivery failure.

### `POST /api/v1/auth/reset-password`

Body `{ "email":"jordan@example.com", "code":"012345", "newPassword":"new-long-password" }`; email valid, six-digit code, password min 8. `200`: `{ "success":true,"msg":"Password reset successfully. You can login now" }`. Errors: `400` validation or invalid/expired code, `429` attempts exhausted. Existing active refresh tokens are revoked.

### `POST /api/v1/auth/google`

Body `{ "idToken":"<Google ID token>", "role":"student" }`; `role` optional enum. `200`: `{ "success":true,"msg":"Login with google successfully","data":{"user":{"id":"uuid","email":"jordan@example.com","fullName":"Jordan Rivera","role":"student"},"accessToken":"<jwt>","refreshToken":"<opaque-token>"} }`.
Errors: `400` invalid/unverified provider email or missing role for new account; `401` invalid token or missing provider claims; `403` linked account deleted; `429` limiter; `500` provider/config/runtime failure. Existing local emails are linked and marked verified by implementation. Role is only needed for a newly created account.

### `POST /api/v1/auth/github`

Body `{ "code":"<GitHub authorization code>", "role":"recruiter" }`; role optional enum. Success has the same `data` shape as Google. Errors: `400` no verified primary email or missing role for new account; `401` code exchange/profile/email lookup failed; `403` deleted account; `429` limiter; `502` GitHub unreachable; `500` GitHub OAuth not configured. The backend expects a provider **authorization code**, not a GitHub access token.

## 3. User Profiles and uploads

All profile routes are protected. `/me` and public profile reads allow both roles. Profile photo routes allow both. CV routes are student-only. Company-logo routes are recruiter-only. `authLimiter` applies.

### `GET /api/v1/profile/me`

No body/query. `200`: `{ "success":true,"data":{...User record...} }`. The service excludes `passwordHash` only; the record can include email, `photoPublicId`, `cvPublicId`, company logo public ID, and other stored User columns. This is broader than the role-specific public profile response and should be treated as an implementation privacy issue. `404` user not found; `401/403/429` as applicable.

### `GET /api/v1/profile/:userId`

Path `userId` is expected to be a UUID but has no route Zod validator. `200` returns a role-specific object, e.g. student `{id,fullName,role,photoUrl,bio,skills,projects,githubUrl,websiteUrl,cvUrl}` or recruiter `{id,fullName,role,photoUrl,bio,websiteUrl,companyName,companyLogoUrl}`. Errors: `404` unknown/deleted user; malformed UUID may become a Prisma/runtime `500` rather than `400`; `401/403/429`.

### `PATCH /api/v1/profile/me`

JSON body is role-specific, strict, and must contain at least one field.

- Student allowed optional fields: `fullName` string length 2..150, `bio` string, `githubUrl` URL, `linkedinUrl` URL, `websiteUrl` URL, `skills` string array, `projects` JSON array.
- Recruiter: same common fields plus `companyName` string length 2..150; no `skills/projects`.

Example `{ "fullName":"Jordan Rivera", "skills":["TypeScript"] }`. `200`: `{ "success":true,"data":{...role-specific profile fields...} }`. Errors: `400` body validation; `403` service role mismatch; `404` user missing; `409` Prisma race/state conflict; `401/429`.

**Inconsistency:** `linkedinUrl` is accepted by the Zod schema but there is no corresponding Prisma User field and it is passed to Prisma update; sending it can cause an internal `500`. The common profile middleware has unused imports but does not affect the request contract.

### Image upload endpoints

`PATCH /api/v1/profile/me/photo` (both roles) uses multipart field `photo`. `PATCH /api/v1/profile/me/company-logo` (recruiter only) uses field `logo`. Both accept one JPEG, PNG, or WebP image up to 5 MiB, sanitize/convert it to WebP, and upload it to Cloudinary. Do not send JSON. `200` examples: `{ "success":true,"data":{"id":"uuid","photoUrl":"https://..."} }` and `{ "success":true,"data":{"id":"uuid","companyLogoUrl":"https://..."} }`. Errors: `400` missing file, unsupported MIME or corrupt image; `413` oversize; `404` missing/deleted account; `409` concurrent profile update; `502` upload failure; `401/403/429`.

`DELETE /api/v1/profile/me/photo` and `DELETE /api/v1/profile/me/company-logo` take no body. `200`: `{ "success":true,"data":{"id":"uuid","photoUrl":null} }` or same with `companyLogoUrl:null`. Repeated deletes succeed idempotently. Errors: `404`, `409`, `401/403/429`.

### CV uploads

`PATCH /api/v1/profile/me/cv` is student-only; multipart field `cv`, one PDF, max 5 MiB, 1..10 pages, starts with `%PDF-`, includes EOF marker and parses as PDF. `200`: `{ "success":true,"data":{"id":"uuid","cvUrl":"https://..."} }`. Errors: `400` missing/invalid PDF; `413` oversize; `404`; `409`; `502`; `401/403/429`.

`DELETE /api/v1/profile/me/cv` is student-only and has no body. `200`: `{ "success":true,"data":{"id":"uuid","cvUrl":null} }`; it is idempotent. Errors: `404`, `409`, `401/403/429`.

## 4. Feed, posts, reactions, and comments

Every Feed route requires bearer auth; either role is allowed. Post and comment IDs are Mongo ObjectId strings. URL image uploads are not accepted on post creation; post images must already be available as HTTP(S) URLs.

### Posts

#### `GET /api/v1/feed`

Query: `limit` integer 1..50 default 20; `cursor` opaque feed cursor. `200`:

```json
{"success":true,"data":{"items":[{"id":"507f1f77bcf86cd799439011","content":"Hello","image_url":null,"image_urls":[],"skills_tags":[],"like_count":0,"comment_count":0,"share_count":0,"reaction_counts":{},"my_reaction":null,"liked_by_me":false,"is_edited":false,"updated_at":null,"created_at":"2026-01-01T12:00:00.000Z","author":{"id":"uuid","fullName":"Jordan Rivera","photoUrl":null}}],"next_cursor":null}}
```

Errors: `400` invalid cursor/query; `401`; `500` unexpected storage failure. Soft-deleted posts are excluded.

#### `POST /api/v1/feed`

Body `{ "content":"...", "image_url":"https://..."|null, "image_urls":["https://..."], "skills_tags":["TypeScript"] }`. `content` trimmed length 1..3000; image URLs HTTP(S), max 2048 chars; `image_urls` max 10; `skills_tags` max 10 values, each trimmed length 1..30, defaults `[]`. Legacy `image_url` is accepted; response mirrors first image in `image_url` and normalizes `image_urls`.
`201`: `{ "success":true,"data":<post DTO as in GET> }`. Errors `400`, `404` author unavailable, `401`, `500`.

#### `PATCH /api/v1/feed/:postId`

Path `postId`: 24-hex Mongo ID. Body must include at least one: `content` string 1..3000; `image_url` HTTP(S) URL or null; `image_urls` max 10 HTTP(S) URLs; `skills_tags` max 10 values length 1..30. Image keys update together with `image_urls` as source of truth. `200`: updated post DTO. Errors `400`, `403` not owner, `404` absent/deleted, `401`, `500`.

#### `DELETE /api/v1/feed/:postId`

No body. `200`: `{ "success":true,"data":{"id":"507f...","deleted":true} }`. It tombstones and schedules/performs resource cleanup. Errors `400`, `403` not author, `404`, `401`, `500`; cleanup failure may be logged for worker retry without changing successful deletion response.

### Post reactions

Allowed reaction values: `like|love|celebrate|support|insightful|funny`.

- `POST /api/v1/feed/:postId/like`: no body; `201` `{success:true,data:{liked:true,like_count:1}}`; duplicate like can return `409`; missing/deleted post `404`.
- `DELETE /api/v1/feed/:postId/like`: no body; `200` `{success:true,data:{liked:false,like_count:0}}`; no existing like `404`.
- `PUT /api/v1/feed/:postId/reaction`: body `{ "type":"love" }`; `200` reaction data `{ "my_reaction":"love", "like_count":1, "reaction_counts":{"love":1} }`; setting same reaction is a no-op success, changing type updates counts.
- `DELETE /api/v1/feed/:postId/reaction`: no body; `200` `{success:true,data:{my_reaction:null,like_count:number,reaction_counts:{...}}}`; no prior reaction is handled as successful no-op by reaction service.
- `GET /api/v1/feed/:postId/reactions`: query `type` optional enum, `limit` 1..50 default 20, `cursor` opaque Base64URL timestamp/ObjectId. `200` `{success:true,data:{items:[{user:{id,fullName,photoUrl},type:"love",created_at:"..."}],next_cursor:null}}`.

All require valid post ID; invalid type/query/ID `400`, missing/deleted post `404`, auth `401`. Public user summaries omit email.

### Comments and comment reactions

Comment response DTO keys are snake_case: `{id,post_id,parent_comment_id,reply_to_comment_id,reply_to_user_name,content,is_deleted,like_count,reaction_counts,my_reaction,liked_by_me,reply_count,is_edited,updated_at,created_at,author}`. Deleted comment placeholders have empty content and null author.

- `POST /api/v1/feed/:postId/comments`: body `{ "content":"...", "parent_comment_id":null, "reply_to_comment_id":null }`; content trimmed 1..1500; parent/reply IDs optional/null Mongo IDs. `201` data is one comment DTO. Replies may be directed to a top-level comment or reply. Errors `400`, `404` post/parent/author, `401`, `500`.
- `GET /api/v1/feed/:postId/comments`: `limit` 1..50 default20, `cursor` optional opaque cursor. `200` `{success:true,data:{items:[{...commentDto,replies:[commentDto]}],next_cursor:null}}`. Replies under each top-level item are fetched as a group and are not separately paginated here.
- `GET /api/v1/feed/comments/:commentId/replies`: `limit` 1..50 default5, `cursor` optional. `200` `{success:true,data:{items:[commentDto],next_cursor:null}}`. Parent must be an active top-level comment on an active post; otherwise `404`.
- `PATCH /api/v1/feed/comments/:commentId`: body `{ "content":"..." }`, trimmed 1..1500. `200` one updated comment DTO. Errors `400`, `403` not author, `404` absent/deleted/tombstoned, `401`.
- `DELETE /api/v1/feed/comments/:commentId`: no body. `200` `{success:true,data:{id:"...",deleted:true,placeholder:boolean,removed_ids:["..."]}}`; comments with replies can become placeholders. Errors `403`, `404`, `401`.
- `POST /api/v1/feed/comments/:commentId/like`: no body; `201` `{success:true,data:{liked:true,like_count:number}}`; duplicate `409`, missing/deleted target `404`.
- `DELETE /api/v1/feed/comments/:commentId/like`: no body; `200` `{success:true,data:{liked:false,like_count:number}}`; missing like `404`.
- `PUT /api/v1/feed/comments/:commentId/reaction`: body `{ "type":"support" }`; `200` `{success:true,data:{my_reaction:"support",like_count:number,reaction_counts:{support:number}}}`, invalid enum `400`, missing/deleted comment/post `404`.
- `DELETE /api/v1/feed/comments/:commentId/reaction`: no body; `200` `{success:true,data:{my_reaction:null,like_count:number,reaction_counts:{...}}}`; missing/deleted comment/post `404` where applicable.

## 5. Jobs

### `GET /api/v1/jobs`

Student-only; auth limiter applies. Query `limit` default20 range1..50, optional UUID `cursor`, optional `search` trimmed max100. Search matches open job title or any skill using case-insensitive SQL `ILIKE`; `%`, `_`, and `!` are escaped. Only open, nonexpired jobs are returned. `200`: `{ "success":true,"data":{"items":[<Job>],"nextCursor":"uuid"|null} }`. Errors `400` invalid query/cursor, `401`, `403`, `429`, `500`. `hasMore` is not returned.

### `POST /api/v1/jobs`

Recruiter-only. Strict body: `title` trimmed 3..150; `description` trimmed min10; `skills` nonempty array of nonempty trimmed strings; `jobType` `full_time|part_time|internship|contract`; `workMode` `remote|onsite|hybrid`; optional `salaryRange` trimmed max50, `location` trimmed max150, `formUrl` URL, `deadline` ISO datetime; required `status` `open|draft|closed`. `201`: `{success:true,msg:"create job successfully",data:<Job>}`. Errors `400`, `401`, `403`, `429`, `500`.

### `GET /api/v1/jobs/my-jobs`

Recruiter-only. Query generic pagination including optional `search`, but current service ignores `search`; cursor must identify one of this recruiter’s jobs. `200` `{success:true,data:{items:[{...Job,_count:{applications:number}}],nextCursor:"uuid"|null}}`. Errors `400` invalid/foreign cursor, `401`, `403`, `429`.

### `GET /api/v1/jobs/:jobId`

Student or recruiter. Path expected UUID but **not validated in route**. Student sees only open jobs with deadline in future/no deadline. Recruiter owner can read own job in any status; other recruiters get only public open/nonexpired jobs. `200` `{success:true,data:<Job>}`. Errors `404` missing or not visible; malformed UUID may become `500`; `401/403/429`.

### `PATCH /api/v1/jobs/:jobId`

Recruiter owner only. Path expected UUID, not Zod-validated. Strict body with at least one field: same title/description/skills/jobType/workMode/salaryRange/location/formUrl/deadline fields as create, all optional; `formUrl` additionally accepts empty string. Status cannot be changed here. `200` `{success:true,msg:"Update Successfully",data:<Job>}`. Errors `400`, `404` not owner/not found, `401/403/429`, possible `500` on malformed UUID.

### `PATCH /api/v1/jobs/:jobId/status`

Recruiter owner only. Body `{ "status":"open" }`, allowed `open|closed|draft`; path UUID not validated. Transitions: draft→open/closed, open→closed, closed→open; same status returns current row. `200` `{success:true,msg:"change status successfully",data:<Job>}`. Errors `400`, `404`, `409` invalid transition/concurrent update, `401/403/429`.

### `DELETE /api/v1/jobs/:jobId`

Recruiter owner only. No body. `200` `{success:true,msg:"delete job successfully"}`. Errors `404` not found/not owner; `401/403/429`; database FK/restriction failures may surface `500` if applications exist.

## 6. Job applications

Application status enum: `pending|reviewed|accepted|rejected|withdrawn`. Student/recruiter role restrictions are at router level.

### `POST /api/v1/jobs/:jobId/applications`

Student-only; multipart field `cv`, PDF requirements/5 MiB limit described under profile CV upload. Job ID expected UUID but not validated at route. Job must be open and not expired. `201` `{ "success":true,"msg":"aplly to job successfully" }`. Errors `400` invalid PDF or job unavailable, `404` job missing, `409` already applied, `413` oversize, `502` Cloudinary upload failure, `401/403/429`.

### `GET /api/v1/jobs/:jobId/applications`

Recruiter-only and recruiter must own the job. Query `limit` default20 1..50; optional UUID cursor scoped to this job; optional `search` accepted by validation but ignored by service. `200` `{success:true,data:{items:[{...Application,student:{id,fullName,email,photoUrl,bio,skills,githubUrl,websiteUrl}}],nextCursor:"uuid"|null}}`; `cvPublicId` is omitted, but application records may include `cvUrl`. Errors `400`, `404` job/cursor, `401/403/429`.

### `PATCH /api/v1/jobs/:jobId/applications/:applicationId/status`

Recruiter owner only. Body `{ "status":"reviewed" }`, allowed target values `reviewed|accepted|rejected`. Existing transition rules allow pending→any of these, reviewed→accepted/rejected; accepted/rejected terminal. `200` `{ "success":true,"msg":"Update status succassfully" }`. Errors `400`, `404` job/application, `409` invalid transition/race, `401/403/429`. IDs have no route UUID validation.

### `GET /api/v1/applications/my-applications`

Student-only. Generic pagination (limit default20 1..50, UUID cursor, optional `search` accepted but ignored). `200` `{success:true,data:{items:[{...Application,job:<Job>}],nextCursor:"uuid"|null}}`; `cvPublicId` omitted. Errors `400` invalid cursor/query, `401/403/429`.

### `GET /api/v1/applications/:applicationId`

Student-only, scoped to current student; ID expected UUID but route does not validate. `200` `{success:true,data:<Application without cvPublicId>}`. Errors `404` missing/not owned, malformed UUID may become `500`, `401/403/429`.

### `PATCH /api/v1/applications/:applicationId/withdraw`

Student-only; no body; ID expected UUID but not validated. Only `pending` or `reviewed` can transition to `withdrawn`. `200` `{success:true,msg:"withdrawn application successfully",data:undefined}` (JSON serialization omits `data` because service returns no value). Errors `404` missing/not owned, `409` terminal/current status or concurrent change, `401/403/429`.

## 7. People Search

### `GET /api/v1/people/search`

Requires bearer authentication; both `student` and `recruiter` roles are allowed. Query parameters: `q` required, trimmed, 2..100 characters; optional `role` (`student|recruiter`); `limit` integer1..50, default20; optional UUID `cursor`. Search matches `User.fullName` case-insensitively by substring, excludes the signed-in user and soft-deleted users, and sorts by `fullName` then UUID for stable pagination. It deliberately does not match email.

`200` response follows the current API envelope and connections pagination shape:

```json
{"success":true,"data":{"items":[{"id":"22222222-2222-4222-8222-222222222222","fullName":"Ahmed Adel","photoUrl":null,"role":"student","bio":"Computer science student","companyName":null,"companyLogoUrl":null,"connectionStatus":"PENDING_RECEIVED"}],"nextCursor":null,"hasMore":false}}
```

`connectionStatus` uses the existing connection state vocabulary: `NONE`, `PENDING_SENT`, `PENDING_RECEIVED`, `CONNECTED`. Connection state is fetched for the result page in one query; it does not call the single-user status endpoint for every result. Public results exclude email and internal fields. `companyName` and `companyLogoUrl` are nullable and only meaningful for recruiter profiles. The User model currently has no university, position, or headline columns, so those are not returned; `bio` is available.

Errors: `400` missing/too-short/too-long query, invalid role/limit, or cursor not matching the same active search; `401` missing/invalid token; `500` unexpected database failure. A cursor is a result user UUID from the previous page. `nextCursor:null` and `hasMore:false` means no next page. Query uses case-insensitive substring matching; a PostgreSQL `pg_trgm` GIN index is added by the new migration for active users.

## 8. Connections and follows

All endpoints require auth, both roles. UUID IDs; pagination `limit` default20 range1..50 and cursor UUID; response page includes `hasMore` and `nextCursor`.

### Connections

- `POST /api/v1/connections/requests` body `{ "receiverId":"uuid" }`; `receiverId` required UUID. `201` `{success:true,data:{id,requesterId,receiverId,status:"pending",createdAt}}`. Self `400`; missing target `404`; pending in either direction/already connected `409`; reverse-pending message instructs client to accept instead.
- `PATCH /api/v1/connections/requests/:id/accept` and `/reject`: no body, path UUID. `200` `{success:true,data:{id,status:"accepted"|"rejected"}}`. `403` wrong receiver; `404` missing request; `409` not pending/active pair conflict.
- `DELETE /api/v1/connections/requests/:id`: requester cancels pending only. `200` `{success:true,data:{cancelled:true}}`. `403` wrong requester; `404` absent; `409` no longer pending.
- `DELETE /api/v1/connections/:userId`: either side removes accepted connection. `200` `{success:true,data:{removed:true}}`. Self `400`; target/connection `404`.
- `GET /api/v1/connections`, `/requests/received`, `/requests/sent`: `200` `{success:true,data:{items:[{id,createdAt,user:{id,fullName,photoUrl,role}}],nextCursor:"uuid"|null,hasMore:boolean}}`. Minimal user fields only.
- `GET /api/v1/connections/status/:userId`: `200` `{success:true,data:{status:"NONE"|"PENDING_SENT"|"PENDING_RECEIVED"|"CONNECTED"}}`. Target missing `404`.
- `GET /api/v1/connections/count`: `200` `{success:true,data:{count:4}}`.

Other common errors: invalid UUID/query `400`, unauthenticated `401`, unexpected database failures `500`.

### Follow

- `POST /api/v1/follow/:userId`: no body. `200` `{success:true,data:{isFollowing:true}}`; repeat is idempotent. Self `400`; target `404`.
- `DELETE /api/v1/follow/:userId`: no body. `200` `{success:true,data:{isFollowing:false}}`; repeat/unfollow-not-following is idempotent; missing target `404`.
- `GET /api/v1/follow/status/:userId`: `200` `{success:true,data:{isFollowing:boolean,isFollowedBy:boolean}}`; missing target `404`.
- `GET /api/v1/follow/:userId/followers` and `/following`: pagination as above. `200` `{success:true,data:{items:[{id,createdAt,user:{id,fullName,photoUrl,role}}],nextCursor:"uuid"|null,hasMore:boolean,followersCount:number,followingCount:number}}`. Target missing `404`.

Connection acceptance/removal are transaction-wrapped. The DB pair uniqueness guard handles concurrent duplicate requests and is mapped to `409`. Connect does not imply follow.

## 8. Chat and messaging (REST)

All chat REST routes require auth and allow both roles. Chat IDs are 24-hex Mongo ObjectIds; participant user IDs are UUIDs. Messages can be read after a connection is removed, but new messages require an active accepted connection.

### `POST /api/v1/chat`

Strict JSON body `{ "userId":"uuid" }`. `200` `{success:true,data:{chat:{id:"...",otherUser:{id,fullName,role,photoUrl,companyName,companyLogoUrl,isOnline,lastSeen},lastMessage:null,lastMessageAt:null}}}`. Returns existing normalized pair chat or creates it. Errors `400` invalid/self ID, `403` not connected, `404` target missing, `401`, `500`.

### `GET /api/v1/chat`

Optional `limit` integer1..50, default30 (no cursor). `200` `{success:true,data:{chats:[{id,otherUser,lastMessage:{content,senderId,createdAt}|null,lastMessageAt,unreadCount}]}}`. Presence fields shown only for accepted contacts; deleted account becomes `{id,deleted:true}`. Errors `400` invalid query, `401`, `500`.

### `GET /api/v1/chat/:chatId`

Path Mongo ObjectId. `200` `{success:true,data:{chat:{id,otherUser,lastMessage,lastMessageAt,canSend:boolean}}}`. `canSend` false after removed connection or deleted user. Errors `400` invalid ID; `404` absent/nonparticipant (same response to prevent probing); `401`.

### `GET /api/v1/chat/:chatId/messages`

Query optional `limit` integer1..50, service default30; optional `cursor` string length1..200, opaque Base64URL. `200` `{success:true,data:{messages:[{id,chatId,senderId,content,clientMessageId,isRead,readAt,createdAt}],nextCursor:"..."|null}}`, newest first. Errors `400` malformed cursor/chat ID; `404` absent/nonparticipant; `401`.

### `POST /api/v1/chat/:chatId/messages`

Strict JSON `{ "content":"Hello", "clientMessageId":"client-generated-key" }`; content trimmed 1..2000, optional client ID trimmed1..64. `201` for newly persisted message; `200` on retry using same `(chat,sender,clientMessageId)`. Both `{success:true,data:{message:{id,chatId,senderId,content,clientMessageId,isRead,readAt,createdAt}}}`. Requires active accepted connection. Errors `400`, `403` not connected, `404` missing/nonparticipant chat, `401`, `500`. New message announces `message:new` through Socket.IO.

### `PATCH /api/v1/chat/:chatId/read`

No body. `200` `{success:true,data:{updated:number}}`; marks only unread messages from the other participant and emits `message:read` if count >0. Errors `400`, `404`, `401`.

## 10. Modules absent from REST route registration

No Notifications REST module/route is registered. People search is exposed at `GET /api/v1/people/search`; job search is implemented on `GET /api/v1/jobs?search=...`. OAuth providers, email OTP, Feed cleanup worker, and chat presence are implemented but are not separate REST route groups. Socket.IO chat and presence are documented separately.

## Verification sources and limitations

This audit inspected every `app.use`/route declaration under `src/modules`, route validators, controllers/services, Prisma schema, Mongoose Chat/Message/Post/Comment/Like models, auth/error/upload middleware, and the chat Postman collection plus existing HTTP/service/socket tests. The Chat Postman collection is Chat-specific, not a complete collection for all modules. Examples use generated/realistic values; dynamic URLs, tokens, and data are placeholders. Some path UUIDs are not validated in Job/Application/Profile routes and may produce `500` on malformed values as noted above.
