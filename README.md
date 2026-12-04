# Care Project

Cure's NestJS API uses Prisma, MySQL, Meilisearch, and Redis. The local environment seeds synthetic accounts and a searchable doctor directory.

## Repository layout

| Location | Contents |
| --- | --- |
| `apps/api/src` | NestJS feature modules and the Prisma runtime service |
| `apps/api/prisma` | Database schema, migrations, and development seed |
| `apps/api/test` | API integration tests |
| `apps/web` | Next.js routes, components, and web build configuration |
| Repository root | npm workspaces and lockfile, Docker Compose, local setup, and CI |

Install dependencies and run the documented commands from the repository root.

## Start locally

Install Node.js 22.13 or newer in the Node 22 line, and start Docker Desktop or Docker Engine with Compose v2. From the repository root:

```sh
npm ci
npm run dev:setup
npm run start:dev
```

`dev:setup` copies `.env.example` to `.env` on the first run, starts the local MySQL, Meilisearch, and Redis services, generates Prisma Client, applies existing migrations, and upserts the demo fixtures. It preserves existing `.env` settings and can be rerun. Earlier migrations use mixed-case MySQL table names, so the Compose server initializes its data directory with case-insensitive table names.

On subsequent runs, start Docker and run `docker compose up -d --wait`
before starting the API and web servers. An unavailable Redis can cause auth
requests to return HTTP 503. Check `/api/v1/ready` if sign-in fails after a restart.

- API at `http://localhost:3000/api/v1`
- Swagger at `http://localhost:3000/api/v1/docs`
- MySQL on `127.0.0.1:33306`, Meilisearch on `127.0.0.1:37700`, and Redis on `127.0.0.1:36379`
- Liveness at `/api/v1/health` and database readiness at `/api/v1/ready`

To use an existing MySQL database, set `DATABASE_URL` in the root `.env`, start
search with `docker compose up -d --wait meilisearch`, and run the following commands
before starting the API and after pulling changes with new migrations.

```sh
npm run db:migrate
npm run prisma:generate
npm run start:dev
```

`dev:setup` and the integration tests target the isolated Compose database. If `.env` predates Redis, add `REDIS_URL=redis://127.0.0.1:36379` or use that value for the test process.
Use a distinct `MEILI_SEARCH_INDEX` for each MySQL database on the same
Meilisearch server. After switching an existing environment to another
database or restoring data, an admin can rebuild that environment's index
with `POST /api/v1/doctors/sync`.

### Start the web workspace

With the API running, open a second terminal and run `npm run web:dev`. Open
`http://localhost:3001` and sign in as the demo patient using the code from the API terminal.
The web directory uses real API data for search, specialty filters, profiles, and saved doctors.
The default server-side API address is `http://127.0.0.1:3000/api/v1`. Set `CURE_API_URL`
and `CURE_WEB_ORIGIN` in the web deployment environment when using another address or proxy.
Serve production traffic over HTTPS so the session cookies can be sent.

The main web references are [sign-in](https://www.figma.com/design/Qud3GhzxPyvwm8S5MX8WGm/Cure?node-id=1124-60),
[code verification](https://www.figma.com/design/Qud3GhzxPyvwm8S5MX8WGm/Cure?node-id=9431-5558),
[search](https://www.figma.com/design/Qud3GhzxPyvwm8S5MX8WGm/Cure?node-id=1141-5144),
and [doctor information](https://www.figma.com/design/Qud3GhzxPyvwm8S5MX8WGm/Cure?node-id=2083-338).

Use `docker compose stop` to stop the services and retain local data. Worktrees on the same machine share the Compose services and their data by default.

### Demo sign-in

Request a code through `POST /api/v1/auth/sign-in` using one of the following synthetic mobile numbers. The development SMS stub prints the code in the API terminal. Verify it through `POST /api/v1/auth/verify-otp` with purpose `SIGN_IN`.

| Role | Mobile |
| --- | --- |
| Patient | +12025550101 |
| Doctor | +12025550102 |
| Admin | +12025550103 |

After sign-in, query `GET /api/v1/doctors/search?searchTerm=Morgan` with the access token. The development defaults leave checkout disabled. Keep provider credentials in a local `.env` or in deployment secrets.

For other environments, configure `JWT_ACCESS_SECRET` for both HTTP and Socket.IO and set a distinct `JWT_REFRESH_SECRET`. Replace any legacy notification setting named `JWT_SECRET` with the shared access-token secret.

## Verify changes

```sh
npm run check
npm run lint:check
npm run web:check
npm run web:build
npm test --workspace=cure-web
npm run test:e2e --workspace=cure-web
```

`check` builds the API, runs its unit and E2E suites, and checks the web workspace. E2E expects the Compose database and search fixture from `dev:setup`. CI requires the API lint check, web build, web HTTP tests, desktop and mobile Playwright journey, and a container smoke test. `lint:check` leaves source files untouched. Install Chromium with `npm exec --workspace=cure-web -- playwright install chromium` before the first local Playwright run.

## Staff workspaces

- Open `/admin` with the demo administrator. The overview links to today's appointments, active accounts by role, and settlements that need follow-up. The appointments page is read-only and uses Cairo dates for filters and reporting.
- Open `/doctor` with the demo doctor. The overview shows the next confirmed appointment, today's schedule in the clinic timezone, unread notifications, and the latest settlement. Open `/doctor/appointments` for the full history, date and status filters, and appointment actions.
- The overview APIs are `GET /api/v1/admin/overview` and `GET /api/v1/doctor/overview`. Operational appointment search uses `GET /api/v1/admin/appointments`. Protected data and appointment ownership are checked by the API.

## Appointment booking

- Signed-in patients can pick a published time on a doctor's profile. Patients and doctors use `/appointments` to review, cancel, or reschedule appointments that belong to them. The web route uses `GET /api/v1/appointments` and `PATCH /api/v1/appointments/{id}/reschedule` for both roles.
- Signed-in users can edit their name and email in `/profile`. Doctors can also create or update their professional profile. Consultation fee changes apply to new reservations. Existing reservations keep their quoted amount. Publish bookable slots from `/doctor/schedule`.
- Administrators use `/admin/settlements` to filter and approve a settlement month, then record completed transfers with their payout references. `/admin/users` manages account activation, and `/admin/specialties` manages specialties and rebuilds the directory index.
- Doctors manage availability through `GET|POST /api/v1/doctors/me/availability`, `PUT /api/v1/doctors/me/availability/settings`, and `DELETE /api/v1/doctors/me/availability/{slotId}`. The API stores UTC instants and displays them in the doctor's IANA timezone. Use timezone-qualified timestamps on 30-minute UTC boundaries. Patients can see the next 31 days subject to the doctor's booking lead time.
- A new reservation requires a `slotId` and an `Idempotency-Key`. Keys are case-insensitive, accept 1–64 ASCII letters, digits, underscores or hyphens, and are scoped to the patient. Retrying returns the current state of the original appointment, including `EXPIRED`. A different payload with the same key returns `409`.
- `BOOKING_PENDING_CAP` defaults to 2 and accepts 1–20. `BOOKING_HOLD_MINUTES` defaults to 15 and accepts 1–120. A database transaction enforces the pending limit and exclusive use of the slot. Expired holds become available immediately and a scheduled job persists expiration every minute.
- New reservations stop at a pending hold. The legacy charge endpoints are restricted to legacy bookings. Enable paid booking only after the Checkout session, signed webhooks, and late payment reconciliation are integrated and tested.

The API build writes to `apps/api/dist/`. Run `npm run start:prod` after a successful API build to start the compiled server with the environment configured for that deployment.

## Use Codex for the next feature

Open the repository as a Codex project. Codex reads the root `AGENTS.md` at task start. For a new feature, provide the intended behavior, acceptance scenarios, and the Figma frame when applicable. If you use Codex Local Environments, use `npm ci` followed by `npm run dev:setup` as the worktree setup commands after selecting Node 22.

### Verify the production web build

```sh
npm run check
npm run web:build
npm test --workspace=cure-web
```

The Web HTTP tests start the built Next.js server against a local stub API and cover the browser-facing payment boundary and security headers.

### Payment and deployment settings

- Set `PAYMENTS_STRIPE_SANDBOX=true` with a Stripe test key and a webhook signing secret to exercise sandbox checkout outside production.
- Paymob checkout uses the `PAYMOB_*` settings in `.env.example` and is enabled by `PAYMENTS_PAYMOB=true`. Point the callback URL to `/api/v1/payments/webhooks/paymob`. The [Staging acceptance guide](docs/staging-acceptance.md) explains how to use Paymob test credentials with the production runtime and verify checkout, refunds, OTP, private attachments and calls.
- Quote prices in EGP for new bookings. Stored quotes from earlier bookings retain their original currency. Paymob checkout requires an EGP quote and billing name, email, and phone from the patient's account.
- For the refresh-token migration, pause auth traffic while applying migrations and replacing the API instances. The existing raw-token values are converted to SHA-256 hashes, and the upgraded API can refresh the existing cookies.
- Production needs a shared `REDIS_URL`. For rate limits behind the web BFF, configure the ingress to replace the header named by `CURE_CLIENT_IP_HEADER` with the connecting address, and set the same `CURE_RATE_CLIENT_IP_SECRET` in the web and API environments.

### Settlement currency migration

Pause API writers before deploying migration `20261202000100_protect_live_calls_and_settlement_currency`. Deploy the new API before resuming writes. The migration rebuilds draft totals per currency and retains approved or paid mixed-currency rows and their payout references for reconciliation. The admin page flags these historical rows and the payout endpoint blocks recording new payouts against them.

## Deploy Cure

Staging is a separate HTTPS deployment for acceptance testing with synthetic
data. Give it its own database, Redis, Meilisearch index and secrets. Build
from the repository root and tag all three images with the same release ID.

```sh
docker build --pull -f apps/api/Dockerfile -t cure-api:release .
docker build --pull -f apps/web/Dockerfile -t cure-web:release .
docker build --pull -f apps/api/Dockerfile --target migration -t cure-migration:release .
```

1. Back up the target MySQL database and check the migration history against
   the release. MySQL must support the case rules described under Start locally
   for the existing migrations.
2. Run `cure-migration:release` as one release job with the target
   `DATABASE_URL`. Wait for a successful exit before rolling out the API.
   Use the platform's secret injection for database credentials. If a
   migration fails, stop the rollout and inspect the migration before retrying.
   For synthetic Staging data, run `npm ci`, `npm run prisma:generate`, and
   `npm run db:seed --workspace=cure-api` from the same release checkout with
   the Staging API environment injected. Verify the target database and
   search index before seeding.
3. Start the API on port 3000 and the web on port 3001 behind HTTPS ingress.
   Route WebSocket upgrades to the API and use the internal API URL for the
   web BFF. If running multiple API replicas, configure session affinity for
   Socket.IO polling and use the same Redis instance across those replicas.
4. Check `/api/v1/health` for API liveness and `/api/v1/ready` for readiness.
   In production, a database or Redis outage returns HTTP 503 from readiness.
   Check the response's `dependencies.search` for search degradation. Check
   the web sign-in page and its static assets over the ingress. Keep the
   previous image tags available and verify schema compatibility before an
   application rollback.

| Scope | Runtime configuration |
| --- | --- |
| API dependencies | `DATABASE_URL`, `REDIS_URL`, `MEILI_HOST`, `MEILI_MASTER_KEY`, `MEILI_SEARCH_INDEX`. Use TLS for database and Redis connections across untrusted networks. |
| API origins | `FRONTEND_URL` is the public web origin, `APP_URL` is the public API base including `/api/v1`, and `SOCKET_IO_CORS_ORIGIN` lists allowed web origins. Keep `API_PREFIX=api/v1` for the deployed contract. |
| Web origins | `CURE_API_URL` is the internal API base including `/api/v1`. Set `CURE_WEB_ORIGIN` to the public web origin. Set `CURE_WS_ORIGIN` to the browser-reachable API origin and `CURE_STORAGE_ORIGIN` to the browser-reachable S3 origin used by signed URLs. |
| Secrets and ingress | Use distinct `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` values, and share `CURE_RATE_CLIENT_IP_SECRET` between API and web. Each needs at least 32 characters. On the web, set `CURE_CLIENT_IP_HEADER` to the header overwritten by trusted ingress. |
| SMS | Use `SMS_PROVIDER=http` with `SMS_API_URL` and `SMS_API_KEY`, or `SMS_PROVIDER=twilio` with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM_NUMBER`. |
| Attachments | Set `STORAGE_PROVIDER=s3` with `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION`, `STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY` and, if applicable, `STORAGE_S3_ENDPOINT`. Use a private bucket and allow the web origin in its upload CORS policy. |
| Calls | Set `CALLS_PROVIDER=webrtc` in the API and configure `CALLS_ICE_SERVERS_JSON` for STUN/TURN servers, or `CALLS_TURN_URLS` and `CALLS_TURN_SECRET` to mint short-lived HMAC TURN credentials per participant. The API's `livekit` option uses `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`; browser media for that option requires client integration. |
| Payments | The images run with `NODE_ENV=production`. Set `CURE_DEPLOYMENT_ENV=staging` on the isolated Staging API and use Test Paymob keys and integration ID. An unset value or `CURE_DEPLOYMENT_ENV=production` requires Live keys in the production runtime when Paymob is enabled. Store `PAYMOB_SECRET_KEY`, `PAYMOB_API_KEY` and `PAYMOB_HMAC_SECRET` in the platform secret store. |

To rehearse the container rollout locally, run the disposable release stack.
It uses an isolated database and Redis, applies migrations from scratch and
exercises staging startup under the production runtime with synthetic
configuration. Its startup and health probes do not call Paymob.

```sh
docker compose -p cure-release-smoke -f compose.release-test.yaml up --build --wait
docker compose -p cure-release-smoke -f compose.release-test.yaml ps -a
docker compose -p cure-release-smoke -f compose.release-test.yaml down --volumes
```

### Verify WebRTC over TURN

For a deployed environment, configure a reachable TURN server with timed
credentials. Set `CALLS_TURN_URLS` to its advertised TURN URIs and put the
shared secret in the API's secret store as `CALLS_TURN_SECRET`. Use TLS
for TURN over TCP on networks that restrict UDP. Keep the secret on the API
and configure browser-reachable TURN and signaling endpoints. The WebRTC
credentials sent to each participant expire at the call deadline, rounded to
TURN's one-second timestamp precision.

Run the normal Playwright suite and the relay-only variant after building the
API and web. In PowerShell:

```powershell
$env:CURE_E2E_TURN = '1'
npm run test:e2e --workspace=cure-web
Remove-Item Env:CURE_E2E_TURN
```

This variant starts a disposable Coturn container with a loopback-only
published port and a fresh synthetic secret. It uses synthetic camera and
microphone streams, forces both browser peers to use relays and checks that
each receives audio and video RTP bytes.

On HTTPS Staging, repeat the call with a patient and doctor on separate
devices, one on Wi-Fi and one on mobile data. Confirm each can hear and see
the other, the call can be ended and the media stops at the appointment
deadline. Check the reported connection path during a test where a direct
connection is unavailable. It must show `Path: TURN relay`.
