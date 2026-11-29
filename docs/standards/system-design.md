# System Design & Architecture Standards

> **Core Philosophy:** Design for failure, concurrency, and data integrity **before** writing the first line of application code.

---

## Authoritative Books & Industry References

- **Designing Data-Intensive Applications (DDIA)** — *Martin Kleppmann* (Transactions, isolation anomalies, derived data, idempotency, distributed clocks, replication lag)
- **System Design Interview — An Insider’s Guide (Vol. 1 & Vol. 2)** — *Alex Xu* (Booking systems, payment architectures, real-time chat/presence, notifications, search)
- **Release It!** (2nd Ed.) — *Michael T. Nygard* (Stability patterns: Timeouts, Circuit Breakers, Bulkheads, Shed Load, Backpressure)
- **Building Microservices** (2nd Ed.) — *Sam Newman* (Modular monolith boundaries, Transactional Outbox, backward-compatible API evolution)
- **Site Reliability Engineering (SRE)** — *Betsy Beyer et al. (Google)* (SLIs/SLOs, error budgets, graceful degradation, monitoring symptoms)
- **The Twelve-Factor App** — *Adam Wiggins* (Strict config/code separation, stateless processes, disposability / graceful shutdown)
- **Engineering Authorities & Open Guides**:
  - *Brandur Leach / Stripe Engineering* — Designing robust and predictable APIs with idempotency
  - *Charity Majors, Liz Fong-Jones & George Miranda* — *Observability Engineering* (Wide structured events & high-cardinality tracing)
  - *donnemartin/system-design-primer* (GitHub) — Scalability, caching, and CAP trade-offs

---

## 1. Pre-Implementation Mini-RFC (Required for Non-Trivial Features)

Before implementing any new domain module, schema change, real-time channel, or external integration, write down answers to these 6 questions:

1. **Source of Truth:** Which MySQL tables own the canonical state? Which stores (Meilisearch, Redis, client cache) are derived/eventually consistent?
2. **Invariants & State Machine:** What illegal states must be **impossible** at the database level (unique keys, foreign keys, check/enum constraints) and service level? What is the full state transition graph?
3. **Concurrency & Races:** What happens if 2+ identical or conflicting requests arrive within 1 ms? (Double booking, double payment, concurrent review average recalculation, token refresh collision.)
4. **Idempotency:** Which mutations require an `Idempotency-Key` (bookings, payments, webhook handlers, message sends) and how is payload mismatch (`409`) handled?
5. **Failure Modes & Blast Radius:** What happens if MySQL is slow, Meilisearch is down, Stripe/SMS times out, or a WebSocket replica restarts?
6. **Migration & Rollback Safety:** Can the Prisma migration run cleanly on existing production rows without downtime or data loss (Expand–Contract pattern)?

---

## 2. Data Architecture: Source of Truth vs. Derived Systems

*(Grounded in DDIA Ch. 11–12 & Cure `apps/api/src/search`)*

- **MySQL is the canonical source of truth.** Meilisearch (`CareSearchIndexer`) is a **derived search index**—never the authority for user existence, active status, pricing, or slot availability.
- **Non-Blocking Boot:** Never allow a derived dependency (like Meilisearch `onModuleInit`) to crash NestJS API startup. Log the failure, mark search readiness degraded, and let the API boot and serve core traffic.
- **Graceful Search Fallback:** If Meilisearch times out or fails during `GET /doctors/search`, degrade cleanly to a bounded MySQL `Prisma` query so discovery never returns `500`.
- **Eventual Consistency & Outbox:**
  - When a doctor profile, specialty, or rating changes, sync to Meilisearch **after** the DB commit succeeds.
  - Never fail the primary business transaction (e.g., review creation) because a secondary index sync or notification emit failed—isolate secondary side effects or queue them via a DB-backed Outbox table with idempotent retry.
- **Database Clock as Single Time Authority:**
  - Follow the pattern in `AppointmentsService.now()`: use `SELECT UTC_TIMESTAMP(3) AS now` inside transactions rather than Node’s `new Date()`, eliminating multi-instance clock skew across API nodes.
  - Persist all instants in **UTC**; convert to `clinicTimezone` (IANA) only at presentation boundaries.

---

## 3. Concurrency, Transactions & Distributed Invariants

*(Grounded in DDIA Ch. 7, High Performance MySQL & Stripe Idempotency)*

- **Protect Invariants in Both DB and Code:**
  - Service checks alone (`findFirst` then `create`) fail under race conditions (TOCTOU). Pair transactional checks with DB constraints (e.g., `SlotReservation` primary key on `slotId`, unique `[patientId, idempotencyKey]`, unique `[patientId, doctorProfileId]` on `Review`).
- **Deterministic Lock Ordering (Deadlock Prevention):**
  - When locking multiple rows with `SELECT ... FOR UPDATE`, always acquire locks in a consistent, sorted order (e.g., `Patient` -> sorted `AppointmentSlot.id`s, as done in `AppointmentsService`).
- **Bounded Transactions:**
  - **NEVER** execute outbound network calls (Stripe, PayPal, Twilio, Nominatim, Meilisearch) inside an open Prisma `$transaction`. Holding DB row locks across network I/O exhausts the connection pool and causes cascading lock-wait timeouts (`1205`).
  - Keep transactions short, set explicit timeouts, and retry transient serialization/deadlock errors (`P2034`, MySQL `1213`, `1205`) with bounded jittered backoff.
- **Avoid Read-Modify-Write Aggregations in App Memory:**
  - Compute aggregates (such as doctor `rating` and `reviewsCount`) inside the database using `aggregate` / atomic SQL rather than loading all rows into Node memory and computing sums in JS.

---

## 4. Resilience & External Integrations (*Release It!*)

Every outbound boundary (SMS, Stripe, PayPal, Google OAuth, OpenStreetMap Nominatim, Meilisearch) MUST obey these rules:

- **Explicit Timeouts Everywhere:** No unbounded HTTP or SDK calls. Configure connect + request timeouts (e.g., 3–8 seconds for sync user-facing calls).
- **Safe Retries Only on Idempotent Calls:** Retry transient `5xx`/network errors only with exponential backoff + jitter AND an idempotency key (never blind-retry a non-idempotent charge!).
- **Payment Lifecycle State Machine:**
  - Authoritative payment confirmation MUST come from **server-side provider verification + cryptographically signed webhooks** (e.g., `stripe.webhooks.constructEvent`), not unverified client redirects.
  - Derive amount and currency strictly from server-side `Appointment.quotedAmount` / `quotedCurrency`.
  - Use an atomic state transition or Outbox so `Payment` (`COMPLETED`) and `Appointment` (`CONFIRMED`) never diverge (no split-brain).
  - Reconcile late webhooks against expired holds (`EXPIRED`): either refund automatically or re-verify slot exclusivity before confirming.
- **No Silent Production Stubs:** Services like `SmsService` must fail fast at boot or reject clearly if required production credentials/providers are unconfigured—never silently log OTPs as "sent" in `NODE_ENV=production`.

---

## 5. Architecture for Upcoming Cure Subsystems (Chat, Attachments, Calls)

Per `AGENTS.md`, Cure’s roadmap includes **patient–doctor chat with attachments and calls**, plus **sandbox payments**. Build them with these patterns from day one:

### A. Real-Time Messaging & Notifications (Socket.IO)
- **Stateless API Scaling:** Replace in-memory socket maps (`userSockets`) with `@socket.io/redis-adapter` so multiple API instances share rooms and events seamlessly.
- **Persist Before Emit:** Write every chat message / notification to MySQL first (with client-generated `clientMessageId` for idempotent deduplication), then emit to the conversation/user room.
- **Authorization on Handshake & Every Event:** Verify JWT **and** `user.isActive` on Socket.IO connection; verify conversation membership on `joinRoom` / `sendMessage` / `typing` events.
- **Cursor Pagination:** Paginate chat history by `(createdAt, id)` cursor—never `OFFSET`—so scrolling never skips or duplicates messages when new ones arrive.

### B. Chat Attachments (Object Storage Pattern)
- **Never Proxy Large Binaries Through NestJS:** Generate short-lived **pre-signed upload URLs** (S3 / Cloudflare R2 / GCS) after checking auth, ownership, MIME allowlist, and size limit.
- **Verify & Serve Securely:** Validate file magic bytes/content type, store metadata in DB linked to the message, scan or quarantine untrusted uploads if applicable, and serve downloads via short-lived signed URLs—never public unauthenticated buckets for medical attachments (PHI/PII).

### C. Audio / Video Calls (WebRTC / Managed SFU)
- **Scoped Ephemeral Credentials:** Issue short-lived room/TURN tokens only to the verified patient and doctor of an active `CONFIRMED`/`RESCHEDULED` appointment within its valid call window.
- **Signaling Resilience:** Handle reconnects, ICE restarts, call state transitions (`RINGING`, `ACTIVE`, `ENDED`, `MISSED`), and server-enforced call timeouts cleanly.

---

## 6. Multi-Instance Scheduling & Caching

- **Cron Safety Across Replicas:** Any `@Cron` job (like `expirePendingAppointments` or token/OTP cleanup) must tolerate running across 2+ API pods. Use batching (`take: 100`), `SELECT ... FOR UPDATE SKIP LOCKED` (MySQL 8+), or a distributed lease lock so pods do not stomp on each other.
- **Background Cleanup:** Never let unbounded tables (`RefreshToken`, `OtpCode`, `PendingRegistration`, `SlotReservation`) grow forever—schedule batched retention cleanup.

---

## 7. Observability, Health Checks & Graceful Operations

- **Separate Liveness & Readiness Probes:**
  - `GET /api/v1/health` (liveness): fast process check (no external I/O).
  - `GET /api/v1/ready` (readiness): checks MySQL (`SELECT 1`) and optionally reports Meilisearch/Redis health so load balancers stop routing traffic to unhealthy pods.
- **Structured Logging:** Log JSON with `timestamp`, `level`, `requestId`, `method`, `path`, `statusCode`, `durationMs`, and `userId`. **NEVER** log OTPs, JWTs, refresh tokens, passwords, payment secrets, or patient clinical notes.
- **Graceful Shutdown:** Call `app.enableShutdownHooks()` in `main.ts`, drain in-flight HTTP/WebSocket requests, stop cron jobs, and close Prisma connections cleanly on `SIGTERM` / `SIGINT`.

---

## 8. System Design Pre-Merge Gate

- [ ] Canonical DB schema & unique/FK constraints enforce domain invariants
- [ ] All multi-step state mutations are atomic or idempotent; no network calls inside DB transactions
- [ ] External dependencies have explicit timeouts, safe error handling, and degraded-mode behavior
- [ ] Real-time / background jobs scale safely beyond 1 server instance
- [ ] Health/readiness, structured logging, and zero-secret logging verified