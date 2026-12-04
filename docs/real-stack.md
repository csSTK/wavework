# Real-stack e2e

The browser tests that implementers write per bead (`next-task-e2e`) fake the backend API: fast, parallel, and blind to a backend whose responses changed while the fakes did not. Real-stack tests start your actual backend and database and click through the app with nothing of yours faked. wavework runs them where they pay off:

- **Writing:** with a `stack` in the config, `/text-to-task` adds one last child to every epic with user-visible changes: "Real-stack journey test: <feature>" (label `e2e:real`), depending on every other child. Its implementer writes the spec for the epic's main journey and one error path, against the started stack. No other bead writes real-stack specs.
- **Running:** `next-task-test full` (the finish gate) runs the whole suite when the branch changes `stack.whenPaths`; `/pr-review` always runs it. A test that fails only against the real stack, while the faked-API specs for the same flow pass, is reported as a faked API that drifted from the real one.

wavework knows no language and no framework, so the stack is yours to provide once per project: three commands in `.claude/wavework.json` (see [config.md](config.md#stack)). This page says what they must do. The practical way to build it: run `/text-to-task "Set up the real-stack e2e as docs/real-stack.md of wavework describes"` in your project, run the epic, then add `stack` to the config.

## The contract

All three commands run from the worktree root, one after another under the test `flock` (never two stacks of one repository at once), with `WAVEWORK_RUN` set to the run id, e.g. `epic.rumbo-3aq-trip-sharing`.

**`up`** starts an isolated stack and exits 0 once it is ready to use, non-zero otherwise:

1. **Isolated:** its own compose project name and its own ports, derived from `WAVEWORK_RUN`, so it never touches your dev stack or dev database. Let Docker pick free host ports and write the resulting URL to a file `e2e` reads.
2. **Throwaway database:** fresh on every `up` (a `tmpfs` or an anonymous volume that `down` removes), migrated by the backend's normal migration tool.
3. **Test user:** a seeded user with known credentials the specs log in with. Seed it in the test mode below, never through a migration that also runs in production.
4. **Backend in test mode:** a profile or flag (e.g. `APP_PROFILE=e2e`) that swaps every service outside your backend and database for a fake at the backend's own boundary: the LLM client returns canned answers, geocoding returns fixed coordinates, mail goes to a log or an in-memory outbox, a remote host API is a stub. Specs must never reach a real external service: that is slow, costs money and fails for reasons unrelated to the code. Make sure the profile cannot be enabled in production.
5. **Frontend pointing at that backend:** the built app or a dev server, with `/api` reaching the real backend.

**`e2e`** runs the real-stack suite against the URL `up` wrote. A spec file appended as an argument runs only that spec (the journey bead does this). It must not start its own server and must not fake your API.

**`down`** stops everything `up` started and deletes its data. It runs **every time**, also after a failed `up` or a red suite, so it must cope with a half-started stack and must only touch the stack of its own `WAVEWORK_RUN`.

## Example: docker compose

Everything in one compose file, ports chosen by Docker. `e2e-real/stack.compose.yml`:

```yaml
services:
  db:
    image: postgres:16-alpine
    environment: { POSTGRES_PASSWORD: test, POSTGRES_DB: app }
    tmpfs: [/var/lib/postgresql/data]
    healthcheck: { test: ["CMD", "pg_isready", "-U", "postgres"], interval: 2s, retries: 30 }
  backend:
    build: ../backend
    environment:
      DATABASE_URL: postgresql://postgres:test@db:5432/app
      APP_PROFILE: e2e        # fakes for outside services, seeds the test user, runs migrations on start
    depends_on: { db: { condition: service_healthy } }
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://localhost:8080/health"], interval: 2s, retries: 60 }
  frontend:
    build: ../frontend        # serves the built app and proxies /api to backend:8080
    ports: ["127.0.0.1::80"]  # a free host port, picked by Docker
    depends_on: { backend: { condition: service_healthy } }
```

`scripts/stack.sh`:

```bash
#!/usr/bin/env bash
# scripts/stack.sh up|e2e [spec...]|down. WAVEWORK_RUN names the stack (default "local").
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT="stack-$(printf %s "${WAVEWORK_RUN:-local}" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9' '-' | cut -c1-50)"
ENV_FILE="$(git rev-parse --absolute-git-dir)/$PROJECT.env"
compose() { docker compose -p "$PROJECT" -f e2e-real/stack.compose.yml "$@"; }
case "${1:-}" in
  up)
    compose up -d --build --wait
    echo "BASE_URL=http://127.0.0.1:$(compose port frontend 80 | cut -d: -f2)" > "$ENV_FILE"
    ;;
  e2e)
    shift
    set -a; . "$ENV_FILE"; set +a
    cd frontend && pnpm exec playwright test -c playwright.real.config.ts "$@"
    ;;
  down)
    compose down -v --remove-orphans
    rm -f "$ENV_FILE"
    ;;
  *) echo "usage: $0 up|e2e [spec...]|down" >&2; exit 2 ;;
esac
```

`frontend/playwright.real.config.ts`: its own test folder, no `webServer` (the stack is already up), no API fakes:

```ts
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e-real',
  use: { baseURL: process.env.BASE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
```

Config:

```json
"stack": { "up": "scripts/stack.sh up", "e2e": "scripts/stack.sh e2e", "down": "scripts/stack.sh down", "whenPaths": ["backend/", "frontend/src/"] }
```

Then tell CLAUDE.md where real-stack specs live (`frontend/e2e-real/`), the test user's credentials, and which services the test mode fakes, so the journey bead's implementer can follow it.

## Writing the journey specs

- One spec per epic, named after the feature, covering the main journey plus one error path the backend produces (a validation error, a permission denied).
- Log in as the seeded user through the UI, act through the UI, and check what the backend stored by reloading or navigating and reading it in the UI, not by trusting the screen right after the click.
- Each spec creates its own data and doesn't depend on another spec's leftovers; the database is fresh per run, not per spec.
- Roles, labels and text as selectors, no sleeps: the same rules as the faked-API specs.
