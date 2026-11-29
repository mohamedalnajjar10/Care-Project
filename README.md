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
```

`check` builds the API, runs its unit and E2E suites, and checks the web workspace. E2E expects the Compose database and search fixture from `dev:setup` and exercises the same API configuration as the running server. CI also builds the web workspace. The API ESLint report is advisory in CI while legacy violations exist. `lint:check` leaves source files untouched.

## Appointment booking

- Signed-in patients can pick a published time on a doctor's profile. Patients and doctors use `/appointments` to review, cancel, or reschedule appointments that belong to them. The web route uses `GET /api/v1/appointments` and `PATCH /api/v1/appointments/{id}/reschedule` for both roles.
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
- Paymob checkout uses the `PAYMOB_*` settings in `.env.example` and is enabled by `PAYMENTS_PAYMOB=true`. The configured callback URL must point to `/api/v1/payments/webhooks/paymob`. Use a test integration when running outside production. Verify the Cure account's collection, refund, and payout capabilities before live activation.
- Quote prices in EGP for new bookings. Stored quotes from earlier bookings retain their original currency. Paymob checkout requires an EGP quote and billing name, email, and phone from the patient's account.
- For the refresh-token migration, pause auth traffic while applying migrations and replacing the API instances. The existing raw-token values are converted to SHA-256 hashes, and the upgraded API can refresh the existing cookies.
- Production needs a shared `REDIS_URL`. For rate limits behind the web BFF, configure the ingress to replace the header named by `CURE_CLIENT_IP_HEADER` with the connecting address, and set the same `CURE_RATE_CLIENT_IP_SECRET` in the web and API environments.
