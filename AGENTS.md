# Cure project instructions

## Project context

- Cure is a doctor discovery, booking, and messaging product. The first release is a responsive web demo with synthetic data, sandbox payments, and patient–doctor chat with attachments and calls.
- The NestJS API lives in `apps/api` and owns its source, Prisma schema and migrations, and API tests. The Next.js application lives in `apps/web`. The repository root owns the npm lockfile, Docker Compose, and CI.
- `README.md` documents environment setup and verification. Use the Node version from `.nvmrc` and npm with the committed lockfile.

## Implementing a feature

- Before writing code for any non-trivial feature, read and apply the shift-left engineering standards in `docs/standards/README.md` (`system-design.md`, `backend.md`, `frontend.md`, and `qa.md`) so architecture, security, UX, and test invariants are built in from the start.
- Start with the feature's current module, tests, and API contract. Reuse existing services and DTO conventions, and keep business rules in services with controllers handling HTTP concerns.
- Keep public contracts under `/api/v1`. When an API changes, update OpenAPI and the web client that consumes it, if present.
- The browser calls the web workspace's same-origin routes. Keep authentication tokens in server-managed HTTP-only cookies and route upstream requests from the server.
- Check authentication, role, and resource ownership on the server for user data and actions. Return only the fields the caller needs, and keep secrets and sensitive data out of logs and fixtures.
- Put schema changes in a committed Prisma migration and preserve existing data. For retries and concurrent writes, protect domain invariants in the database as well as the service.
- For UI requests, use the linked [Figma design](https://www.figma.com/design/Qud3GhzxPyvwm8S5MX8WGm/Cure?node-id=15670-8823) and the requested frame. Reuse shared components, cover loading, empty and failure states as appropriate, and verify the relevant mobile and desktop layouts.

## Verification

- Run the relevant tests for the feature. `npm run check` runs the API build, unit and local integration tests, and the web type and lint checks.
- Run `npm run web:check` and `npm run web:build` for changes to the web workspace.
- Use `npm run lint:check` for a non-writing ESLint report. The legacy code has lint debt, so keep existing issues outside the feature diff and fix violations introduced by the change.
- Report what changed, tests actually run, and any remaining verification gaps.