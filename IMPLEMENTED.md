# SyncHub Real-Time WebSocket Implementation Guide (`Socket.IO`)

This document explains **every single file created and modified** to add real-time WebSockets (using **Socket.IO**) to your existing SyncHub REST API backend. It is written so you can read it side-by-side with the source code and understand **what** changed, **why** it was needed, **how** it works, and **what security checks** protect your users.

---

## 1. High-Level Architecture (Hybrid REST + Socket.IO)

Your existing Express REST APIs (`/api/auth`, `/api/tasks`, `/api/friends`, `/api/shared-tasks`) already handle validation, database persistence, pagination, and HTTP status codes cleanly. Rather than rewriting your APIs to work only over WebSockets, SyncHub uses a **Hybrid Architecture**:

1. **Express REST APIs remain the single source of truth** for creating, reading, updating, and deleting data in MongoDB.
2. **Socket.IO acts as the real-time push layer** attached to the exact same Node.js HTTP server and port.
3. **After** a REST controller successfully saves a change to MongoDB, it calls a lightweight helper (`emitToUser`, `emitToUsers`, `emitToTask`) to push the update instantly to the relevant users' connected devices.

```text
+-------------------------------------------------------------------------+
|                        Client (Browser / Mobile)                        |
|  - HTTP REST Requests (Axios/Fetch + httpOnly cookie or Bearer JWT)     |
|  - Socket.IO Client (withCredentials: true or auth: { token })          |
+--------------------+---------------------------------+------------------+
                     |                                 |
          HTTP Requests (CRUD)              WebSocket / Long-Polling
                     |                                 |
                     v                                 v
+-------------------------------------------------------------------------+
|                   Node.js http.Server (Port 5000 / PORT)                |
|                                                                         |
|  +-------------------------------+   +-------------------------------+  |
|  |       Express 5 App           |   |      Socket.IO Server (/)     |  |
|  |  - helmet, cors, cookieParser |   |  - CORS (credentials: true)   |  |
|  |  - verifyToken (JWT + User)   |   |  - socketAuthMiddleware       |  |
|  |  - /api/auth                  |   |    (cookie / auth / Bearer)   |  |
|  |  - /api/tasks                 |   |  - Rooms:                     |  |
|  |  - /api/friends               |   |    * user:<userId>            |  |
|  |  - /api/shared-tasks          |   |    * task:<taskId>            |  |
|  +---------------+---------------+   +---------------+---------------+  |
|                  |                                   ^                  |
|                  |  After MongoDB write succeeds     |                  |
|                  +---> [ src/socket/socket.instance.js ]                |
|                  |     (emitToUser / emitToTask / evict)                |
|                  |                                   ^                  |
|  +---------------v---------------+                   |                  |
|  |  task.scheduler.js (Cron)     |-------------------+                  |
|  +---------------+---------------+   (online task:reminder push)        |
|                  |                                                      |
+------------------|------------------------------------------------------+
                   v
      +-------------------------+
      |   MongoDB (Mongoose)    |
      | User, Task, SharedTask, |
      | friendRequest           |
      +-------------------------+
```

### Why This Architecture Was Chosen (vs. Alternatives)
- **Why not move all CRUD to Socket.IO events?** Moving `createTask`, `shareTask`, or `sendFriendRequest` into socket events would duplicate validation, lose HTTP status codes (`400`, `401`, `403`, `404`, `409`), and break existing REST clients. Keeping REST for writes + Socket.IO for pushes preserves 100% backward compatibility.
- **Why use only the default `/` namespace?** SyncHub's features (tasks, friends, shared tasks, presence) are all used by the same authenticated users and interact closely (e.g., deleting a task affects shared collaborators; accepting a friend request enables presence). Using **rooms** inside `/` avoids forcing clients to open and manage multiple separate namespace connections.

---

## 2. New Files Created (`src/socket/`)

### 2.1 `src/socket/socket.instance.js`
- **What was implemented:** A small singleton module that stores the initialized `io` instance (`setIO`, `getIO`) and exposes safe helper functions: `emitToUser`, `emitToUsers`, `emitToTask`, `evictUserFromTask`, and `evictAllFromTask`.
- **Why it was required:** Your controllers (`task.controller.js`, `friend.controller.js`, `shared.task.controller.js`) need to emit Socket.IO events, but importing `src/server.js` inside controllers would create a **circular dependency** and crash when running in test mode (`NODE_ENV=test`, where `startServer()` is not called).
- **How it works:** When `initSocket(httpServer)` runs at startup, it calls `setIO(io)`. When any controller calls `emitToUser(userId, event, payload)`, it checks if `ioInstance` exists (no-oping safely if not) and wraps the emit in a `try/catch` so a socket error can never break an HTTP response.
- **Security/Correctness:** `emitToUsers` deduplicates user IDs using a `Set`, preventing duplicate notifications when the same user ID appears twice.

### 2.2 `src/socket/socket.auth.js`
- **What was implemented:** `socketAuthMiddleware`, `extractSocketToken`, and a lightweight `parseCookies` helper.
- **Why it was required:** Socket.IO connections bypass Express routes, so Express's `verifyToken` middleware does not automatically protect WebSocket handshakes. Without `socketAuthMiddleware`, anyone could connect and join rooms.
- **How it works:**
  1. `extractSocketToken(socket)` checks three places in order:
     - `socket.handshake.auth?.token` (for clients passing the JWT returned in login JSON)
     - `socket.handshake.headers?.cookie` for the `token` cookie (crucial because `sendTokenResponse` in `auth.controller.js` sets an **`httpOnly` cookie**, which browser JavaScript cannot read with `document.cookie`, so the browser sends it automatically on the handshake!)
     - `socket.handshake.headers?.authorization` (`Bearer <token>`)
  2. It calls `verifyJwtAndLoadUser(token)` (reused from `src/middlewares/auth.middleware.js`) to verify the JWT signature and confirm the user still exists in MongoDB.
  3. On success, it attaches `socket.user` and `socket.userId = user._id.toString()`. On failure, it calls `next(new Error("UNAUTHORIZED: ..."))`, rejecting the connection before `"connection"` ever fires.
- **Why `parseCookies` instead of adding a new npm package?** Parsing a `Cookie` header takes ~15 lines of standard JavaScript, avoiding unnecessary dependencies.

### 2.3 `src/socket/socket.handlers.js`
- **What was implemented:** `registerSocketHandlers(io, socket)`, `canAccessTask(userId, taskId)`, and `socketAsyncHandler`.
- **Why it was required:** Handles room memberships, client-initiated events, and acknowledgements securely.
- **How it works:**
  - **Personal Room (`user:<userId>`):** Every authenticated socket automatically joins `user:${socket.userId}` on connect. This enables private messaging and multi-tab sync.
  - **Task Rooms (`task:<taskId>`):** Clients can emit `task:join` with `{ taskId }` and a callback when opening a task detail page.
    - **Validation & Authorization:** Validates `mongoose.Types.ObjectId.isValid(taskId)` and checks `canAccessTask(userId, taskId)` (verifying in MongoDB that the user is either `Task.owner_id` or a `SharedTask.collaborator`). Unauthorized users receive `{ ok: false, message: "Not authorized to join this task room" }` and are never added to the room.
  - **Error Safety:** `socketAsyncHandler` wraps async listeners in `try/catch` (just like `asyncHandler` in `error.middleware.js`) so database errors cannot crash the Node server.

### 2.4 `src/socket/index.js`
- **What was implemented:** `initSocket(httpServer)` and `parseAllowedOrigins()`.
- **Why it was required:** Centralizes Socket.IO server creation, CORS configuration, connection state recovery, and middleware attachment.
- **How it works:**
  - Parses `process.env.CLIENT_ORIGINS` (supporting single or comma-separated origins) with `credentials: true` so browser `httpOnly` cookies work during the handshake.
  - Enables `connectionStateRecovery` (2-minute window) with `skipMiddlewares: false` so even recovered connections still pass through JWT security checks.
  - Attaches `socketAuthMiddleware`, registers `registerSocketHandlers` on `"connection"`, logs engine-level errors, and calls `setIO(io)`.

---

## 3. Changes Made to Existing Files (Line-by-Line Explanation)

No models (`user.model.js`, `task.model.js`, `friend.request.model.js`, `shared.task.model.js`), no routes (`auth.route.js`, `task.route.js`, `friend.route.js`, `shared.task.routes.js`), and no REST API business logic or response formats were altered.

### 3.1 `package.json`
- **Change:** Added `"socket.io"` to `dependencies` via `npm install socket.io`.
- **Why:** Required to run the Socket.IO server. No other packages were added.

### 3.2 `src/middlewares/auth.middleware.js`
- **What changed:**
  - Extracted lines 16–22 into `verifyJwtAndLoadUser(token)` (which runs `jwt.verify` and `User.findById(decoded.id).select("_id name email role").lean()`).
  - Updated `verifyToken` to call `await verifyJwtAndLoadUser(token)`.
  - Attached `verifyToken.verifyJwtAndLoadUser = verifyJwtAndLoadUser` while keeping `module.exports = verifyToken`.
- **Why:** Both Express and Socket.IO need the exact same JWT + deleted-user check. Attaching it as a property on `verifyToken` keeps `require("../middlewares/auth.middleware")` working with zero changes in all 4 route files.

### 3.3 `src/server.js`
- **What changed:**
  - Line 2: Added `const http = require("http");`.
  - Line 15: Added `const { initSocket } = require("./socket");`.
  - Lines 56–60: Replaced `server = app.listen(port, ...)` with:
    ```js
    server = http.createServer(app);
    initSocket(server);
    server.listen(port, () => { ... });
    ```
- **Why:** Express's `app.listen()` creates an internal `http.Server` behind the scenes. Explicitly creating `http.createServer(app)` lets Express and Socket.IO share the **same HTTP server and port**.

### 3.4 `src/controllers/task.controller.js`
- **What changed:**
  - Imported `{ emitToUser, emitToUsers, emitToTask, evictAllFromTask }` from `../socket/socket.instance`.
  - `createTask`: Emits `task:created` to `user:<ownerId>` for multi-tab sync.
  - `updatetask`: Queries `SharedTask.find({ task_id: id }).select("collaborator").lean()` after updating the task, then emits `task:updated` to the owner (`user:<ownerId>`), all collaborators (`user:<collaboratorId>`), and `task:<id>`.
  - `deleteTask`: Queries `SharedTask` collaborators **before** `SharedTask.deleteMany({ task_id: id })`, emits `task:deleted` (`{ taskId: id }`) to the owner and all collaborators, and calls `evictAllFromTask(id)` to kick all sockets out of the deleted task's room.
- **Why:** Previously, when an owner edited or deleted a task, collaborators who had that task shared with them wouldn't see changes until refreshing.

### 3.5 `src/controllers/friend.controller.js`
- **What changed:**
  - Imported `{ emitToUser }` from `../socket/socket.instance`.
  - `sendFriendRequest`: Emits `friend:request:received` to `recipient._id` and `friend:request:sent` to `req.user._id` in **both** code paths (re-sending a previously `"rejected"` request and creating a new request).
  - `acceptFriendRequest`: Emits `friend:request:accepted` to both `request.requester` and `req.user._id`.
  - `rejectFriendRequest`: Emits `friend:request:rejected` to both `request.requester` and `req.user._id`.
  - `cancelFriendRequest`: Emits `friend:request:cancelled` to both `isRequestPending.recipient` and `req.user._id`.
  - `deleteFriend`: Emits `friend:removed` to both `friendId` and `req.user._id`.
- **Why:** Friend requests and removals now appear/disappear instantly in both users' UIs without polling.

### 3.6 `src/controllers/shared.task.controller.js`
- **What changed:**
  - Imported `{ emitToUser, emitToUsers, emitToTask, evictUserFromTask }` from `../socket/socket.instance`.
  - `shareTask`: Emits `shared-task:assigned` (`{ items: populatedSharedTasks }`) to `collaborator` and `req.user._id`.
  - `updateSharedTaskStatus`: Emits `shared-task:status-updated` (`{ sharedTask }`) to both `sharedTask.shared_by._id` and `sharedTask.collaborator._id`, plus `task:<taskId>`.
  - `removeSharedTask`: Emits `shared-task:removed` (`{ sharedTaskId, taskId }`) to both `sharedTask.collaborator` and `req.user._id`, and calls `evictUserFromTask(sharedTask.collaborator, sharedTask.task_id)` so the removed collaborator immediately stops receiving updates for that task.
- **Why:** Enables live collaboration status updates and immediate access revocation when a task is unshared.

### 3.7 `src/services/task.scheduler.js`
- **What changed:**
  - Imported `{ emitToUser }` from `../socket/socket.instance`.
  - Inside `sendEmail(task, type)`, emits `task:reminder` (`{ type, task }`) to `task.owner_id._id` alongside sending the email.
- **Why:** If the task owner is online at midnight when the cron runs, they get an instant in-app reminder in addition to the email.

---

## 4. Practical Event Flow Examples in SyncHub

### Example 1: User A Shares a Task with User B
1. User A clicks **Share** in the frontend → sends `POST /api/shared-tasks` with `{ task_id, collaborator: userBId }`.
2. `shareTask` verifies User A and User B are accepted friends, creates the `SharedTask` document in MongoDB, and populates it.
3. `shareTask` calls `emitToUser(userBId, "shared-task:assigned", { items: populatedSharedTasks })`.
4. Socket.IO delivers `shared-task:assigned` to every socket in room `user:<userBId>` (User B's laptop and phone).
5. Later, User B clicks **In Progress** → sends `PATCH /api/shared-tasks/:id/status`.
6. `updateSharedTaskStatus` updates MongoDB and emits `shared-task:status-updated` to both `user:<userAId>` and `user:<userBId>` (plus `task:<taskId>`). User A sees the status change live.

### Example 2: Unauthorized User Tries to Join a Task Room
1. User C (not the owner and not a collaborator) tries `socket.emit("task:join", { taskId: "..." }, (res) => ...)`.
2. `socket.handlers.js` validates the ObjectId and queries `Task.exists` + `SharedTask.exists`.
3. Both return `null`. The server responds `{ ok: false, message: "Not authorized to join this task room" }` and **never** calls `socket.join(...)`.

---

## 5. Complete Event Reference

### Server → Client Events (Listen with `socket.on(...)`)
| Event Name | Delivered To | Payload | Triggered By |
|---|---|---|---|
| `task:created` | `user:<ownerId>` | `{ task }` | `POST /api/tasks/create` |
| `task:updated` | `user:<ownerId>`, `user:<collaboratorId>`, `task:<taskId>` | `{ task }` | `PATCH /api/tasks/:id` |
| `task:deleted` | `user:<ownerId>`, `user:<collaboratorId>` | `{ taskId }` | `DELETE /api/tasks/:id` |
| `task:reminder` | `user:<ownerId>` | `{ type, task }` | Daily cron (`task.scheduler.js`) |
| `friend:request:received` | `user:<recipientId>` | `{ request, requester }` | `POST /api/friends/request` |
| `friend:request:sent` | `user:<requesterId>` | `{ request }` | `POST /api/friends/request` |
| `friend:request:accepted` | `user:<requesterId>`, `user:<recipientId>` | `{ request, acceptedBy? }` | `PATCH /api/friends/:requestId/accept` |
| `friend:request:rejected` | `user:<requesterId>`, `user:<recipientId>` | `{ requestId }` | `PATCH /api/friends/:requestId/reject` |
| `friend:request:cancelled` | `user:<recipientId>`, `user:<requesterId>` | `{ requestId }` | `DELETE /api/friends/requests/:requestId` |
| `friend:removed` | `user:<friendId>`, `user:<userId>` | `{ friendId }` | `DELETE /api/friends/:friendId` |
| `shared-task:assigned` | `user:<collaboratorId>`, `user:<sharerId>` | `{ items }` | `POST /api/shared-tasks` |
| `shared-task:status-updated` | `user:<sharedById>`, `user:<collaboratorId>`, `task:<taskId>` | `{ sharedTask }` | `PATCH /api/shared-tasks/:id/status` |
| `shared-task:removed` | `user:<collaboratorId>`, `user:<sharerId>` | `{ sharedTaskId, taskId }` | `DELETE /api/shared-tasks/:id` |

### Client → Server Events (Emit with `socket.emit(..., callback)`)
| Event Name | Payload | Acknowledgement Response |
|---|---|---|
| `task:join` | `{ taskId }` | `{ ok: true, taskId }` or `{ ok: false, message }` |
| `task:leave` | `{ taskId }` | `{ ok: true, taskId }` or `{ ok: false, message }` |

---

## 6. Frontend Connection Example

```javascript
import { io } from "socket.io-client";

// Option A: Browser using httpOnly cookie from /api/auth/login
const socket = io("http://localhost:5000", {
  withCredentials: true,
});

// Option B: Client using the JWT returned in login JSON response
// const socket = io("http://localhost:5000", {
//   auth: { token: userJwtToken },
// });

socket.on("connect", () => {
  // If connection state was not recovered after a long disconnect, refetch REST data
  if (!socket.recovered) {
    // refetch tasks, shared tasks, and friend requests
  }
});

socket.on("friend:request:received", ({ request, requester }) => {
  console.log("New friend request from:", requester.name);
});

// Disconnect cleanly on logout
// await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
// socket.disconnect();
```
