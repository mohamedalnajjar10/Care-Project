# QA & Testing Engineering Standards

> **Core Philosophy:** Tests are executable specifications of behavior and security invariants. If an edge case, race condition, or authorization boundary is not tested, assume it can regress in production.

---

## Authoritative Books & Industry References

- **Growing Object-Oriented Software, Guided by Tests** — *Steve Freeman & Nat Pryce* (Test-first design, testing observable behavior at boundaries)
- **Unit Testing Principles, Practices, and Patterns** — *Vladimir Khorikov* (4 pillars: regression protection, refactoring resistance, fast feedback, maintainability)
- **Software Testing: A Craftsman’s Approach** — *Paul C. Jorgensen* (Boundary Value Analysis, Equivalence Partitioning, State Transition Testing, Decision Tables)
- **Explore It!** — *Elisabeth Hendrickson* (Exploratory testing charters, time/timezone traps, concurrency races, invalid input exploration)
- **Continuous Delivery** — *Jez Humble & David Farley* (Deployment pipeline stages, automated release gates, smoke verification)
- **Engineering Authorities & Open Guides**:
  - *Yoni Goldberg* — `goldbergyoni/javascript-testing-best-practices` (GitHub): AAA structure, realistic inputs, isolated runs, middleware/auth testing
  - *Kent C. Dodds* — *Testing Trophy* & *Testing Library* principles (Test user-observable behavior, not internal implementation)
  - *Martin Fowler* — *The Practical Test Pyramid* & Contract Testing
  - *OWASP Web Security Testing Guide (WSTG)* & *Playwright Official Best Practices*

---

## 1. Zero-Placeholder Policy & Testing Principles

- **Ban Skeleton Tests:** Never leave NestJS-generated `it('should be defined')`-only `*.spec.ts` files for services or controllers with real logic. Every feature module must have meaningful behavioral coverage.
- **Test Behavior, Not Implementation:** Assert return values, HTTP status codes, persisted DB state, emitted side effects, and accessible DOM output—avoid asserting exact internal helper call counts when behavior can be verified directly.
- **Arrange – Act – Assert (AAA):** Keep every test self-contained, readable in < 30 lines, and independent of execution order.

---

## 2. The 4-Layer Test Pyramid for Cure

### Layer 1: Unit Tests (`apps/api/src/**/*.spec.ts`)
Target pure domain rules, edge cases, and boundary values (fast, no external DB):
- **Equivalence Partitioning & BVA:** Test valid bounds, `min - 1`, `min`, `max`, `max + 1` (e.g., `BOOKING_PENDING_CAP`, `BOOKING_HOLD_MINUTES`, `PaginationQueryDto`, `rating` 0..5, 30-minute slot alignment, 31-day visibility / 90-day publish horizon).
- **State Machine Transitions:** Test every allowed and forbidden transition (e.g., `PENDING` -> `CANCELLED` allowed; `EXPIRED` -> `CANCELLED` rejected with `409`; `CONFIRMED` at or after its scheduled start -> `COMPLETED` allowed only by the owning doctor).
- **Pure Helpers:** Timezone formatting, `normalizeMobile`, `safeDestination`, `parseDirectoryQuery`, `requestHash` canonicalization.

### Layer 2: API Integration & Concurrency E2E Tests (`apps/api/test/*.e2e-spec.ts`)
Run against isolated Docker Compose MySQL (`127.0.0.1:33306/care_dev`) + Meilisearch (`127.0.0.1:37700`), mocking only outbound paid/SMS providers (`SmsService`):
- **AuthN & RBAC:** Missing/expired/deactivated token -> `401`; wrong role -> `403`.
- **Ownership / Anti-IDOR:** User B attempting to read/update/cancel/refund/delete User A’s appointment, payment, address, review, or notification -> `403` or `404`.
- **Validation (`400`):** Extra unknown properties (`forbidNonWhitelisted`), malformed UUIDs, missing timezone offset on dates, invalid `Idempotency-Key`.
- **Concurrency Races (`Promise.all`):**
  - 2+ patients reserving the same `slotId` concurrently -> exactly one `201`, others `409 SLOT_UNAVAILABLE`.
  - Concurrent reservations hitting `BOOKING_PENDING_CAP` -> cap never exceeded.
  - Concurrent `/auth/refresh` with same token -> exactly one `200`, others `401`.
  - Concurrent reviews on the same doctor -> `rating` and `reviewsCount` remain consistent.
- **Idempotency & Time Expiration:**
  - Replay with identical key (case-insensitive) + identical payload -> returns original booking including `EXPIRED`.
  - Replay with identical key + different payload -> `409 IDEMPOTENCY_KEY_REUSED`.
  - Lazy expiration on read/reserve + scheduled `expirePendingAppointments()` cleanup.
- **Referential Integrity:** Deleting/deactivating a user or doctor cascades/cleans up cleanly without orphan reservations.

### Layer 3: Frontend, BFF & Browser E2E Tests (`apps/web`)
- **BFF Route Handler Tests:** Verify `trustedOrigin` rejects missing/cross-origin (`403`), unauthenticated requests return `401`, `withSession` sets `httpOnly` + `sameSite=lax`, and PII fields are stripped.
- **Playwright User Journeys (Mobile `375x812` & Desktop `1280x800`):**
  - Use accessible role/label locators (`getByRole`, `getByLabel`), never fragile CSS/test-id selectors unless strictly needed, and never arbitrary `waitForTimeout`.
  - Cover happy path + **Loading**, **Empty**, **Server Error + Retry**, **Expired OTP**, **Double-click prevention**, and **Cross-tab / 401 refresh**.

### Layer 4: Security & Contract Regression QA
Before marking any feature ready for production, verify:
- [ ] **OWASP Checks:** BOLA/IDOR matrix, OTP brute-force lockout (`429`), open redirect (`?next=//evil.com` -> `/doctors`), XSS strings in names/notes/reviews/chat rendered safely as text.
- [ ] **Payment Security (when enabled):** Client cannot alter `amount`/`currency`; invalid webhook signature rejected (`400/401`); unpaid `PaymentIntent` cannot confirm appointment.
- [ ] **Contract Parity:** `apps/web/lib/contracts.ts` & `booking.ts` match NestJS response payloads & OpenAPI schema.

---

## 3. Mandatory Feature QA Matrix

Every new feature or PR must check all applicable rows before completion:

| Scenario Category | Verified In |
| --- | --- |
| Happy path (end-to-end user flow) | Integration / Playwright |
| Unauthenticated (`401`) & wrong role (`403`) | API E2E |
| Non-owner / IDOR attempt (`403` / `404`) | API E2E |
| Invalid DTO / boundary / malformed UUID (`400`) | Unit + API E2E |
| Duplicate submit / idempotency / `Promise.all` race | API E2E + UI test |
| Timezone / expiry / boundary condition | Unit + API E2E |
| Upstream failure / degraded dependency (`503` / retry) | Unit + UI test |
| Loading, empty, error UI + Mobile & Desktop layout | Web check / Playwright |

---

## 4. Test Data & Determinism Rules

- **Unique Per-Test Fixtures:** Generate unique mobile numbers, emails, and `randomUUID()` suffixes so tests never collide with `seed-dev.ts` fixtures or each other.
- **Always Clean Up in `finally`:** Delete test users/records in reverse dependency order inside `try ... finally` blocks.
- **Guard Against Destructive Targets:** Follow `app.e2e-spec.ts`—assert `DATABASE_URL` points strictly to the isolated test/dev database before booting E2E suites.
- **Mock Clock / Deterministic Timestamps:** Avoid wall-clock flakiness around midnight/minute boundaries; test past/future instants with explicit UTC offsets.

---

## 5. Release Verification Gates

Before reporting a feature as done:
1. `npm run check` (API build + unit tests + E2E tests + Web type/lint checks)
2. `npm run web:check` and `npm run web:build` (for any `apps/web` change)
3. `npm run lint:check` (verify zero new ESLint issues introduced in your diff)
4. Report exact commands run, pass/fail scope, and any remaining verification gaps (for example, if Docker E2E or manual mobile checks were not run).