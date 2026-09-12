# backend-bun

In-progress Bun/TypeScript rewrite of `../backend` (FastAPI/Python). See
`../docs/bun-migration-plan.md` for the full plan and
`../docs/bun-migration-findings.md` for bugs/quirks found while porting.

**Status: Fase 0 (fundação) + Fase 1 subset (auth local, products CRUD) done
and verified against the real, shared Postgres database. Fases 2–11 of the
plan are not started.** See "What's actually done" below before relying on
anything else appearing to exist.

## Stack

Bun + Hono + Zod + Prisma (driver adapter: `@prisma/adapter-pg`), against the
**same** Postgres database as `../backend` — both backends can run at once,
pointed at the same data, for parity testing during the migration.

## What's actually done

- `GET /health` — checks the real DB connection.
- `POST /api/auth/login`, `POST /api/auth/register` (410/403, disabled by
  design, same as Python), `GET /api/auth/me`.
- `GET/POST /api/products`, `GET/PUT/DELETE /api/products/:id` — full RBAC
  (owner / collaborator / admin / public), ported from
  `backend/app/auth/permissions.py` verbatim including a documented quirk
  (see findings doc, item 2).
- JWT interop confirmed **both directions**: a token minted by this backend
  validates on the Python backend's `/api/auth/me` and vice versa (same
  `SECRET_KEY`, same HS256 claims).
- Password interop confirmed: `Bun.password.verify` checks a real bcrypt hash
  read live from `users.hashed_password` in the shared database — no rehash
  needed for existing accounts.
- Error shapes (401/403/422) captured live from the running Python container
  and reproduced byte-for-byte for the cases exercised (see `src/errors.ts`
  and `tests/unit/http-contract.test.ts`).
- 49 tests passing: `tests/unit/permissions.test.ts` (full port of
  `backend/tests/test_permissions.py`), `effective-role.test.ts`,
  `password.test.ts`, `jwt.test.ts`, and `http-contract.test.ts` (real HTTP
  requests through the actual Hono app against the shared DB, not mocks).

## What's NOT done (everything else in the plan)

The other 32 routers (diagrams, threats, mitigations, models, invitations,
collaborators, groups, SCIM, OIDC, LDAP, component templates, search,
analytics, attack, approvals, notifications, audit, product downloads/export,
integrations, API tokens, AI config/conversations, MCP, the WebSocket
collaboration endpoint), the AI agent (Pi SDK), MCP OAuth server, rate
limiting, and the full parity test suite are **not ported**. Do not assume
any endpoint works beyond the list above — check `src/routers/` for what
actually exists.

## Running it

Against the docker-compose Postgres (see `../.env` for the port):

```bash
cd backend-bun
bun install
bunx prisma generate
DATABASE_URL="postgresql://salvathreat:salvathreat_dev@localhost:5455/salvathreat" \
  bun run src/main.ts        # listens on :8000 by default, override with PORT=
```

Or via Docker Compose (from `salvathreat-app/`):

```bash
docker compose up -d backend-bun   # listens on :8002 on the host
```

## Testing

```bash
bun test          # needs DATABASE_URL reachable (.env is already set for this repo's dev Postgres)
bun run typecheck
bun run lint
```

`tests/unit/http-contract.test.ts` writes and deletes its own product in the
shared database; it does not touch other data.

## Database

`prisma/schema.prisma` was introspected from the live database with
`prisma db pull`, then hand-corrected (see the comment at the top of that
file and finding #3 in the findings doc) — **do not blindly re-run
`prisma db pull`** without reapplying that fix.

Migration history: Alembic (Python) owns migrations up to
`v7w8x9y0z1a2`; that state is Prisma Migrate's baseline
(`prisma/migrations/0_baseline`), marked applied via
`prisma migrate resolve --applied 0_baseline`. Both `alembic_version` and
`_prisma_migrations` coexist in the database. New migrations after the
baseline should go through `prisma migrate dev`, not Alembic — see the plan's
§2 for why.
