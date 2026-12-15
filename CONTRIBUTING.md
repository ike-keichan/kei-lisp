# Contributing to kei-lisp

Thank you for your interest in contributing! This document explains how to set
up the project locally and the conventions we follow.

## Development environment

### Prerequisites

- **Node.js** 24 or later (see [`.node-version`](./.node-version))
- **[pnpm](https://pnpm.io/)** (the project uses a pnpm lockfile)
- **[nodenv](https://github.com/nodenv/nodenv)** (recommended for Node.js
  version management)

### Setup

```sh
git clone https://github.com/ike-keichan/kei-lisp.git
cd kei-lisp
pnpm install
```

### Verify your setup

```sh
pnpm typecheck  # Type check (tsc --noEmit)
pnpm check      # Runs format, lint, and spell checks
pnpm test       # Runs the test suite
pnpm build      # Builds for distribution
pnpm start      # Runs the built CLI (REPL)
```

## Project layout

```
src/
├── parser/                  # Source → AST
│   ├── Parser/index.ts (+ index.test.ts)
│   ├── IntStream/
│   └── NextState/
├── runtime/                 # Evaluation engine (eval/apply, env, I/O)
│   ├── Evaluator/
│   ├── Applier/
│   ├── Table/               # Environment frame
│   └── StreamManager/       # I/O stream management
├── value/                   # Lisp value types
│   ├── Cons/
│   ├── InterpretedSymbol/
│   └── Loop/                # Cons iterator
├── interpreter/             # Public facades (library + REPL)
│   ├── LispInterpreter/     # Programmatic interpreter (parse / eval / env)
│   └── Repl/                # Interactive REPL on stdin / stdout
├── errors/                  # Error hierarchy thrown to library users
│   ├── KeiLispError/        # Base for parse/eval failures
│   ├── ParseError/          # Parser failure
│   ├── EvalError/           # Evaluator/Applier failure
│   └── ExitError/           # (exit) signal (sibling of KeiLispError)
├── constants/               # Diagnostic message templates
├── types/                   # Shared TypeScript types (LispValue, ...)
├── cli.ts                   # CLI entry point
└── index.ts                 # Library entry point (named exports)

configs/eslint/              # Per-plugin ESLint configurations
configs/cspell/              # cspell project dictionaries
docs/                        # User-facing language reference
examples/                    # Runnable usage examples (tsx)
```

Code modules live as `<DirName>/index.ts`. Grouping directories
(`parser/`, `runtime/`, `value/`, `interpreter/`, `errors/`) do not have
their own `index.ts`. PascalCase directories are single classes; lowercase
directories group multiple related classes.

## Scripts

| Command              | Description                                |
| -------------------- | ------------------------------------------ |
| `pnpm build`         | Build for distribution (CJS + ESM + types) |
| `pnpm start`         | Run the built CLI                          |
| `pnpm test`          | Run the test suite                         |
| `pnpm test:coverage` | Run the test suite with coverage report    |
| `pnpm test:watch`    | Run tests in watch mode                    |
| `pnpm doc`           | Generate API documentation with TypeDoc    |
| `pnpm typecheck`     | Type check (`tsc --noEmit`)                |
| `pnpm check`         | Run all checks (format / lint / spell)     |
| `pnpm fix`           | Auto-fix format and lint issues            |

## Coding conventions

- **TypeScript**: strict mode + `@typescript-eslint/strictTypeChecked`
- **Formatting**: Prettier (run `pnpm fix:format`)
- **Linting**: ESLint flat config with sonarjs / unicorn / security plugins
- **Spell check**: cspell (see [`cspell.json`](./cspell.json))

Before opening a pull request, please run:

```sh
pnpm typecheck && pnpm check && pnpm test && pnpm build
```

## Testing

Tests are co-located with source files as `src/<ClassName>/index.test.ts` and
run with [vitest](https://vitest.dev/).

Conventions:

- One `describe` block per class (level 1) and per method (level 2)
- `it` descriptions start with a present-tense verb
  (e.g. `"returns 0"`, `"throws TypeError"`, `"is an instance of Error"`)
- One assertion per `it` when feasible
- Add a regression test when fixing a bug

## Branch strategy

kei-lisp bundles several features into one minor (or major) release
using **release-line branches** (`v2.1`, `v2.2`, `v3.0`, ...), then
merges them into `main` at release time. Patch releases go directly through
`feature/*` PRs to `main`. Emergency fixes use `hotfix/*` PRs to `main`.

```
feature/* ──┐
feature/* ──┤── vX.Y (release line) ──→ main ──→ tag vX.Y.0 ──→ npm
feature/* ──┘                          ↑
                                       │ (vX.Y is kept as a permanent snapshot)
                    feature/* ──→ main (patch releases)
                     hotfix/* ──→ main (emergency fixes)
```

| Branch                | Purpose                                                                                                                               | Lifetime               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `main`                | Latest released state. Always tag-ready                                                                                               | Permanent              |
| `vX.Y` (release line) | Integrates multiple features for the next minor or major release. Retained after release as a snapshot of that minor's released state | Permanent (long-lived) |
| `feature/*`           | A single logical change. Targets the active `vX.Y` for minor/major; targets `main` directly for patch releases                        | Until merged           |
| `hotfix/*`            | Emergency fix targeting `main` directly                                                                                               | Until merged           |

All major / minor lines (`v1.0`, `v2.0`, `v2.1`, `v2.2`, ...) are kept
around as snapshots of their released state. There is no separate
`vX` (bare-major) maintenance branch; the `vX.0` branch doubles as the
v(X).0.x maintenance line. The `release.yml` workflow currently only
fires on pushes to `main`, so backporting a patch to an older line
requires either extending the workflow trigger or publishing manually.

### Branch creation responsibilities

| Branch type           | Created by          | When                                                                                                   |
| --------------------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| `vX.Y` (release line) | **Maintainer only** | When planning a minor or major release that bundles 2+ features                                        |
| `hotfix/*`            | **Maintainer only** | When an emergency fix needs to be released immediately                                                 |
| `feature/*`           | Anyone              | Branching from the **active release line** (`vX.Y`) for minor/major, or from `main` for patch releases |

If you are unsure which base branch to target, ask in the PR description
or open a draft PR and the maintainer will guide you.

## Pull request guidelines

1. **Choose the right base branch** and use a descriptive branch name
   (e.g. `feature/add-quasiquote`, `fix/setq-shadowing`):
   - Minor / major: branch from the **active release line** (`vX.Y`)
   - Patch release: branch from **`main`**
   - Emergency fix: use `hotfix/*` branched from **`main`**
2. **Keep changes focused** — one logical change per PR.
3. **Update tests** to cover new behavior or regressions.
4. **Update documentation** (`README.md`, `CHANGELOG.md`, `docs/`) when
   public behavior changes.
5. **Pass all checks** (`pnpm typecheck && pnpm check && pnpm test && pnpm build`).
6. **Commit messages** should follow the existing style:
   `<type>: <description>` (e.g. `fix:`, `feat:`, `docs:`, `test:`,
   `refactor:`, `chore:`). Dependency updates also carry a scope, which
   tells whether the change reaches users:

   | Prefix             | Used for                                 | Needs a release |
   | ------------------ | ---------------------------------------- | --------------- |
   | `fix(deps):`       | Runtime dependencies                     | Yes (patch)     |
   | `chore(deps-dev):` | Development dependencies                 | No              |
   | `chore(deps):`     | GitHub Actions and other tooling updates | No              |

   Dependabot applies these prefixes automatically (see
   [`.github/dependabot.yml`](./.github/dependabot.yml)).

7. **Fill in the PR template** (auto-loaded from
   [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md)).

## Release process

Releases to npm are triggered automatically by pushes to `main`. The
[`Release` workflow](./.github/workflows/release.yml) reads the version
from `package.json`, checks whether a matching `v<version>` tag already
exists, and if not, runs build → check → test → `pnpm publish
--provenance --access public` → creates the `v<version>` tag → creates
a GitHub Release with auto-generated notes. If the tag already exists
the workflow is a no-op, so it is safe to re-trigger.

### When to release

`main` is the development branch, so it may be ahead of the latest
release. The released versions are the `v<version>` tags, and users
install the package from npm, not from `main`.

- **Changes that reach users** (`feat:`, `fix:`, including `fix(deps):`)
  need a release. Record them under `## [Unreleased]` in `CHANGELOG.md`
  when they land, and bump the version when you release.
- **Changes that do not reach users** (`chore:`, `test:`, `docs:`,
  `chore(deps-dev):`, `chore(deps):`) do not need a release of their
  own. They accumulate on `main` and ship with the next release.

### Release status

After every push to `main`, the
[`Release status` workflow](./.github/workflows/release-status.yml) works
out whether there is something to release. While there is, it keeps one
pinned issue, labeled `release-status`, and one release pull request, both
up to date. The issue lists the commits since the latest release, split
into those that need a release and those that do not, and names the next
version. With nothing to release, there is neither an issue nor a pull
request.

A dependency or tooling update can change the published files even when
its commit is a `chore` — a new bundler version, or a lint rule that
rewrites source. So the workflow also builds the package at the latest tag
and at `main` and compares the published files (the entries of `files`
in `package.json`).

The next version is the largest bump among the waiting `feat` / `fix`
commits, or a patch when only the published files changed. Whenever there
is something to release, the workflow keeps **one release pull request**
for that version (branch `release/v<version>`):

- **Opens** it with the version bump and the changelog: what is under
  `Unreleased` moves into the new version's section, and dependency
  updates that changed the published files are listed.
- **Updates** it after every later push to `main`, as long as the next
  version stays the same. The branch gets a new commit on top (it is never
  force-pushed), and the title and body are rewritten.
- **Closes** it, deletes its branch, and opens a new one when the next
  version changes — for example when a `feat` lands while a patch release
  is open. It also closes it when nothing is left to release.

Review the pull request (the changelog section in particular) and
squash-merge it to publish. The maintainer is notified by a comment on the
issue when a release pull request is opened, not each time it is updated.
Do not push your own commits to a release branch: the next update rebuilds
its two files from `main`. Record changes under `Unreleased` in the pull
request that makes them instead.

If a `release/v<version>` branch exists without an open pull request (for
example after closing the pull request by hand), the workflow leaves it
alone and says so on the issue. Delete the branch to let it start again.

The issue is titled after the version the next release would get
(`vX.Y.Z のリリース`), and each release has its own issue. The release pull
request says `Closes #<issue>`, which links the two under "Development"
and closes the issue when the release is merged. The next issue opens
together with the next release pull request, once there is something to
release. If what was waiting goes away, the workflow closes both.

Pull requests opened by the workflow do not trigger CI on their own, so
the workflow starts `CI` and `CodeQL` on the release branch itself,
after opening it and after each update.

### Documentation site

The site on GitHub Pages (API docs) is built from the latest
`v<version>` tag, not from the tip of `main`, so it always describes the
version users can install. The
[`Deploy Pages` workflow](./.github/workflows/pages.yml) runs after each
`Release` run and rebuilds the site from that tag.

To publish from another ref before the next release (for example a
docs-only fix on `main`), run the workflow manually from the Actions tab
and set its `ref` input.

### Maintainer steps

#### Minor / major release

1. On the release-line branch (`vX.Y`), update `CHANGELOG.md` —
   move pending entries under a new
   `## [<new-version>] - <YYYY-MM-DD>` header.
2. Bump `version` in `package.json` to match.
3. Open a PR from the release-line branch to `main`, review, and merge.
4. The release workflow runs automatically on the resulting `main`
   push. No manual tagging required.

#### Patch release

1. Branch `feature/<description>` from `main`.
2. Apply changes, update `CHANGELOG.md`, and bump `version` in `package.json`.
3. Open a PR targeting `main`, review, and merge.
4. The release workflow runs automatically.

### Required configuration

No GitHub secrets are needed. The release workflow uses npm
[Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) with
GitHub Actions OIDC for both authentication and provenance attestation.
The required `id-token: write` permission is already set in the
workflow's `permissions` block.

The npm package side must have a trusted publisher configured for this
repository's `release.yml` workflow. Configure it at
**[npmjs.com/package/kei-lisp/access](https://www.npmjs.com/package/kei-lisp/access)**
→ Trusted Publisher → Add Trusted Publisher, selecting Publisher:
GitHub Actions, this organization/repository, and workflow filename
`release.yml`.

## Reporting issues

When filing a bug report, please include:

- kei-lisp version
- Node.js version
- A minimal Lisp snippet that reproduces the issue
- Expected vs. actual behavior

## License

By contributing, you agree that your contributions will be licensed under the
[MIT License](./LICENSE).
