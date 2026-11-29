# Frontend Engineering & Code Review Standards (Next.js App Router + React 19)

> **Core Philosophy:** Keep tokens on the server via same-origin BFF routes, render accessible semantic HTML by default, handle every async state gracefully, and ship fast, responsive interfaces faithful to Figma.

---

## Authoritative Books & Industry References

- **Refactoring UI** — *Adam Wathan & Steve Schoger* (Visual hierarchy, spacing, typography, empty/error states, accessible contrast)
- **Don’t Make Me Think** — *Steve Krug* (Intuitive information architecture, scannable labels, zero friction)
- **Inclusive Design Patterns** — *Heydon Pickering* & **Accessibility for Everyone** — *Laura Kalbag* (Semantic landmarks, keyboard workflows, ARIA live regions)
- **Fluent React** — *Tejas Kumar* & **Learning Patterns** — *Addy Osmani & Lydia Hallie (`patterns.dev`)* (RSC boundaries, streaming, avoiding render/fetch waterfalls)
- **High Performance Browser Networking** — *Ilya Grigorik* (Latency budgets, connection reuse, payload efficiency)
- **Engineering Authorities & Open Standards**:
  - *Dan Abramov & React Core Team* (`react.dev`) — *"You Might Not Need an Effect"*, pure rendering, key-based resets
  - *Vercel / Next.js Team* — App Router Server Components, Route Handler BFF patterns, caching semantics
  - *Kent C. Dodds* — State colocation & URL-driven UI state
  - *W3C WAI-ARIA Authoring Practices Guide (APG)* & *WCAG 2.2 AA*
  - *OWASP Cheat Sheet Series* — Cross-Site Scripting (XSS), CSRF Prevention, Content Security Policy (CSP)

---

## 1. BFF Security Boundary & Session Management (Non-Negotiable)

*(See `apps/web/lib/server-api.ts`, `apps/web/lib/client-api.ts`, and `apps/web/app/api/*`)*

- **Server-Only Auth Tokens:**
  - The browser **NEVER** reads JWTs, stores tokens in `localStorage`/`sessionStorage`, or calls NestJS (`CURE_API_URL`) directly.
  - All upstream calls flow through `apps/web/app/api/*` using `server-api.ts` helpers (`accessToken()`, `refreshToken()`, `withSession()`, `withoutSession()`).
  - Session cookies MUST remain `httpOnly: true`, `sameSite: 'lax'`, `path: '/'`, and `secure: process.env.NODE_ENV === 'production'`.
- **CSRF & Origin Protection:**
  - Every mutating BFF route handler (`POST`, `PUT`, `PATCH`, `DELETE`) MUST call `trustedOrigin(request)` before reading body or hitting upstream.
  - Validate `Content-Type` and enforce reasonable `content-length` limits on auth/JSON endpoints.
- **Open-Redirect Protection:**
  - Always sanitize post-auth or back-navigation destinations with `safeDestination()` (`apps/web/lib/contracts.ts`). Never redirect to arbitrary `next` or `from` query parameters.
- **Minimize Data Crossing to the Browser:**
  - Strip unnecessary PII fields inside Next.js Route Handlers (e.g., `/api/directory/[id]/reviews` strips patient ID/email/mobile and forwards only `fullName`).
- **Cross-Tab Token Refresh & Idempotency:**
  - Route client protected fetches through `protectedRequest()` (which serializes `/api/auth/refresh` via `navigator.locks` and deduplicates concurrent `401` refreshes).
  - For idempotent mutations (bookings, payments, message sends), hold a stable `Idempotency-Key` (`crypto.randomUUID()`) in a `useRef` across retries of the **exact same payload**, and reset it only when the user changes inputs or explicitly picks a new slot.
- **Upstream Resilience:** All server-side fetches use `upstream()` with `cache: 'no-store'`, `redirect: 'error'`, and `AbortSignal.timeout(...)`.

---

## 2. Next.js App Router & React 19 Architecture

- **Server Components First:**
  - Keep `page.tsx` and `layout.tsx` as **Server Components**. Push `'use client'` down to the smallest interactive leaf component.
  - Perform auth checks, query parsing (`parseDirectoryQuery`), and safe redirects on the server before rendering protected views.
  - Where possible, avoid pure client-side fetch waterfalls by preloading initial data in Server Components (or handling silent server-side refresh cleanly when `cure_access` expired while `cure_refresh` is valid).
- **Pure React & Clean Effects:**
  - Follow *You Might Not Need an Effect*: derive values during render instead of syncing state in `useEffect`.
  - Whenever a client `useEffect` performs `fetch`, **always** wire an `AbortController` and guard state setters with `!controller.signal.aborted`.
  - Use URL `searchParams` as the single source of truth for filters, sorting, and pagination so browser Back/Forward and shared links always work.
- **Typed Contracts:**
  - Keep shared request/response shapes in `apps/web/lib/contracts.ts` (and feature libs like `apps/web/lib/booking.ts`), synchronized with NestJS DTOs and OpenAPI. Zero `any`.

---

## 3. UI States, Design System & Figma Fidelity

- **Design Tokens & Shared Components:**
  - Match the linked [Figma design](https://www.figma.com/design/Qud3GhzxPyvwm8S5MX8WGm/Cure?node-id=15670-8823) and requested frame.
  - Reuse shared tokens (`styles.css` CSS variables) and components (`SiteShell`, `Brand`, `DoctorTile`, `Avatar`, `BookingSlots`)—do not create one-off button/card styles.
- **Mandatory UI State Matrix (Every Interactive / Async View):**
  1. **Loading State:** Visible skeleton or status message with `role="status"` / `aria-busy="true"` (never blank flashes).
  2. **Empty State:** Friendly explanation + clear next-step action/link (e.g., reset filters or find doctors).
  3. **Partial Failure:** Isolated retry for non-critical sections (e.g., specialties chips or reviews failing without breaking the main profile).
  4. **Full Error State:** Human-readable message (using `errorMessage()`, never raw stack/status dumps) with `role="alert"` and a **Try again** action.
  5. **Pending / Optimistic Mutation Guard:** Disable submit buttons while `busy`/`mutating` is true to prevent duplicate requests, and clear errors when the user edits the offending input.
- **Timezone & Currency Formatting:**
  - Always format dates/appointments using `Intl.DateTimeFormat` with explicit `timeZone` (`doctor.clinicTimezone`, `timeZoneName: 'short'`), never assuming the browser timezone matches the clinic.
  - Format monetary values using `Intl.NumberFormat` via `feeLabel()`.

---

## 4. Accessibility (WCAG 2.2 AA) & Responsive Layout

- **Semantic Landmarks & Headings:** One `<h1>` per page, `<main id="main">` matching the skip link, `<header>`, `<nav aria-label="...">`, `<section aria-labelledby="...">`, `<article>`, `<time dateTime="...">`.
- **Forms & Focus:**
  - Every input/select has an explicit `<label htmlFor>` (or `.sr-only` label).
  - Error inputs set `aria-invalid={!!error}` and `aria-describedby`; live errors announce via `role="alert"` and non-intrusive updates via `role="status"`.
  - Keep visible `:focus-visible` outlines; never suppress outline without an accessible replacement.
  - Manage focus intentionally after multi-step transitions (e.g., moving focus to OTP input on challenge start, returning focus on error).
- **Responsive Design:**
  - Verify both **mobile (`320px–375px`)** and **desktop (`1280px+`)** viewports: no horizontal scrollbars, touch targets >= 44x44 px, readable contrast (>= 4.5:1 for normal text).

---

## 5. Browser Security Headers & Performance

- **Security Headers:** Enforce in `next.config.ts` / `proxy.ts`: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and a strict `Content-Security-Policy`. Keep `poweredByHeader: false`.
- **Image & Bundle Hygiene:** Use `next/image` with explicit dimensions and safe `https://` protocol check + fallback initials (`Avatar`); avoid heavy client dependencies when native Web APIs (`Intl`, `crypto.randomUUID`, `URLSearchParams`) suffice.
- **Zero Warnings Build Gate:** `npm run web:check` (`next typegen && tsc --noEmit && eslint .`) and `npm run web:build` must pass with 0 errors and 0 warnings.

---

## 6. Frontend Pre-Commit / Code Review Checklist

- [ ] Zero raw tokens in browser JS; all mutations go through `apps/web/app/api/*` with `trustedOrigin()`
- [ ] All redirects/links from query params sanitized via `safeDestination()`
- [ ] Server Components by default; `'use client'` kept at interactive leaves; `AbortController` on client fetches
- [ ] Loading, empty, partial failure, full error, and double-submit guard states all implemented
- [ ] Timezone-explicit `Intl.DateTimeFormat`, accessible labels/ARIA/focus, mobile + desktop verified
- [ ] Matches Figma frame and reuses `apps/web/components/*` and `styles.css` tokens
- [ ] `npm run web:check` and `npm run web:build` pass cleanly