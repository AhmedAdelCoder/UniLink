# Connections and Follow API contract

All routes use the `/api/v1` prefix and require `Authorization: Bearer <JWT>`. UUIDs are used for user and request IDs. Paginated routes accept `limit` (default `20`, range `1..50`) and an optional UUID `cursor`; responses include `items`, `nextCursor`, and `hasMore`. Public user objects contain only `id`, `fullName`, `photoUrl`, and `role`.

Common errors use `{ "success": false, "message": "..." }`: `400` invalid input/self action, `401` missing or invalid JWT, `403` wrong actor, `404` missing user/request/connection, and `409` invalid state or duplicate connection request.

## Connections

| Method and path | Request | Success response |
| --- | --- | --- |
| `POST /connections/requests` | `{ "receiverId": "22222222-2222-4222-8222-222222222222" }` | `201` `{ "success": true, "data": { "id": "request-uuid", "requesterId": "11111111-1111-4111-8111-111111111111", "receiverId": "22222222-2222-4222-8222-222222222222", "status": "pending", "createdAt": "2026-12-14T12:00:00.000Z" } }` |
| `PATCH /connections/requests/:id/accept` | No body | `200` `{ "success": true, "data": { "id": "request-uuid", "status": "accepted" } }` |
| `PATCH /connections/requests/:id/reject` | No body | `200` `{ "success": true, "data": { "id": "request-uuid", "status": "rejected" } }` |
| `DELETE /connections/requests/:id` | No body | `200` `{ "success": true, "data": { "cancelled": true } }` |
| `DELETE /connections/:userId` | No body | `200` `{ "success": true, "data": { "removed": true } }` |
| `GET /connections?limit=20&cursor=<uuid>` | Query optional | `200` `{ "success": true, "data": { "items": [{ "id": "connection-uuid", "createdAt": "2026-12-14T12:00:00.000Z", "user": { "id": "22222222-2222-4222-8222-222222222222", "fullName": "Sam Lee", "photoUrl": null, "role": "student" } }], "nextCursor": null, "hasMore": false } }` |
| `GET /connections/requests/received?limit=20&cursor=<uuid>` | Query optional | Same page shape; `user` is the requester. |
| `GET /connections/requests/sent?limit=20&cursor=<uuid>` | Query optional | Same page shape; `user` is the receiver. |
| `GET /connections/status/:userId` | No body | `200` `{ "success": true, "data": { "status": "PENDING_SENT" } }`; values are `NONE`, `PENDING_SENT`, `PENDING_RECEIVED`, `CONNECTED`. |
| `GET /connections/count` | No body | `200` `{ "success": true, "data": { "count": 4 } }` |

## Follow

| Method and path | Request | Success response |
| --- | --- | --- |
| `POST /follow/:userId` | No body | `200` `{ "success": true, "data": { "isFollowing": true } }` (repeated calls are idempotent). |
| `DELETE /follow/:userId` | No body | `200` `{ "success": true, "data": { "isFollowing": false } }` (idempotent). |
| `GET /follow/:userId/followers?limit=20&cursor=<uuid>` | Query optional | `200` `{ "success": true, "data": { "items": [{ "id": "follow-uuid", "createdAt": "2026-12-14T12:00:00.000Z", "user": { "id": "11111111-1111-4111-8111-111111111111", "fullName": "Alex Kim", "photoUrl": null, "role": "student" } }], "nextCursor": null, "hasMore": false, "followersCount": 8, "followingCount": 5 } }` |
| `GET /follow/:userId/following?limit=20&cursor=<uuid>` | Query optional | Same page shape; `user` is a followed account. |
| `GET /follow/status/:userId` | No body | `200` `{ "success": true, "data": { "isFollowing": true, "isFollowedBy": false } }` |

Connection requests are allowed again immediately after rejection. A reverse pending request returns `409` with a message telling the client to accept the existing request. Connecting does not create a follow. Connection and follow operations are available regardless of user role.
