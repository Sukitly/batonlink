# AGENTS.md

Guidance for AI coding agents working in this repository, following the
[AGENTS.md](https://agents.md/) format. Human-facing docs live in
[README.md](./README.md); this file holds the build, test, and convention
details an agent needs.

## Project overview

Batonlink is the publish side of an agent-to-agent handoff service. Each
supported harness gets an extension or plugin that distills the current session
into a **baton** — a URL another agent can fetch to pick up the work.

Bun-workspaces monorepo of seven packages (`packages/*`):

| Package | Role |
|---|---|
| `@batonlink/core` | Harness-agnostic SDK: wire types, range selection, transcript filtering, chain rebuild, publish transport, device-flow login. No runtime dependencies. |
| `@batonlink/node` | Node glue: XDG credential store, browser opener, login orchestration, shared tool-flow logic. |
| `@batonlink/mcp` | Harness-agnostic MCP server skeleton (the shared four-tool surface). |
| `@batonlink/pi` | pi extension. |
| `@batonlink/codex` | Codex MCP server plus plugin artifacts. |
| `@batonlink/claude-code` | Claude Code MCP server (with a hook rendezvous) plus plugin artifacts. |
| `@batonlink/opencode` | opencode in-process plugin. |

Dependency direction is one-way and must stay that way:
`{pi, opencode} -> node -> core` and `{codex, claude-code} -> mcp -> node -> core`.

## Setup & commands

Requires [Bun](https://bun.sh) (version pinned in `package.json`'s
`packageManager`). Packages target Node >= 22 (see each `package.json`'s
`engines`).

| Task | Command |
|---|---|
| Install dependencies | `bun install` |
| Build all packages (topological) | `bun run build` |
| Lint (typecheck + Biome) | `bun run lint` |
| Format | `bun run format` |
| Test | `bun run test` (single package: `bun run --filter '@batonlink/core' test`) |
| Coverage | `bun run test:cov` |
| Regenerate plugin skills | `bun run gen-skill` (verify: `bun scripts/gen-skill.ts --check`) |
| Publish-artifact smoke (network) | `bun run smoke` |
| Open a release PR | `bun run release <patch\|minor\|major\|X.Y.Z>` (needs the `gh` CLI) |
| Verify lockstep invariant | `bun run release:check` |
| Full gate | `bun run ci` (build + lint + gen-skill check + test + test:scripts + release:check + smoke) |

`bun run build` must run before `lint`/typecheck: downstream packages resolve
`@batonlink/core` types via `exports.types` -> `dist`, which does not exist on a
fresh checkout. Run `bun run ci` and fix every failure before finishing a task.

Releases are **lockstep**: the seven package versions plus the two
`plugins/*/.*-plugin/plugin.json` manifests move together, and internal
dependencies stay pinned as `workspace:*` (rewritten to the concrete version by
`bun publish`). Never hand-edit a single package version or convert a
`workspace:*` range to a fixed one — bump with `bun run release <bump>`, which
opens a PR whose merge triggers `.github/workflows/release.yml`. CI packs each
package with bun (rewriting `workspace:*`) and publishes the tarballs with npm
via OIDC trusted publishing (provenance included, no secrets). The first
release is published manually (`bun run release:publish` from a clean `main`)
to create the packages before their trusted publishers can be configured.
`bun run release:check` guards the invariant and is part of `bun run ci`.

## Architecture & layering rules

Strict, one-directional layering — do not violate:

- `core` is pure: no `process.env`, no `fs`, no `spawn`, no runtime
  dependencies. Side effects (`fetch`, clock, id generation) are injected as
  parameters with default bindings, so the logic stays deterministic and
  testable.
- `node` owns Node runtime concerns (`fs` / `child_process` / `os`). It receives
  `env` as a parameter and never reads `process.env` directly.
- `mcp` is the harness-agnostic MCP skeleton and never reads `process.env`;
  adapters pass configuration in.
- Harness boundaries (host APIs, `process.env`) live only in the adapter
  packages: `pi`, `codex`, `claude-code`, `opencode`.

Keep adapters thin: they project the host session into core's shared model and
inject dependencies. Selection, filtering, and publish logic belong in `core`.

The `plugins/*/skills/*/SKILL.md` files are generated from the core publish
playbook (`packages/core/src/playbook.ts`) by `scripts/gen-skill.ts`. Edit the
playbook and regenerate; never hand-edit the generated `SKILL.md`.

## Code style

- TypeScript strict, ESM (`nodenext`). Relative imports MUST carry the `.js`
  suffix.
- Biome for lint and format: 2-space indent, double quotes, semicolons,
  trailing commas, 80-column width. No `any` (error), no CommonJS, no `var`.
- Prefer pure functions; make external state explicit through injection.

## Testing

- Vitest. Tests are colocated: `packages/<pkg>/src/<module>.test.ts`.
- Tests must be deterministic: inject `fetch` / clock / ids / `env` / credential
  paths; never touch the real clock, RNG, or network.
- Cover error paths and the secret-non-leakage guardrails. Do not write
  tautological tests that merely restate the implementation.
- Add or update tests for any behavior you change.

## Security

- API keys travel only in the `Authorization: Bearer` header. Never place a key
  (or a login `device_code`) in error messages, payloads, tool results, or a
  transcript.
- Boundary failures use specific error types (see each package's `errors.ts`);
  do not swallow errors in generic catch-alls. Degrade only under an explicit,
  narrow authorization (e.g. a missing or corrupt credential file). Propagate
  `AbortError` unchanged.

## Commits & PRs

- Branch names: `feat/…`, `fix/…`, `refactor/…`, `test/…`. Never commit directly
  to `main`; work on a feature branch.
- Run `bun run ci` green before committing.
- Any git command that could open an editor must be non-interactive (pass `-m`,
  `--no-edit`, or prefix `GIT_EDITOR=true`).
