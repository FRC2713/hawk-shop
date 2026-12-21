# Hawk Shop

Manufacturing workflow for Red Hawk Robotics. Release parts from an Onshape Part Studio, track them on a live kanban board, assign work, manage equipment and manufacturing processes, and review completed parts.

Shop uses Astro server-rendered pages and React islands, with Hawk Eye's typography, team marks, semantic colors, and system dark mode. SQLite and uploads live together under `DATA_DIR` in one container.

## Sign-in and CAD access

Sign in through Hawk Suite with the team's Slack workspace account. Onshape is an optional CAD connection, available from the account menu. It is required for importing CAD parts and writing part numbers. Local cards, equipment, processes, assignments, and the board work without connecting Onshape.

The app accepts Suite identity headers only when `HAWK_SUITE_TRUST_PROXY=true`. Run it on an isolated network behind the Suite gateway, which must strip caller identity headers before authorization. Do not publish the trusted app port to an untrusted network. The standalone Compose file binds to loopback by default.

The matching gateway and Compose changes are in [deploy/hawk-suite-auth.patch](deploy/hawk-suite-auth.patch). Apply and verify them in Hawk Suite before deploying this image. This repository does not enable or deploy that patch automatically. See [docs/architecture.md](docs/architecture.md) for the authentication contract and migration details.

## MCP clients

The optional `/mcp` endpoint lets authenticated clients inspect released work, assign Backlog parts to machines, prioritize queues and use the shop workflow. Clients connect through OAuth and Hawk Suite consent, with the same setup as Hawk Eye. Members manage access through Connected apps. MCP tools make no Onshape calls. See [docs/mcp.md](docs/mcp.md) for setup and gateway routing.

## Build instructions

`/instructions` holds step-by-step build instructions, as many sets as the team needs. Paste a link to a released version of an Onshape assembly. Shop reads the assembly, exports its 3D model once per version, and shows it with an explode slider. The browser takes pictures of the whole assembly, each step and each part. There is one step per sub-assembly, innermost first. With `ANTHROPIC_API_KEY` set, Claude writes each step's text from the parts, joints and pictures. Each set has its own "Before you start" text, and each step has a "Changes and additions" box. Both start from the team template. Regenerating never replaces them. See [docs/ONSHAPE.md](docs/ONSHAPE.md#build-instructions) for the Onshape calls this makes.

## Setup

Use Node 24 or later and npm 11.

```bash
npm ci
cp .env.example .env
# Configure the trusted Suite gateway, workspace, issuer, and public APP_URL.
npm run dev
```

The default address is `http://localhost:3000`. Without Suite configuration, the sign-in page explains the missing setup and data endpoints fail closed. There is no development authentication bypass. Tests use disposable databases and synthetic gateway identities.

For CAD access, create an [Onshape API key pair](https://dev-portal.onshape.com/keys) and set `ONSHAPE_ACCESS_KEY` and `ONSHAPE_SECRET_KEY` on the server. Every CAD request uses that Onshape account, so give it access to the robot documents only. `/onshape` shows whether the key pair is configured. An embedded Onshape entry offers a top-level continuation for Suite sign-in while preserving its Part Studio parameters.

Onshape webhooks are optional. With `ONSHAPE_WEBHOOK_SECRET` and `ONSHAPE_WEBHOOK_BASE_URL` set, `POST /api/onshape/webhook` accepts Onshape change notifications and clears that document's cached workspace reads. It is the only route that skips Suite identity, so the gateway must route it to the app without `authorize`. See [docs/ONSHAPE.md](docs/ONSHAPE.md#webhooks) for the Caddy route.

## Configuration

| Variable                                    | Default                                           | Purpose                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `HAWK_SUITE_TRUST_PROXY`                    | `false`                                           | Enable only behind the isolated, trusted Suite gateway                                                                         |
| `HAWK_SUITE_TEAM_ID`                        | unset                                             | Approved Slack workspace ID, required with proxy trust                                                                         |
| `HAWK_SUITE_ISSUER`                         | unset                                             | Suite origin ending in `/`, required with proxy trust                                                                          |
| `MCP_OAUTH_ENABLED`                         | `false`                                           | Enable MCP OAuth connections; requires trusted Suite identity and an HTTPS public origin                                       |
| `APP_URL`                                   | `http://localhost:3000`                           | Browser-facing origin for cookies, login return URLs, and write checks                                                         |
| `HOST` / `PORT`                             | `127.0.0.1` / `3000`                              | Server listener; container listens on `0.0.0.0`                                                                                |
| `ONSHAPE_ACCESS_KEY` / `ONSHAPE_SECRET_KEY` | unset                                             | Optional Onshape API key pair for CAD import and part-number writes                                                            |
| `ONSHAPE_BASE_URL`                          | `https://cad.onshape.com`                         | Onshape stack origin; enterprise stacks use their own subdomain                                                                |
| `ONSHAPE_CACHE_TTL_SECONDS`                 | `86400` with configured webhooks, otherwise `300` | Finite, positive workspace TTL override in seconds; version and microversion parts never expire                                |
| `ONSHAPE_MIN_REFRESH_SECONDS`               | `300`                                             | After a webhook reports a CAD edit, re-read a workspace Part Studio at most once per this many seconds, and only when opened   |
| `ONSHAPE_DAILY_CALL_LIMIT`                  | unset (no limit)                                  | Daily ceiling on Onshape calls (UTC); once reached, reads are served from cache even if stale and uncached requests answer 503 |
| `ONSHAPE_WEBHOOK_SECRET`                    | unset                                             | Optional shared secret for Onshape webhook deliveries                                                                          |
| `ONSHAPE_WEBHOOK_BASE_URL`                  | unset                                             | Public origin Onshape can reach; webhooks need it and the secret                                                               |
| `ANTHROPIC_API_KEY`                         | unset                                             | Optional Claude API key; Claude writes build instruction steps only when it is set                                             |
| `DATA_DIR`                                  | `./data`, `/data` in Docker                       | Database and uploads root                                                                                                      |
| `DATABASE_PATH`                             | `$DATA_DIR/hawk-shop.db`                          | SQLite path override                                                                                                           |
| `UPLOADS_DIR`                               | `$DATA_DIR/uploads`                               | Upload path override                                                                                                           |

## Development and verification

```bash
npm run typecheck
npm run format:check
npm run build
npx playwright install chromium
npm test
npm run start
```

The checks cover Astro and TypeScript, formatting, the production build, Suite access control, manufacturing and equipment API behavior, uploads, live updates, and browser interactions. Tests do not call live Onshape endpoints.

`npm run check:migrations` runs the migration guard and its failure self-tests alone. It applies the real Drizzle journal to disposable empty and seeded databases, checking row counts, retained column values by primary key, temporary tables, foreign keys, and integrity. New tables need rows in `tests/migration-fixtures.ts` using their initial schema. Intentional row or value changes need a migration tag and reason in `scripts/migration-allowlist.ts`; explicit table drops permit only the named table to disappear. The guard also runs as named tests in `npm test`.

The file map and conventions are in [AGENTS.md](AGENTS.md). Before changing UI, read [docs/BRANDING.md](docs/BRANDING.md). Run `npm run generate:onshape-client` only when intentionally refreshing the generated client from Onshape's live specification.

## Data and upgrades

Keep the existing volume when upgrading. The schema, timestamps, card IDs, column IDs, historical users, image paths, and ordered migration history are preserved. New submitters and assignees use verified Suite identities. No database reset is needed.

Edit `src/server/db/schema.ts`, run `npm run db:generate`, and commit the new generated SQL. Never edit a shipped migration. The server applies migrations and seeds missing defaults on boot. `npm run db:migrate` applies migrations without starting the app.

Back up the whole data directory. Stop the app before copying SQLite and its WAL files, or use SQLite's online backup API. Restore the database and uploads together.
