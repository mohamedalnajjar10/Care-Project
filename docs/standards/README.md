# Cure Engineering & Code Review Standards

> **Shift-Left Quality:** Apply these standards **before and while writing code** on every new feature—never as an afterthought after implementation.

These documents serve as the permanent engineering contract for both engineers and AI coding agents working on **Cure** (`apps/api` NestJS + Prisma + MySQL + Meilisearch + Socket.IO, and `apps/web` Next.js App Router + React + TypeScript).

---

## Standards Index

| Guide | Scope | Read When |
| --- | --- | --- |
| [System Design](./system-design.md) | Architecture, data invariants, concurrency, resilience, real-time, media, observability | Designing any new feature, schema change, external integration, or async flow |
| [Backend Standards](./backend.md) | NestJS modules, controllers, services, DTOs, Prisma/MySQL, auth/RBAC, security | Implementing or reviewing anything in `apps/api` or `apps/api/prisma` |
| [Frontend Standards](./frontend.md) | Next.js App Router, React, BFF cookie proxy, UX states, Figma fidelity, WCAG 2.2 AA | Implementing or reviewing anything in `apps/web` |
| [QA & Verification Standards](./qa.md) | Testing pyramid, unit/E2E/Playwright, concurrency & security QA, release gates | Planning acceptance criteria, writing tests, or verifying a release |

---

## The 5-Step Feature Workflow (Write Right the First Time)

1. **Design First (`system-design.md`)**
   - Identify source-of-truth tables, unique constraints, locking order, state transitions, and failure modes.
   - Define the `/api/v1` contract and backward compatibility impact before writing code.
2. **Enforce Backend Invariants (`backend.md`)**
   - Put schema changes in a committed Prisma migration that preserves existing data.
   - Enforce auth, role, resource ownership (anti-IDOR), DTO validation, DB transactions, and safe error mapping on the server.
3. **Build the BFF & UI Boundary (`frontend.md`)**
   - Route browser calls through `apps/web/app/api/*` with HTTP-only cookies and `trustedOrigin` checks.
   - Match the linked Figma frame, reuse shared components, and implement loading, empty, partial-error, and double-submit states.
4. **Prove Behavior with Tests (`qa.md`)**
   - Write unit tests for business rules/edge cases and integration/E2E tests for authz, concurrency races, idempotency, and UI flows.
   - Never merge placeholder `should be defined`-only specs for new modules.
5. **Run Release Gates**
   - Run `npm run check`, `npm run web:check`, `npm run web:build`, and inspect `npm run lint:check` so zero new lint violations are introduced.

---

## Production Readiness Score Rubric (100 Points)

Use this rubric during periodic audits and pre-launch sign-offs:

| Dimension | Weight | Core Gate |
| --- | --- | --- |
| Architecture & Code Quality | 15 | Clean module boundaries, strict TypeScript, zero duplicate business logic |
| Security & Authorization | 20 | AuthN/RBAC/IDOR enforced everywhere, global rate limits, hashed tokens, CSP/Helmet |
| Data Integrity & Concurrency | 15 | DB constraints + atomic transactions + safe migrations + zero split-brain writes |
| External Integrations & Completeness | 15 | Real providers in prod (SMS, Payments + signed webhooks), circuit breakers/fallbacks |
| Frontend UX, Perf & Accessibility | 15 | BFF security, minimal client waterfalls, all states handled, WCAG 2.2 AA, responsive |
| Testing & QA Coverage | 10 | Behavioral unit + isolated DB E2E + web/Playwright journeys + security regression tests |
| DevOps, Observability & Ops | 10 | `/health` & `/ready`, structured logs, graceful shutdown, CI blocking gates |