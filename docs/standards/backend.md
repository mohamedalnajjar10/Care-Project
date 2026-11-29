# Backend Engineering & Code Review Standards (NestJS + Prisma + MySQL)

> **Core Philosophy:** Controllers handle HTTP; Services enforce domain rules and invariants; Prisma + MySQL guarantee atomicity and constraints. Security and validation happen at every boundary by default.

---

## Authoritative Books & Industry References

- **Clean Architecture** — *Robert C. Martin* (Dependency rule, isolating domain logic from transport/framework details)
- **Domain-Driven Design** — *Eric Evans* & **Implementing Domain-Driven Design** — *Vaughn Vernon* (Aggregates, invariants, domain services, explicit state transitions)
- **Patterns of Enterprise Application Architecture** — *Martin Fowler* (Service Layer, Unit of Work, DTOs, Optimistic/Pessimistic Locking)
- **Node.js Design Patterns** — *Mario Casciaro & Luciano Mammino* (Async control flow, error handling, event-loop safety, graceful shutdown)
- **SQL Antipatterns** — *Bill Karwin* & **High Performance MySQL** — *Silvia Botros & Jeremy Tinley* (Indexing, avoiding N+1, safe migrations, lock contention)
- **Engineering Authorities & Open Standards**:
  - *Kamil Myśliwiec* — Official NestJS Architecture, Modules, Guards, Pipes, and Filters best practices
  - *Yoni Goldberg* — `goldbergyoni/nodebestpractices` (GitHub): Project structure, error handling, security, production readiness
  - *OWASP API Security Top 10 (2023)* & *OWASP ASVS*: BOLA/IDOR, Broken Auth, BOPLA, Resource Consumption, BFLA, Security Misconfiguration
  - *Brandur Leach / Stripe Engineering* — Idempotent API design & webhook verification

---

## 1. Module & Layering Rules

- **Strict Layer Separation:**
  - **Controllers (`*.controller.ts`)**: Parse params/headers/DTOs, apply auth/role decorators, delegate to a single service call, map HTTP status codes. **Zero** Prisma calls or business branching in controllers.
  - **Services (`*.service.ts`)**: Own business rules, ownership enforcement, transaction boundaries, and orchestration.
  - **DTOs (`dto/*.ts`)**: Own input validation and Swagger schema metadata. Never reuse raw Prisma models as request bodies or API responses.
- **No Duplicate Strategies or Logic:** Extract shared Stripe/provider helpers rather than duplicating implementation across strategies (e.g., Stripe card vs Apple Pay).
- **Avoid Circular Dependencies:** Communicate cleanly through exported module services or domain events; keep `CommonModule` / `PrismaModule` acyclic.

---

## 2. Authentication, Authorization & Anti-IDOR (OWASP API1 / API2 / API5)

- **Default-Deny Auth:** Every controller/route must explicitly use `JwtAuthGuard` (or a global `APP_GUARD` paired with `@Public()` for intentionally public endpoints). Never leave sensitive endpoints accessible without auth.
- **Role-Based Access Control (RBAC):** Use `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(...)` on every role-restricted endpoint (Admin, Doctor, Patient). Never rely on frontend UI hiding alone.
- **Resource Ownership Check (Anti-BOLA / Anti-IDOR):**
  - **CRITICAL RULE:** Every endpoint accepting an `:id` (`appointmentId`, `paymentId`, `addressId`, `reviewId`, `notificationId`, `conversationId`) MUST verify on the server that `actor.id` owns or participates in that resource (or is `Role.ADMIN` when explicitly permitted).
  - Prefer scoping Prisma queries directly by ownership (e.g., `where: { id, userId }`) or verifying inside the service transaction.
- **Never Trust Client Authority Fields:**
  - Derive `userId`/`patientId`/`doctorId` strictly from the verified JWT (`@CurrentUser()`), never from request body.
  - Derive payment `amount` and `currency` from the server-side `Appointment.quotedAmount` / `DoctorProfile.consultationFee`, **never** from client DTO input.
  - Never allow non-admins to update `role`, `isActive`, `isVerified`, or arbitrary `status` transitions.
- **Token & OTP Security:**
  - Hash refresh tokens (e.g., SHA-256 hex digest = 64 chars) before persisting to `RefreshToken`—never store raw JWTs in the database.
  - Rotate refresh tokens atomically inside a transaction (`updateMany` with `revokedAt: null`) and revoke token families if reuse of a rotated token is detected.
  - Never leak user existence in auth responses where avoidable; enforce per-identifier + per-IP throttling on OTP send/verify.
  - Verify `user.isActive` in both HTTP `JwtStrategy` **and** Socket.IO `handleConnection`.

---

## 3. Input Validation, DTOs & API Contracts

- **Strict ValidationPipe:** Keep `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true` active globally in `configureApp()`.
- **Every Query, Param & Body Must Be Typed & Validated:**
  - Validate UUID path params with `ParseUUIDPipe`.
  - Validate all paginated endpoints with `PaginationQueryDto` (`@Min(1)`, `@Max(100)`)—never accept raw untyped `@Query('page')` or `@Query('limit')` that can produce negative `skip` or unbounded `take`.
  - Validate strings with explicit `@MaxLength()` and enums with `@IsEnum()`; validate timestamps with timezone qualifiers (`/T.*(?:Z|[+-]\d{2}:\d{2})$/`).
- **Strong Request Typing:** Use `@CurrentUser()` or `AuthenticatedRequest` (`src/common/interfaces/authenticated-request.interface.ts`)—**never** `@Req() req: any` or unsafe `as any` casts.
- **API Versioning & OpenAPI:**
  - Keep all public endpoints under `/api/v1`.
  - Annotate DTOs and controllers with accurate `@ApiOperation`, `@ApiResponse`, `@ApiProperty` / `@ApiPropertyOptional`.
  - Update `apps/web/lib/contracts.ts` whenever an API contract consumed by the web workspace changes.

---

## 4. Prisma, MySQL & Concurrency Standards

- **Minimal Explicit Projections (`select`):**
  - **NEVER** return raw `include: { user: true }` or `include: { patient: true }` to clients; explicitly `select` only required safe fields (like `appointmentSelect` in `AppointmentsService`) so `mobile`, `email`, `googleId`, or internal metadata never leak (OWASP API3).
- **Atomic Writes & Pessimistic/Unique Protection:**
  - Wrap multi-step state mutations in `this.prisma.$transaction(..., { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 8_000 })`.
  - Lock rows in deterministic sorted order with `SELECT ... FOR UPDATE` when enforcing caps or exclusive reservations, and handle transient lock retries (`P2034`, `1213`, `1205`).
  - Back service checks with DB-level `@unique` / primary key constraints.
- **Safe Migrations:**
  - Every `schema.prisma` change must ship with a committed Prisma migration under `apps/api/prisma/migrations/`.
  - Never drop/truncate columns destructively without preserving existing production data; account for MySQL case rules (`lower-case-table-names`).
- **Database Computation Over JS Memory:**
  - Use Prisma `aggregate`, `count`, `groupBy`, and indexed `where` filters instead of loading unbounded tables with `findMany()` into Node.js.
- **Handle `Decimal` Properly:** Never perform floating-point money math; serialize `Prisma.Decimal` explicitly with `.toFixed(2)` or integer minor units (cents).

---

## 5. Security Hardening, Config & Error Handling

- **Global Rate Limiting:** Register `ThrottlerGuard` globally via `APP_GUARD` with sensible default limits, and apply stricter `@Throttle()` overrides to `/auth/*`, `/payments/*`, and `/appointments`.
- **HTTP Security & CORS:**
  - Enable `helmet()` in `configureApp()`.
  - Support explicit allowlisted origins in CORS (not a naive fallback mismatch).
  - Gate Swagger UI (`/api/v1/docs`) off in production unless explicitly enabled/protected.
- **Startup Config Validation:** Validate all required environment variables at startup via `ConfigModule.forRoot({ validationSchema })` so missing/weak secrets fail immediately on boot, not mid-request.
- **Consistent NestJS Exceptions:**
  - **NEVER** `throw new Error(...)` in services for expected domain conditions (it produces a `500`!). Always throw appropriate NestJS `HttpException` subclasses (`NotFoundException`, `ForbiddenException`, `BadRequestException`, `ConflictException` with structured `{ code, message }`).
  - Keep `HttpExceptionFilter` and `PrismaExceptionFilter` clean; never expose stack traces or raw SQL/Prisma error internals to clients.
- **Log Hygiene:** Never log `code` (OTP), access/refresh tokens, API keys, or sensitive user/medical data in production logs.

---

## 6. TypeScript & ESLint Discipline

- Maintain zero `no-unsafe-*`, `no-floating-promises`, `no-unused-vars`, and `unbound-method` violations in all new or edited files.
- Prefer `strict` TypeScript patterns in new modules even while legacy `tsconfig.json` flags remain relaxed.
- Run `npm run build` and verify `npm run lint:check` introduces **zero** new warnings or errors in changed files.

---

## 7. Backend Pre-Commit / Code Review Checklist

- [ ] Controller only handles HTTP concerns; business rules & transactions live in the service
- [ ] AuthN (`JwtAuthGuard`), RBAC (`RolesGuard`), and resource ownership (anti-IDOR) enforced server-side
- [ ] DTO validates all body/query/param inputs (lengths, UUIDs, enums, timezones, pagination bounds)
- [ ] Prisma queries use minimal `select` projections (no PII leak) and safe migrations
- [ ] Concurrency/retries protected by DB constraints + sorted row locks + no external I/O inside `$transaction`
- [ ] NestJS `HttpException`s used (zero raw `throw new Error()`), structured logs free of secrets/OTPs
- [ ] OpenAPI decorators updated and `npm run build` + `npm run lint:check` (diff) pass cleanly