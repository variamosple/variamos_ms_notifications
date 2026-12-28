# VariaMos Notifications Microservice

NestJS microservice to store and dispatch notifications in real-time (REST + WebSockets) for the VariaMos platform.

---

## Overview

```mermaid
graph TD
  Client[Frontend Client] -- WebSocket Connection --> WSGateway[NotificationGateway]
  Client -- HTTP Request --> Controller[NotificationController]
  MSAdmin[Other Microservice e.g. Admin] -- HTTP POST /notifications --> Controller
  Controller -- Calls --> UseCases[Use Cases]
  UseCases -- Persists --> DB[PostgreSQL Database]
  UseCases -- Triggers Real-Time Broadcast --> WSGateway
  WSGateway -- Emits notification event --> Client
```

---

## Configuration

Set these variables in your local `.env` file:

```env
PORT=3000
DATABASE_HOST=localhost
DATABASE_PORT=5432
DATABASE_USERNAME=variamos_user
DATABASE_PASSWORD=variamos_password
DATABASE_NAME=variamos_notifications
DATABASE_SSL=false
NOTIFICATION_INTERNAL_TOKEN=your-shared-secret-token
VARIAMOS_PUBLIC_KEY_PATH=/path/to/jwtRS256.key.pub
```

The service reads its database connection from these variables only: it has no built-in host or credentials. With `NODE_ENV=production` it refuses to start without the internal token, the public key path (`VARIAMOS_PUBLIC_KEY_PATH`) and the database host, user, password and name, and on a port that is not a whole number from 1 to 65535 or a schema that is not a safe SQL identifier. An empty port or schema takes its default (3000, 5432, `variamos_notifications`). The internal token is used as it is written. An internal token shorter than 32 characters (in production) or with spaces around it (anywhere: an HTTP header loses them, and every call of the admin would answer `401`) is only a warning for now: once the token is renewed in both services, `REFUSE_WEAK_INTERNAL_TOKEN` in `src/Infrastructure/Config/env.config.ts` turns to `true` and the service refuses to start on it in production. With `DATABASE_SSL=true`, the database certificate must be one Node trusts.

`DATABASE_MIGRATION_USERNAME` and `DATABASE_MIGRATION_PASSWORD` (optional, both or neither) name a second database account that applies the migrations at start-up, on the same host, database and schema; its connection is closed before the service answers. The account of the service then needs rights on the data only (`SELECT`, `INSERT`, `UPDATE`, `DELETE`), and the log says `migration(s) applied by the migration account`. Without them, the account of the service applies the migrations itself and must own the tables. With only one of the two, the service refuses to start.

`VARIAMOS_PUBLIC_KEY_PATH` is the file of the public key of `variamos_ms_admin`, the key of the session tokens (a relative path is read from the working directory). The service verifies with it the signed access tokens (RS256, bounded to 16 minutes max age with 30 s clock tolerance). It is read once, at start-up: the log says whether it is used. In production, a missing, unreadable, private or non-RSA key refuses to start the service; outside production it turns every access token away (`401`) until the service restarts, and the log names the reason, never the path. The internal token signs no access token: it only opens the internal send.

Outside production, the service does not migrate a remote database, nor the production database reached through a tunnel: the production database carries the setting `variamos.environment = 'production'`. `ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE=true` allows the migrations anyway. With `NODE_ENV=production` (the default of the image), the database must say what it is: without `variamos.environment`, the service stops with code 1 before migrating, and the variable does not change that. Set `'production'` on the production database only, another value on any other (`development` in the development kit, `test` on a throwaway database). At each start, the log says what the database declares, or, outside production, which host the service takes for a local one.

---

## Running it with the rest of the platform

The [development kit](https://github.com/variamosple/variamos_dev_kit) runs the whole platform locally with Docker, with a sanitized copy of the production database. Clone it next to this repository, then:

```bash
npm run kit       # build this repository and start the kit with it
npm run kit:stop  # stop the kit (its database is kept)
```

The service answers on `http://localhost:8090/variamos_ms_notifications/`. The kit is looked for next to this repository, or in `KIT_DIR`. `./kit build off <service>` in the kit goes back to the published image; `./kit doctor` checks the machine.

## HTTP REST API

All routes are prefixed with `/notifications`.

**User routes** (every route below except the internal send) take the access token that `variamos_ms_admin` issues to a signed-in user (`GET /v1/notifications/access-token`), in `Authorization: Bearer <token>`. The token is signed by the admin with its session key (RS256, audience `variamos_ms_notifications`, critical header `variamos_use: "notifications"`, so that a session token is never taken for one; ADR-0126). The former HS256 form, whose key was derived from the internal token, is refused. Without a valid token they answer `401`. They always act on the user of the token: no route takes a user id. A `recipientId` or `userId` that an older client still sends in the query is ignored, not refused. A notification of another user answers `404`, as one that does not exist.

**Rate limits** (`429` with `Retry-After`): 600 requests per minute per client address, counted before the access token is checked, refused requests included; then 120 per minute per user. The health check is not limited; the internal send keeps the per-address limit and skips only the per-user limit.

**Answers:** a notification has `id`, `templateKey`, `variables`, `metadata`, `isRead`, `readAt`, `createdAt` and `deletedAt`. Its recipient is always the user of the token: it is kept in the database but not answered. The `actorId` given to the send is kept in the database but never answered either: it is the account of an administrator.

### 1. Send a notification (internal call, `variamos_ms_admin` only)
*   **POST** `/`, on the Docker network: nginx refuses it from the Internet and removes the header.
*   **Headers:** `x-internal-token: <NOTIFICATION_INTERNAL_TOKEN>`
*   **Body (JSON):**
    ```json
    {
      "recipients": {
        "userIds": ["user-uuid-1", "user-uuid-2"]
      },
      "templateKey": "review_assigned",
      "variables": { "languageName": "French" },
      "metadata": { "tag": "linguistics" },
      "actorId": "user-uuid-actor",
      "eventId": "review-1234",
      "mandatory": false
    }
    ```
*   **Recipient Targeting Logic:**
    *   **Specific Users:** Pass an array of user ids in `recipients.userIds` (at most 5,000). The service deduplicates them.
    *   **By Role:** Not supported here. `recipients.roles` must be empty: the sender resolves roles into user ids first (the admin service does it for its broadcasts).
*   **Template:** `templateKey` must name a row of `notification_templates`. The migrations add the templates of the platform (`admin_alert`, `review_assigned`, `project_created`, `test_template`) when they are missing. The title and body shown to the user are rendered by the interface (`variamos-components`), from `templateKey` and `variables`.
*   **Send key (`eventId`, optional):** an id of your choice for this send, at most 128 characters. Send the same key again after a timeout or an error: a recipient who already received it gets nothing more, the others get it. Without a key, a repeated send is saved twice.
*   **Mandatory (`mandatory`, optional, default `false`):** delivered even to a recipient who muted this template, for security alerts.
*   **Response:** `201 Created` with `{ "created": 2 }`: how many notifications this call created. A recipient who muted the template (unless `mandatory`), or who already holds the notification of this `eventId`, is not counted. The notifications themselves are not returned: their size would grow with the number of recipients.

### Get notifications
*   **GET** `/`
*   **Query params:**
    *   `folder` (optional): `"inbox"` (default) or `"trash"`
    *   `page` (optional): default `1`
    *   `limit` (optional): default `10`

### Count notifications
*   **GET** `/counts`
*   **Response:** `200 OK` with `{ "unread": 25, "inbox": 35, "trash": 4 }`: the unread notifications of the inbox, the inbox and the trash of the user of the token. The bell of the drawer shows `unread`, whatever page is loaded.

### Mark a notification as read
*   **PATCH** `/:id/read`
*   **Response:** `200 OK` with the notification. Marking it again keeps the first `readAt`. `404` when the user of the token holds no notification with this id.

### Mark all as read
*   **PATCH** `/read-all`
*   **Response:** `204 No Content`

### Move a notification to the trash
*   **DELETE** `/:id`
*   **Response:** `204 No Content`. Moving it again keeps the first trash date. `404` when the user of the token holds no notification with this id.

### Restore a notification from the trash
*   **PATCH** `/:id/restore`
*   **Response:** `200 OK` with the notification, back in the inbox

### Empty trash
*   **DELETE** `/trash`
*   **Response:** `204 No Content`

Each of these changes is one SQL `UPDATE` of its own column, on the row of this id and of the user of the token: a mark and a move to the trash sent at the same time both stay, and a notification deleted in the meantime is not written again. A change of preferences writes only the fields sent, in one `INSERT … ON CONFLICT`.

The notifications kept in the trash for more than 30 days are deleted once a day, for every user (`TrashPurgeJob`, first run one minute after the start). A service whose start refused to write on its database (a remote database, or the production one reached from a workstation) runs neither the migrations nor this purge.

### Get preferences
*   **GET** `/preferences`

### Update preferences
*   **PATCH** `/preferences`
*   **Body (JSON):**
    ```json
    {
      "emailEnabled": true,
      "inAppEnabled": false,
      "mutedEventTypes": ["project_created"]
    }
    ```

---

## WebSockets

Clients connect using Socket.io to receive real-time notifications.

*   **URL:** `ws://localhost:3000`, on the namespace `/` or `/variamos_ms_notifications` (a notification is sent once on each).
*   **Handshake:** pass the access token issued by `variamos_ms_admin` in `auth.token`. The client joins the room of the user of the token; a `userId` sent by the client, in `auth` or in the query, is never read. Without a valid token the connection is refused, as above 10 open sockets for one account or 100 for one client address (both namespaces counted together). A client sends nothing but its handshake: a message above 16 kB closes the connection. When the token expires, the connection is closed, and socket.io connects again with a new token.
    ```javascript
    import { io } from "socket.io-client";
    const socket = io("http://localhost:3000", {
      auth: { token: accessToken },
      transports: ["websocket"],
    });
    ```
*   **Event:** listen to the `"notification"` event. Its message has six fields, as in [`notification-realtime.example.json`](src/Infrastructure/WebSockets/notification-realtime.example.json); `createdAt` arrives as an ISO text.
    ```javascript
    socket.on("notification", ({ id, templateKey, variables, metadata, isRead, createdAt }) => {
      console.log("Received notification:", templateKey, variables);
    });
    ```
*   **Contract:** the same example is kept in `variamos_components` (`lib/Context/notification-realtime.example.json`). The test of `NotificationGateway.send` checks that the service emits it, and the test of the library checks that it reads it. Change both copies together.

---

## Sending notifications from another service

Only `variamos_ms_admin` holds `NOTIFICATION_INTERNAL_TOKEN`. Do not add it to another service: today the same secret also derives the key of every user access token, so a service that holds it can read any inbox, listen to any user in real time and send a mandatory alert to every account (NOT-21, EV-152).

A service that needs to notify its users asks the admin service for a route that sends them, with the templates it may use: open an issue in `variamos_ms_admin`. The admin calls this service as in `src/Infrastructure/Notification/NotificationClient.ts` of that repository, with a timeout and without `mandatory` unless the notification is a security alert.

---

## Local Development

### 1. Database
Configure your database credentials in `.env`.
*Hint: Run Postgres in Docker with the default credentials matching the .env above:*

```bash
docker run --name variamos-postgres -e POSTGRES_USER=variamos_user -e POSTGRES_PASSWORD=variamos_password -e POSTGRES_DB=variamos_notifications -p 5432:5432 -d postgres
docker exec variamos-postgres psql -U variamos_user -d variamos_notifications -c "CREATE SCHEMA IF NOT EXISTS variamos_notifications"
```

The service keeps its tables in a schema of its own, `variamos_notifications` by default (`DATABASE_SCHEMA`), and never creates that schema: the infrastructure does (the server, the development kit, the end-to-end tests of the administration). In production its tables lived in the shared schema `variamos` until phase 1 of the move to one schema per service (EV-142), which moves them with `ALTER TABLE ... SET SCHEMA`: the migrations table moves with them, so the service finds its history in the new schema and replays nothing (`test/migrations.integration.spec.ts`).

The tables are created by versioned migrations (`src/Infrastructure/Persistence/TypeORM/Migrations/`), applied at start-up and recorded in `notifications_migrations`. If a migration fails, the service does not start. TypeORM `synchronize` is never used: to change the schema, add a migration and list it in `Migrations/index.ts`; `test/migrations.integration.spec.ts` fails if the migrations and the entities disagree.

### 2. Run the app
```bash
npm install
npm run start:dev
```

### 3. Tests
```bash
npm run test      # Unit tests
npm run test:e2e  # Integration & E2E (uses Docker Testcontainers)
npm run lint      # Biome formatting
```

Both suites run their files and tests in a random order (`sequence.shuffle`, EV-94). Each run draws a seed and prints it at the top, locally as in the CI log of the test step: `Running tests with seed "1765912345678"`. A test that fails in one order and passes in another counts on what another test left. Run that order again with its seed, find the state it reads, and repair it (a schema or a database of its own, a `beforeEach`, a mock reset). Do not run the suite again until it passes, and do not take the test out of the random order.

```bash
npm test -- --sequence.seed=1765912345678
npm run test:e2e -- --sequence.seed=1765912345678
```

The real e2e of `VariaMosAdmin` (its frontend and every service in Docker) runs in the `Real E2E` check of a pull request whose change reaches the image of the service: `src` outside the `*.spec.ts` tests, the dependencies, the `Dockerfile` or the build (`.github/workflows/e2e-real.yml`). It builds this pull request's commit; `variamos_ms_admin` comes from its branch of the same name when it exists, else from `main`. Every pull request to `main` gets the check: when no file of the image changes, the e2e is skipped and the check succeeds at once. To run it on any branch: `gh workflow run e2e.yml --repo variamosple/VariaMosAdmin -f notifications_ref=BRANCH`.
