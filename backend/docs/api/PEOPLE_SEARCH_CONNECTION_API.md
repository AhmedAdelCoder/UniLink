# UniLink People Search & Connections API

Developer handoff for the Flutter client. This document describes the REST routes currently registered by the backend. It covers People Search and connection requests/connections only; Follow routes are outside this handoff.

## Base URL and common request rules

The backend mounts these routes under `/api/v1`. Configure the host for the environment rather than hardcoding it:

```dart
const apiOrigin = String.fromEnvironment(
  'UNILINK_API_ORIGIN',
  defaultValue: 'http://10.0.2.2:5000', // Android emulator to local machine; replace per platform/environment
);
final dio = Dio(BaseOptions(
  baseUrl: '$apiOrigin/api/v1',
  headers: const {'Accept': 'application/json'},
  connectTimeout: const Duration(seconds: 15),
  receiveTimeout: const Duration(seconds: 20),
));
```

For every endpoint in this document:

- Authentication is required for both `student` and `recruiter` roles. The backend gets the user identity and role from the authenticated account.
- Send `Authorization: Bearer <accessToken>` and `Accept: application/json`.
- For JSON request bodies, send `Content-Type: application/json` (Dio sets this when `data` is a map).
- There are no multipart uploads in these endpoints.
- PostgreSQL user and connection IDs are UUID strings. Pass IDs returned by the backend; do not synthesize them.
- Successful responses use `{ "success": true, "data": ... }`. Business/auth errors use `{ "success": false, "message": "..." }`; validation errors may also include `errors`.
- The Dart examples below use `Map<String, dynamic>` response parsing. A production app can map these maps into typed models.

Set the token for each authenticated call (or use a Dio interceptor). For example:

```dart
Options authOptions(String accessToken) => Options(
  headers: {'Authorization': 'Bearer $accessToken'},
  contentType: Headers.jsonContentType,
);
```

## Connection status and search UI

The backend uses these exact values in both People Search results and the status endpoint:

| Backend value | Meaning | Suggested UI |
|---|---|---|
| `NONE` | No pending or accepted connection exists. Rejected/removed historical records also map to this state. | Show **Connect** |
| `PENDING_SENT` | The signed-in user sent the pending request. | Show **Pending** (optionally allow cancel) |
| `PENDING_RECEIVED` | The other user sent a pending request to the signed-in user. | Show **Accept** (optionally show Reject) |
| `CONNECTED` | The users have an accepted connection. | Show **Connected** (optionally allow remove) |

The illustrative names `NOT_CONNECTED`, `REQUEST_SENT`, and `REQUEST_RECEIVED` are **not** backend values. Translate UI labels from the table above; send the relevant connection request ID for accept/reject/cancel, not the target user ID.

## 1. Search people

- **Method / URL:** `GET /api/v1/people/search`
- **Authentication / roles:** Required; student and recruiter.
- **Headers:** `Authorization: Bearer <accessToken>`, `Accept: application/json`.
- **Path parameters:** None.
- **Query parameters:**

| Name | Type | Rules | Example |
|---|---|---|---|
| `q` | string | Required; trimmed, 2–100 characters. Case-insensitive substring match against full name only. | `ahm` |
| `role` | string | Optional: `student` or `recruiter`. | `student` |
| `limit` | integer | Optional, 1–50; defaults to 20. | `20` |
| `cursor` | UUID string | Optional; use `nextCursor` from the previous response. | `22222222-2222-4222-8222-222222222222` |

Email search is not implemented. Current user and soft-deleted users are excluded. Results sort by full name then ID. Public result fields do not include email. University, position, and a separate headline are not present in the current user model; available optional profile fields are `bio`, `companyName`, and `companyLogoUrl`.

**Successful response — `200`:**

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "22222222-2222-4222-8222-222222222222",
        "fullName": "Ahmed Adel",
        "photoUrl": "https://res.cloudinary.com/example/image/upload/profile.webp",
        "role": "student",
        "bio": "Computer science student",
        "companyName": null,
        "companyLogoUrl": null,
        "connectionStatus": "PENDING_RECEIVED"
      }
    ],
    "nextCursor": null,
    "hasMore": false
  }
}
```

**Statuses:** `400` invalid/missing query or cursor; `401` missing/invalid/expired token or inactive account; `500` unexpected server/database error.

**Error examples:**

```json
{"success":false,"message":"Validation error","errors":[{"origin":"string","code":"too_small","minimum":2,"inclusive":true,"path":["q"],"message":"Too small: expected string to have >=2 characters"}]}
```

```json
{"success":false,"message":"Invalid cursor"}
```

```json
{"success":false,"message":"Unauthorized"}
```

**Pagination:** Pass `data.nextCursor` as `cursor` to fetch the next page. The cursor is a result user's UUID and is checked against the same active search/filter. Stop when `hasMore` is false or `nextCursor` is null. Default limit is 20; maximum is 50.

**Dio example:**

```dart
Future<Map<String, dynamic>> searchPeople({
  required String accessToken,
  required String query,
  String? role,
  int limit = 20,
  String? cursor,
}) async {
  final response = await dio.get<Map<String, dynamic>>(
    '/people/search',
    queryParameters: {
      'q': query,
      if (role != null) 'role': role,
      'limit': limit,
      if (cursor != null) 'cursor': cursor,
    },
    options: authOptions(accessToken),
  );
  final data = response.data!['data'] as Map<String, dynamic>;
  final people = (data['items'] as List).cast<Map<String, dynamic>>();
  // Map each item into a Person model here; preserve connectionStatus exactly.
  return {'people': people, 'nextCursor': data['nextCursor'], 'hasMore': data['hasMore']};
}
```

## 2. Send connection request

- **Method / URL:** `POST /api/v1/connections/requests`
- **Authentication / roles:** Required; student and recruiter.
- **Headers:** Bearer access token, `Accept: application/json`, `Content-Type: application/json`.
- **Path / query parameters:** None.
- **Body:** `{ "receiverId": "<UUID>" }`; `receiverId` is required and must be a UUID. Do not send the requester's ID; it is read from the token.
- **Content-Type:** JSON.

**Success — `201`:**

```json
{"success":true,"data":{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","requesterId":"11111111-1111-4111-8111-111111111111","receiverId":"22222222-2222-4222-8222-222222222222","status":"pending","createdAt":"2026-12-14T12:30:00.000Z"}}
```

**Statuses/errors:** `400` self-request or invalid UUID; `401` unauthorized; `404` target user absent/inactive; `409` already connected, pending request exists, reverse request exists, or simultaneous duplicate; `500` unexpected error. Examples: `{"success":false,"message":"You cannot connect with yourself"}`, `{"success":false,"message":"This user already sent you a request; accept it instead"}`, `{"success":false,"message":"A connection request already exists"}`.

**Pagination:** Not applicable. Save returned `data.id` for managing this request.

**Dio example:**

```dart
Future<Map<String, dynamic>> sendConnectionRequest(String accessToken, String receiverId) async {
  final response = await dio.post<Map<String, dynamic>>(
    '/connections/requests',
    data: {'receiverId': receiverId},
    options: authOptions(accessToken),
  );
  return response.data!['data'] as Map<String, dynamic>; // includes request id and pending status
}
```

## 3. Accept a received request

- **Method / URL:** `PATCH /api/v1/connections/requests/{id}/accept`
- **Authentication / roles:** Required; student and recruiter. Only the request receiver may accept.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path parameter:** `id` — connection request UUID.
- **Query/body:** None. **Content-Type:** No body/content type required.

**Success — `200`:** `{"success":true,"data":{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","status":"accepted"}}`

**Statuses/errors:** `400` malformed UUID; `401` unauthorized; `403` caller is not receiver (`Only the receiver can respond`); `404` request absent (`Connection request not found`); `409` request no longer pending or active pair conflict; `500` unexpected error.

**Pagination:** Not applicable.

**Dio example:**

```dart
Future<Map<String, dynamic>> acceptConnectionRequest(String accessToken, String requestId) async {
  final response = await dio.patch<Map<String, dynamic>>(
    '/connections/requests/$requestId/accept', options: authOptions(accessToken));
  return response.data!['data'] as Map<String, dynamic>; // status == accepted
}
```

## 4. Reject a received request

- **Method / URL:** `PATCH /api/v1/connections/requests/{id}/reject`
- **Authentication / roles:** Required; student and recruiter. Only the request receiver may reject.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path parameter:** `id` — connection request UUID.
- **Query/body:** None. **Content-Type:** No body/content type required.

**Success — `200`:** `{"success":true,"data":{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","status":"rejected"}}`

**Statuses/errors:** `400` malformed UUID; `401` unauthorized; `403` caller is not receiver; `404` request absent; `409` request no longer pending; `500` unexpected error. Error envelope is `{ "success":false, "message":"..." }`.

**Pagination:** Not applicable.

**Dio example:**

```dart
Future<Map<String, dynamic>> rejectConnectionRequest(String accessToken, String requestId) async {
  final response = await dio.patch<Map<String, dynamic>>(
    '/connections/requests/$requestId/reject', options: authOptions(accessToken));
  return response.data!['data'] as Map<String, dynamic>; // status == rejected
}
```

## 5. Cancel a sent request

- **Method / URL:** `DELETE /api/v1/connections/requests/{id}`
- **Authentication / roles:** Required; student and recruiter. Only the original requester may cancel, and only while pending.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path parameter:** `id` — connection request UUID.
- **Query/body:** None. **Content-Type:** No body/content type required.

**Success — `200`:** `{"success":true,"data":{"cancelled":true}}`

**Statuses/errors:** `400` malformed UUID; `401` unauthorized; `403` caller is not requester (`Only the requester can cancel`); `404` request absent; `409` request is not pending or changed concurrently; `500` unexpected error.

**Pagination:** Not applicable.

**Dio example:**

```dart
Future<bool> cancelConnectionRequest(String accessToken, String requestId) async {
  final response = await dio.delete<Map<String, dynamic>>(
    '/connections/requests/$requestId', options: authOptions(accessToken));
  return (response.data!['data'] as Map<String, dynamic>)['cancelled'] as bool;
}
```

## 6. Get received requests

- **Method / URL:** `GET /api/v1/connections/requests/received`
- **Authentication / roles:** Required; student and recruiter.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path/body:** None.
- **Query:** Optional `limit` integer 1–50 (default 20), optional `cursor` UUID from prior `nextCursor`.
- **Content-Type:** No body.

**Success — `200`:** `items[].user` is the requester.

```json
{"success":true,"data":{"items":[{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","createdAt":"2026-12-14T12:30:00.000Z","user":{"id":"22222222-2222-4222-8222-222222222222","fullName":"Ahmed Adel","photoUrl":null,"role":"student"}}],"nextCursor":null,"hasMore":false}}
```

**Statuses/errors:** `400` invalid limit/cursor; `401` unauthorized; `500` unexpected error. Invalid UUID cursor returns `{ "success":false, "message":"Invalid cursor" }`.

**Pagination:** Descending by creation time then ID. Pass returned `nextCursor` as cursor; stop when `hasMore` false. A connection request record ID is the cursor.

**Dio example:**

```dart
Future<Map<String, dynamic>> getReceivedRequests(String accessToken, {int limit = 20, String? cursor}) async {
  final response = await dio.get<Map<String, dynamic>>(
    '/connections/requests/received',
    queryParameters: {'limit': limit, if (cursor != null) 'cursor': cursor},
    options: authOptions(accessToken));
  final data = response.data!['data'] as Map<String, dynamic>;
  final items = (data['items'] as List).cast<Map<String, dynamic>>();
  return {'items': items, 'nextCursor': data['nextCursor'], 'hasMore': data['hasMore']};
}
```

## 7. Get sent requests

- **Method / URL:** `GET /api/v1/connections/requests/sent`
- **Authentication / roles:** Required; student and recruiter.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path/body:** None.
- **Query:** Optional `limit` integer 1–50 (default 20), optional `cursor` UUID from prior `nextCursor`.
- **Content-Type:** No body.

**Success — `200`:** `items[].user` is the recipient.

```json
{"success":true,"data":{"items":[{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","createdAt":"2026-12-14T12:30:00.000Z","user":{"id":"33333333-3333-4333-8333-333333333333","fullName":"Sara Noor","photoUrl":"https://example.com/sara.webp","role":"recruiter"}}],"nextCursor":null,"hasMore":false}}
```

**Statuses/errors:** `400` invalid limit/cursor; `401` unauthorized; `500` unexpected error. Invalid UUID cursor returns `{ "success":false, "message":"Invalid cursor" }`.

**Pagination:** Same cursor behavior as received requests; items are ordered newest first.

**Dio example:**

```dart
Future<Map<String, dynamic>> getSentRequests(String accessToken, {int limit = 20, String? cursor}) async {
  final response = await dio.get<Map<String, dynamic>>(
    '/connections/requests/sent',
    queryParameters: {'limit': limit, if (cursor != null) 'cursor': cursor},
    options: authOptions(accessToken));
  final data = response.data!['data'] as Map<String, dynamic>;
  return {'items': (data['items'] as List).cast<Map<String, dynamic>>(),
    'nextCursor': data['nextCursor'], 'hasMore': data['hasMore']};
}
```

## 8. Get current connections

- **Method / URL:** `GET /api/v1/connections`
- **Authentication / roles:** Required; student and recruiter.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path/body:** None.
- **Query:** Optional `limit` integer 1–50 (default 20), optional UUID `cursor`.
- **Content-Type:** No body.

**Success — `200`:** `items[].user` is the other user in the accepted connection.

```json
{"success":true,"data":{"items":[{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","createdAt":"2026-12-14T12:30:00.000Z","user":{"id":"22222222-2222-4222-8222-222222222222","fullName":"Ahmed Adel","photoUrl":null,"role":"student"}}],"nextCursor":null,"hasMore":false}}
```

**Statuses/errors:** `400` invalid limit/cursor; `401` unauthorized; `500` unexpected error. Invalid UUID cursor returns `{ "success":false, "message":"Invalid cursor" }`.

**Pagination:** Newest first using created time and ID tie-breaker. Use `nextCursor` until `hasMore` is false.

**Dio example:**

```dart
Future<Map<String, dynamic>> getConnections(String accessToken, {int limit = 20, String? cursor}) async {
  final response = await dio.get<Map<String, dynamic>>(
    '/connections', queryParameters: {'limit': limit, if (cursor != null) 'cursor': cursor},
    options: authOptions(accessToken));
  final data = response.data!['data'] as Map<String, dynamic>;
  return {'items': (data['items'] as List).cast<Map<String, dynamic>>(),
    'nextCursor': data['nextCursor'], 'hasMore': data['hasMore']};
}
```

## 9. Remove an existing connection

- **Method / URL:** `DELETE /api/v1/connections/{userId}`
- **Authentication / roles:** Required; student and recruiter. Either connected party may remove it.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path parameter:** `userId` — UUID of the other connected user.
- **Query/body:** None. **Content-Type:** No body/content type required.

**Success — `200`:** `{"success":true,"data":{"removed":true}}`

**Statuses/errors:** `400` malformed UUID or self-removal; `401` unauthorized; `404` target user absent/inactive or accepted connection absent; `500` unexpected error. Examples: `{"success":false,"message":"You cannot connect with yourself"}`, `{"success":false,"message":"Connection not found"}`.

**Pagination:** Not applicable.

**Dio example:**

```dart
Future<bool> removeConnection(String accessToken, String otherUserId) async {
  final response = await dio.delete<Map<String, dynamic>>(
    '/connections/$otherUserId', options: authOptions(accessToken));
  return (response.data!['data'] as Map<String, dynamic>)['removed'] as bool;
}
```

## 10. Get connection status

- **Method / URL:** `GET /api/v1/connections/status/{userId}`
- **Authentication / roles:** Required; student and recruiter.
- **Headers:** Bearer access token, `Accept: application/json`.
- **Path parameter:** `userId` — UUID of the other user.
- **Query/body:** None. **Content-Type:** No body.

**Success — `200`:** `{"success":true,"data":{"status":"PENDING_SENT"}}`

The `status` value is one of `NONE`, `PENDING_SENT`, `PENDING_RECEIVED`, or `CONNECTED` (see mapping above). Asking about the signed-in user's own ID returns `NONE` if that account exists.

**Statuses/errors:** `400` malformed UUID; `401` unauthorized; `404` target user absent/inactive; `500` unexpected error. Error example: `{"success":false,"message":"User not found"}`.

**Pagination:** Not applicable.

**Dio example:**

```dart
Future<String> getConnectionStatus(String accessToken, String otherUserId) async {
  final response = await dio.get<Map<String, dynamic>>(
    '/connections/status/$otherUserId', options: authOptions(accessToken));
  final data = response.data!['data'] as Map<String, dynamic>;
  return data['status'] as String; // map using the four backend values above
}
```

## Flutter loading, success, and error handling

Use the same async-state pattern around each endpoint function above. A typical Flutter `ChangeNotifier`-style method is:

```dart
bool isLoading = false;
String? errorMessage;
List<Map<String, dynamic>> people = [];

Future<void> loadPeople(String accessToken, String query) async {
  isLoading = true; errorMessage = null; notifyListeners();
  try {
    final page = await searchPeople(accessToken: accessToken, query: query);
    people = (page['people'] as List).cast<Map<String, dynamic>>();
  } on DioException catch (e) {
    final body = e.response?.data;
    errorMessage = body is Map<String, dynamic>
        ? (body['message'] as String? ?? 'Request failed (${e.response?.statusCode ?? 'network'})')
        : 'Could not reach UniLink. Check your connection and try again.';
  } catch (_) {
    errorMessage = 'Could not process the server response.';
  } finally {
    isLoading = false; notifyListeners();
  }
}
```

When the response is successful, use its `data` value; list routes return `data.items`, `data.nextCursor`, and `data.hasMore`. For connection errors, branch on HTTP status and show the server's `message` when present. A `401` should trigger the app's existing refresh-token flow or sign-in flow; a `403` means the caller lacks the required ownership (for example, trying to accept someone else's request); `404` means the target/request is unavailable; `409` is a state conflict and should refresh relationship state before offering another action. Validation `400` responses may include an `errors` array with Zod issue details.

### Response and input conventions

- JSON property names are camelCase (`fullName`, `photoUrl`, `connectionStatus`, `nextCursor`).
- Roles are lowercase: `student`, `recruiter`.
- Request state in the connection records is lowercase (`pending`, `accepted`, `rejected`), while the **relationship state** uses the uppercase four-value mapping above.
- `photoUrl`, `bio`, `companyName`, and `companyLogoUrl` may be `null` in search cards. The connection list's minimal user has nullable `photoUrl`.
- IDs and cursors are UUID strings. Timestamps are ISO-8601 UTC strings.
- The client provides only query/body fields documented here. The authenticated user ID, request status, connection row ID (for new records), and timestamps are created/derived by the backend.
- Search can return current user account roles only. No email, university, recruiter position, or separate headline is returned by the current implementation.

## Endpoint checklist (implemented)

| Feature | Method | Full URL |
|---|---|---|
| People search | GET | `/api/v1/people/search` |
| Send request | POST | `/api/v1/connections/requests` |
| Accept request | PATCH | `/api/v1/connections/requests/{id}/accept` |
| Reject request | PATCH | `/api/v1/connections/requests/{id}/reject` |
| Cancel sent request | DELETE | `/api/v1/connections/requests/{id}` |
| Received requests | GET | `/api/v1/connections/requests/received` |
| Sent requests | GET | `/api/v1/connections/requests/sent` |
| Current connections | GET | `/api/v1/connections` |
| Remove connection | DELETE | `/api/v1/connections/{userId}` |
| Connection status | GET | `/api/v1/connections/status/{userId}` |

All ten requested endpoints are implemented; none in this list is marked NOT IMPLEMENTED.
