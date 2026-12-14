# UniLink Backend API Endpoint Summary

Source audited: `backend/src` route registration and current controllers. Base prefix is `/api/v1`. “Student / Recruiter” means either authenticated role. OAuth routes are anonymous; `role` is optional and required only when the provider creates a new local account. See [API_DOCUMENTATION.md](./API_DOCUMENTATION.md) for schemas, examples, status codes, and error details.

| Module | Method | Endpoint | Auth Required | Allowed Roles | Description |
|---|---|---|---|---|---|
| System | GET | `/api/v1/health` | No | Any | Health response |
| Authentication | POST | `/api/v1/auth/register` | No | Any | Create or restart unverified registration |
| Authentication | POST | `/api/v1/auth/verify_email` | No | Any | Verify email OTP |
| Authentication | POST | `/api/v1/auth/resend-otp` | No | Any | Resend OTP, privacy-preserving response |
| Authentication | POST | `/api/v1/auth/login` | No | Any | Email/password login |
| Authentication | POST | `/api/v1/auth/refresh` | No | Any | Issue new access token from refresh token |
| Authentication | POST | `/api/v1/auth/logout` | No | Any | Revoke refresh token |
| Authentication | POST | `/api/v1/auth/google` | No | Any | Google ID-token login |
| Authentication | POST | `/api/v1/auth/github` | No | Any | GitHub authorization-code login |
| Authentication | POST | `/api/v1/auth/forgot-password` | No | Any | Send reset OTP |
| Authentication | POST | `/api/v1/auth/reset-password` | No | Any | Verify OTP and reset password |
| Profiles | GET | `/api/v1/profile/me` | Yes | Student / Recruiter | Get own profile |
| Profiles | GET | `/api/v1/profile/:userId` | Yes | Student / Recruiter | Get role-specific public profile |
| Profiles | PATCH | `/api/v1/profile/me` | Yes | Student / Recruiter | Update role-specific profile fields |
| Profiles | PATCH | `/api/v1/profile/me/photo` | Yes | Student / Recruiter | Upload profile photo |
| Profiles | DELETE | `/api/v1/profile/me/photo` | Yes | Student / Recruiter | Delete profile photo |
| Profiles | PATCH | `/api/v1/profile/me/cv` | Yes | Student | Upload profile CV |
| Profiles | DELETE | `/api/v1/profile/me/cv` | Yes | Student | Delete profile CV |
| Profiles | PATCH | `/api/v1/profile/me/company-logo` | Yes | Recruiter | Upload company logo |
| Profiles | DELETE | `/api/v1/profile/me/company-logo` | Yes | Recruiter | Delete company logo |
| Feed | GET | `/api/v1/feed` | Yes | Student / Recruiter | Read paginated feed |
| Feed | POST | `/api/v1/feed` | Yes | Student / Recruiter | Create post |
| Feed | PATCH | `/api/v1/feed/:postId` | Yes | Student / Recruiter | Edit own post |
| Feed | DELETE | `/api/v1/feed/:postId` | Yes | Student / Recruiter | Delete own post |
| Feed | POST | `/api/v1/feed/:postId/like` | Yes | Student / Recruiter | Add default like |
| Feed | DELETE | `/api/v1/feed/:postId/like` | Yes | Student / Recruiter | Remove own post like |
| Feed | PUT | `/api/v1/feed/:postId/reaction` | Yes | Student / Recruiter | Set or change post reaction |
| Feed | DELETE | `/api/v1/feed/:postId/reaction` | Yes | Student / Recruiter | Remove post reaction |
| Feed | GET | `/api/v1/feed/:postId/reactions` | Yes | Student / Recruiter | List post reactors |
| Comments | POST | `/api/v1/feed/:postId/comments` | Yes | Student / Recruiter | Create comment or reply |
| Comments | GET | `/api/v1/feed/:postId/comments` | Yes | Student / Recruiter | List top-level comments with nested replies |
| Comments | PATCH | `/api/v1/feed/comments/:commentId` | Yes | Student / Recruiter | Edit own comment |
| Comments | DELETE | `/api/v1/feed/comments/:commentId` | Yes | Student / Recruiter | Delete comment; may leave placeholder |
| Comments | GET | `/api/v1/feed/comments/:commentId/replies` | Yes | Student / Recruiter | Page replies to a top-level comment |
| Comments | POST | `/api/v1/feed/comments/:commentId/like` | Yes | Student / Recruiter | Add default comment like |
| Comments | DELETE | `/api/v1/feed/comments/:commentId/like` | Yes | Student / Recruiter | Remove own comment like |
| Comments | PUT | `/api/v1/feed/comments/:commentId/reaction` | Yes | Student / Recruiter | Set or change comment reaction |
| Comments | DELETE | `/api/v1/feed/comments/:commentId/reaction` | Yes | Student / Recruiter | Remove comment reaction |
| Jobs | GET | `/api/v1/jobs` | Yes | Student | Search and page open jobs |
| Jobs | POST | `/api/v1/jobs` | Yes | Recruiter | Create job |
| Jobs | GET | `/api/v1/jobs/my-jobs` | Yes | Recruiter | List own jobs and application counts |
| Jobs | GET | `/api/v1/jobs/:jobId` | Yes | Student / Recruiter | Read job (visibility depends on owner/role) |
| Jobs | PATCH | `/api/v1/jobs/:jobId` | Yes | Recruiter | Update own job |
| Jobs | PATCH | `/api/v1/jobs/:jobId/status` | Yes | Recruiter | Transition own job status |
| Jobs | DELETE | `/api/v1/jobs/:jobId` | Yes | Recruiter | Delete own job |
| Applications | POST | `/api/v1/jobs/:jobId/applications` | Yes | Student | Apply with multipart CV |
| Applications | GET | `/api/v1/jobs/:jobId/applications` | Yes | Recruiter | List applicants for owned job |
| Applications | PATCH | `/api/v1/jobs/:jobId/applications/:applicationId/status` | Yes | Recruiter | Change application status |
| Applications | GET | `/api/v1/applications/my-applications` | Yes | Student | List own applications |
| Applications | GET | `/api/v1/applications/:applicationId` | Yes | Student | Read own application |
| Applications | PATCH | `/api/v1/applications/:applicationId/withdraw` | Yes | Student | Withdraw own pending/reviewed application |
| Chat | POST | `/api/v1/chat` | Yes | Student / Recruiter | Get or create chat with accepted connection |
| Chat | GET | `/api/v1/chat` | Yes | Student / Recruiter | List chats and unread counts |
| Chat | GET | `/api/v1/chat/:chatId` | Yes | Student / Recruiter | Chat detail and send permission |
| Chat | GET | `/api/v1/chat/:chatId/messages` | Yes | Student / Recruiter | Cursor-page chat messages |
| Chat | POST | `/api/v1/chat/:chatId/messages` | Yes | Student / Recruiter | Send message (supports retry key) |
| Chat | PATCH | `/api/v1/chat/:chatId/read` | Yes | Student / Recruiter | Mark incoming messages as read |
| People Search | GET | `/api/v1/people/search` | Yes | Student / Recruiter | Search active users and include connection state |
| Connections | POST | `/api/v1/connections/requests` | Yes | Student / Recruiter | Send connection request |
| Connections | PATCH | `/api/v1/connections/requests/:id/accept` | Yes | Student / Recruiter | Accept incoming request |
| Connections | PATCH | `/api/v1/connections/requests/:id/reject` | Yes | Student / Recruiter | Reject incoming request |
| Connections | DELETE | `/api/v1/connections/requests/:id` | Yes | Student / Recruiter | Cancel own pending request |
| Connections | DELETE | `/api/v1/connections/:userId` | Yes | Student / Recruiter | Remove accepted connection |
| Connections | GET | `/api/v1/connections` | Yes | Student / Recruiter | List accepted connections |
| Connections | GET | `/api/v1/connections/requests/received` | Yes | Student / Recruiter | List received pending requests |
| Connections | GET | `/api/v1/connections/requests/sent` | Yes | Student / Recruiter | List sent pending requests |
| Connections | GET | `/api/v1/connections/status/:userId` | Yes | Student / Recruiter | Read connection state |
| Connections | GET | `/api/v1/connections/count` | Yes | Student / Recruiter | Count accepted connections |
| Follow | POST | `/api/v1/follow/:userId` | Yes | Student / Recruiter | Follow user idempotently |
| Follow | DELETE | `/api/v1/follow/:userId` | Yes | Student / Recruiter | Unfollow user idempotently |
| Follow | GET | `/api/v1/follow/:userId/followers` | Yes | Student / Recruiter | List followers and counts |
| Follow | GET | `/api/v1/follow/:userId/following` | Yes | Student / Recruiter | List following and counts |
| Follow | GET | `/api/v1/follow/status/:userId` | Yes | Student / Recruiter | Read both follow directions |

**Total: 73 REST endpoints.** No Notifications endpoint is registered. People search is available at `/api/v1/people/search`; job search is implemented by `GET /api/v1/jobs?search=...`. Socket events are documented separately in [SOCKET_IO_DOCUMENTATION.md](./SOCKET_IO_DOCUMENTATION.md).
