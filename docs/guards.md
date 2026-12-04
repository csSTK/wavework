# Guards

A guard is a project check that must hold right before the push: something the tests don't catch because it only breaks when your branch meets what others pushed in the meantime. wavework is language-neutral, so it ships no guards. You write the command; wavework runs it after every rebase in `next-task-finish` (and after the rebase in `/pr-review`) when the branch changes one of its paths, and stops the push when it fails. Configuration: [config.md](config.md#guards).

The command runs from the worktree root and gets:

- `WAVEWORK_BASE`: the base it was rebased onto, e.g. `origin/dev`
- `WAVEWORK_CHANGED`: the files the branch changes, one per line

Exit 0 passes. Anything else stops the run before the push, with the last lines of the output in the report, so print what is wrong and how to fix it. Agents never edit a guard to make it pass.

## Flyway: clashing or out-of-order versions

Two branches each add `V42__...sql`: both pass their tests, and the second push breaks the base branch. Flyway also refuses a new migration whose version is not above the newest applied one. Save as `scripts/check-migrations.mjs` (Node, no dependencies) and set `DIR`:

```js
// Flyway guard for wavework: fails when two migrations share a version, or when the branch adds a
// migration whose version is not above every version already on the base branch (Flyway would
// refuse it as out of order). Set DIR to your migration folder.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const DIR = 'backend/src/main/resources/db/migration';
const base = process.env.WAVEWORK_BASE ?? 'origin/main';
const version = (f) => /^V([0-9._]+)__.+\.sql$/.exec(f)?.[1].split(/[._]/).map(Number);
const cmp = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

const head = readdirSync(DIR).filter(version);
const onBase = execFileSync('git', ['ls-tree', '--name-only', `${base}:${DIR}`], { encoding: 'utf8' }).split('\n').filter(version);
const problems = [];

const seen = new Map();
for (const f of head) {
  const key = version(f).join('.');
  if (seen.has(key)) problems.push(`duplicate version ${key}: ${seen.get(key)} and ${f}`);
  seen.set(key, f);
}
const max = onBase.map(version).sort(cmp).at(-1) ?? [0];
for (const f of head.filter((f) => !onBase.includes(f))) {
  if (cmp(version(f), max) <= 0) problems.push(`${f} is not above ${max.join('.')}, the newest version on ${base}: renumber it`);
}
for (const p of problems) console.error(p);
process.exit(problems.length ? 1 : 0);
```

```json
{ "name": "flyway-versions", "whenPaths": ["backend/src/main/resources/db/migration/"], "command": "node scripts/check-migrations.mjs" }
```

Liquibase: the same idea for changeset ids; Liquibase has no version order, so checking for duplicate ids is enough.

## Alembic: more than one head

Two branches each add a revision on the same parent, so after the rebase Alembic has two heads and `upgrade head` fails. `alembic heads` only reads the migration scripts, no database needed:

```json
{ "name": "alembic-heads", "whenPaths": ["backend/migrations/"], "command": "cd backend && n=$(uv run alembic heads | grep -c '(head)') && echo \"$n head(s)\" && test \"$n\" -le 1" }
```

The fix is a merge revision (`alembic merge heads`) or re-parenting the branch's revision onto the new head.

## API snapshot

A committed OpenAPI (or GraphQL schema) file that clients are generated from must match the code. Export it and fail on a difference:

```json
{ "name": "openapi-snapshot", "whenPaths": ["backend/src/"], "command": "./scripts/export-openapi.sh && git diff --exit-code -- api/openapi.json" }
```

## File names that differ only in case

`Readme.md` and `README.md` are two files on Linux and one on macOS and Windows, where the checkout breaks:

```json
{ "name": "case-collisions", "whenPaths": ["."], "command": "d=$(git ls-files | sort -f | uniq -di); test -z \"$d\" || { echo \"names differing only in case: $d\"; exit 1; }" }
```
