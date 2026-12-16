# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [4.0.0] - 2026-12-16

### Added

- **`defsystem` and `load-system`.** `defsystem` names a set of Lisp source
  files and the dependencies among them, in the notation of ASDF, and
  `load-system` loads them in dependency order. Files are found from the
  directory of the file that contains the `defsystem` form. (#45)

### Changed

- **BREAKING: `nth` counts from 0**, as in Common Lisp and like `elt`:
  `(nth 0 '(a b c))` answers `a` instead of `nil`. `(setf (nth n x) ...)`
  and other uses of `nth` as a place, such as `incf`, follow. To migrate,
  rewrite `(nth n x)` as `(nth (- n 1) x)`. (#114)
- **BREAKING: `mod` is the remainder of floored division**, as in Common
  Lisp, so its result takes the sign of the divisor: `(mod -1 8)` answers
  `7` instead of `-1`. `//`, the other name of `mod`, follows. Results
  change only when the operands have different signs. To keep the previous
  result, rewrite `(mod a b)` and `(// a b)` as `(rem a b)`. (#114)
- **BREAKING: `setq` assigns to an existing variable outside the current
  scope**, as in Common Lisp and like `setf`. It used to create a new
  variable in the current scope, so `(defun inc () (setq n (+ n 1)))` never
  changed a global `n`. To keep a variable local to a function, bind it with
  `let`. (#119)
- **BREAKING: `Numeric.mod` of the library API floors too**, matching the
  Lisp `mod`. Use the new `Numeric.rem` for the previous result. `Cons#nth`
  of the library API still counts from 1. (#114)
- **Dependency updates.** Built with these updates:

  <!-- cspell:disable -->

  - chore(deps-dev): npm-run-all を npm-run-all2 に替え、警告の出ている間接的な依存を上げる (#113)

  <!-- cspell:enable -->

## [3.1.0] - 2026-12-11

### Added

- **`&optional` and `&rest` now work in lambda lists.** `defun`, `lambda`,
  and `defmacro` bound `&optional` / `&rest` as ordinary parameter names, so
  `(defun f (x &optional (y 2)) (+ x y))` failed with "sizes do not match."
  on `(f 1)` and `(defun g (&rest xs) xs)` returned `2` for `(g 1 2 3)`.
  They now follow Common Lisp: omitted optional parameters take their
  default (or `nil`), with an optional supplied-p variable, and `&rest`
  collects the remaining arguments. Unsupported lambda-list keywords
  (`&key`, `&aux`, `&body`, ...) and malformed `&optional` / `&rest`
  sections signal an error at definition time. (#88)
- **`rem`.** Answers the remainder of truncating division, whose sign
  follows the dividend, as in Common Lisp. (#67)

### Changed

- **Docs: `nth` and `mod` are marked as kei-lisp specific behavior.** `nth`
  counts from 1 (Common Lisp counts from 0), and `mod` truncates toward
  zero like Common Lisp's `rem` (Common Lisp's `mod` rounds toward negative
  infinity). The behavior itself is unchanged; changing it would be a
  breaking change. (#67)
- **Dependency updates.** Built with these updates:

  <!-- cspell:disable -->

  - chore(deps-dev): bump the dev-dependencies group with 6 updates (#101)

  <!-- cspell:enable -->

### Fixed

- **`append` takes any number of lists.** It was defined with two
  parameters, so `(append '(1) '(2) '(3))` answered `(1 2)`: the third and
  later arguments were dropped without an error. `(append)` now answers
  `nil` instead of signaling "sizes do not match." (#91)
- **`reverse` and `append` no longer exhaust the call stack on long lists.**
  Both recursed once per element, so a list of about 900 elements or more
  failed with "Maximum call stack size exceeded". They are now built-in
  functions that run iteratively. (#92)

## [3.0.2] - 2026-11-29

### Changed

- **Internal cleanup only; no behavior changes.** The source was adjusted
  to satisfy newer lint rules, and the bundle is now built with tsdown
  0.23 (previously 0.22). The public API and the interpreter's behavior
  are unchanged: the v3.0.1 test suite passes against this version
  without modification.

## [3.0.1] - 2026-07-06

### Security

- **Restored the dev-dependency security updates that regressed in the
  v3.0.0 release.** `pnpm-lock.yaml` on `main` resolved `vite` 7.3.1 and
  `shell-quote` 1.8.3 even though the v3.0.0 notes (and the
  `vite: >=7.3.5` override) recorded the patched versions — the
  resolutions were lost while reconciling the release branch with the
  Dependabot lockfile updates, reintroducing 6 advisories (1 critical,
  3 high, 2 moderate; all development-only, no runtime dependencies are
  affected). The lockfile is regenerated from a clean resolution
  (`vite` 7.3.6, `shell-quote` 1.9.0, `vitest` 4.1.10) and a
  `shell-quote: >=1.9.0` override now keeps the fix pinned;
  `pnpm audit` reports no known vulnerabilities.

### Fixed

- **Plugin symbols now resolve inside user-defined functions and
  higher-order built-ins.** `Applier` dropped the plugin chain when
  applying a user-defined function (`defun`) and when invoking function
  arguments from `mapcar` / `mapcan` / `reduce` / `every` / `some` /
  `remove-if` / `sort`, so a plugin-provided function (e.g. a drawing
  function from kei-lisp-plugin-graphics) signaled "I could find no
  procedure description" when called from a `defun` body or a passed
  lambda. All
  `Applier.apply` call sites now forward `this.plugins`.
- **`lambda` no longer drops body forms after the first.** The `lambda`
  special form spliced the captured closure environment right after the
  first body form, so `(defun f () form1 form2 form3)` silently evaluated
  only `form1` (the same truncation applied to `lambda` and `defmacro`
  bodies). The environment is now appended after the last body form — the
  layout `defineDerivedLambda` already used — so multi-form bodies run
  every form and return the last value, with tail call optimization still
  applying to the final form.

## [3.0.0] - 2026-07-06

### Security

- Updated vulnerable development-only transitive dependencies flagged by
  Dependabot (no runtime dependencies are affected): `vite` 7.3.1 → 7.3.5
  (high / medium), `esbuild` 0.27.7 → 0.28.1 (low, via pnpm override
  because vite still allows `^0.27`), `markdown-it` 14.1.1 → 14.3.0
  (medium), and `shell-quote` 1.8.3 → 1.9.0 (critical).

### Added

- **CI / tooling aligned with kei-lisp-plugin-graphics** — CodeQL analysis
  workflow (required by the main-branch ruleset), `actionlint` / TypeDoc
  (`--treatWarningsAsErrors`) / `knip` CI jobs, `check:knip` and
  `check:package` (publint + arethetypeswrong) scripts, coverage
  thresholds in `vitest.config.js`, a GitHub Pages workflow publishing
  the TypeDoc API docs, release notes extracted from the CHANGELOG in
  the release workflow, and `.editorconfig`. (#56)
- **Hash tables** — `make-hash-table` / `gethash` / `remhash` /
  `hash-table-count` / `hash-table-p`, with `(setf (gethash key h) value)`
  as a place. Keys compare by identity (`eq`). (#44)
- **Vectors** — `vector` / `make-array` / `aref` / `svref` / `vectorp`,
  printed as `#(1 2 3)`; `aref` / `elt` are `setf` places and `length` /
  `elt` accept vectors. `make-array` takes a positional initial element
  until keyword arguments arrive. (#44)
- **Keyword symbols** — symbols starting with `:` evaluate to themselves
  (CL / Clojure semantics) and work as hash-table keys and `case` keys.
  (#44)
- **Runtime reader and file loading** — `read-from-string` parses a
  string into a form (code as data), and `load` reads, parses, and
  evaluates a `.lisp` file in the global environment. (#44)
- **Test coverage reporting** — new `pnpm test:coverage` script with v8
  coverage configured in `vitest.config.js` (text / html / lcov); CI now
  runs the suite with coverage. `@vitest/coverage-v8` is declared
  explicitly in devDependencies. (#41)
- **Community health files** — `SECURITY.md`, `CODE_OF_CONDUCT.md`, and
  `.github/ISSUE_TEMPLATE/` (bug report / feature request / question),
  ported from kei-lisp-plugin-graphics. (#41)
- **Entry point tests** — the CLI argument handling was extracted into a
  testable `CliApp` class (`--version` / `--help` / unknown-argument /
  REPL fallback covered), and the library's public exports are asserted
  by a new `src/index.test.ts`. (#41)
- **Numeric tower (bignum / rational / float)** — integers are now
  arbitrary precision (BigInt-backed bignum), and a new exact rational
  type is produced by integer division that does not divide evenly
  (`(/ 1 2)` → `1/2`, printed as `n/d`). Exact operands stay exact; any
  float makes the result a float (CL-style contagion). New `rationalp`
  predicate; `Rational` / `Numeric` are exported for library users. (#40)
- **`catch` / `throw` special forms** — dynamic non-local exit with `eq`
  tag matching (CL semantics). An uncaught `throw` signals an `EvalError`
  at the interpreter boundary. (#39)
- **`error` function and `handler-case` special form** — `error` formats
  its message with the `format` directives and signals an evaluation
  error; `handler-case` intercepts it with `error` / `parse-error` /
  `eval-error` clauses (the common subset of CL `handler-case`, Scheme
  `guard`, and Clojure `try`/`catch`). The clause variable is bound to the
  error message string. (#39)
- **Tail call optimization (TCO)** — the last form of a lambda body is
  evaluated in tail position and user-lambda tail calls (including through
  `if`, `cond`, `case`, `when`, `unless`, `progn`, `let`, `let*`, and
  macro expansions) are applied iteratively, so deep tail recursion runs
  in constant stack space. Note: tail-optimized frames do not emit
  trace/spy output. (#39)
- **`case` special form** — dispatches on an evaluated key against
  unevaluated clause keys (single key or key list), with `t` / `otherwise`
  default clauses. (#38)
- **Generalized places (`setf` family)** — new `setf`, `incf`, and `decf`
  special forms. Supported places: symbols, `(car x)`, `(cdr x)`,
  `(nth n x)`, `(elt x n)`, `(getf plist key)`, and `defstruct` field
  accessors. (#38)
- **`defstruct` special form** — defines a structure type represented as a
  tagged list, generating a positional constructor `make-<name>`, a
  predicate `<name>-p`, and per-field accessors that double as `setf`
  places. (#38)
- **`destructuring-bind` special form** — binds nested / dotted patterns
  against a value and evaluates the body in the new scope. (#38)
- **`with-output-to-string` special form** — captures `princ` / `print` /
  `terpri` / `format` output and returns it as a string; output capture is
  managed by `StreamManager` (new `pushCapture` / `popCapture` /
  `writeOutput`). (#38)
- **`getf`, `position`, `remove`, `remove-if` functions** — property-list
  lookup and CL-style sequence helpers (`remove` removes an item; the
  predicate variant is `remove-if`). (#38)

### Changed

- **BREAKING: integers and floats are distinct types.** Integer literals
  evaluate to `bigint` (library API included); literals with a decimal
  point or exponent are floats. `integerp` is now a type-tag check
  (`(integerp 1.0)` → nil), `floatp` matches floats only (the previous
  IEEE 32-bit range check is gone), and `=` compares numerically across
  representations while `eq` distinguishes them. (#40)
- **BREAKING: exact division.** `(/ 1 2)` now yields the rational `1/2`
  instead of `0.5`; exact division by zero signals an error. `floor` /
  `ceiling` / `round` / `truncate` return integers; `length` / `count` /
  `position` / `gc` counters return integers. (#40)
- **`push` / `pop` now accept generalized places** (CL semantics), e.g.
  `(push 7 (cdr x))`, instead of being restricted to symbols. (#38)
- `princ` / `print` / `terpri` / `format` write through
  `StreamManager.writeOutput` so their output can be captured by
  `with-output-to-string`; behavior is unchanged outside a capture. (#38)
- ESLint / cspell now ignore the actual typedoc output directory
  (`docs/typedoc/`) and the coverage output instead of the unused `out/`
  path, aligning the configuration with kei-lisp-plugin-graphics. (#41)

### Removed

- Unused internal diagnostic template `argumentNotSymbol` (dead since
  `push` / `pop` moved to generalized places; flagged by knip). (#56)
- **BREAKING: `doublep`** — a kei-lisp-specific predicate with no
  counterpart in CL / Scheme / Clojure; use `floatp` (type check) or
  `numberp` instead. (#40)

## [2.3.0] - 2026-06-27

### Added

- **Macro mechanism.** New `defmacro` special form defines macros whose
  arguments are received unevaluated; the body is evaluated to produce a
  form that is then evaluated in the caller's environment. Macros are
  detected during evaluation after the special-form check and before the
  plugin / `Applier` fallthrough.
- **Backquote (quasiquote) reader syntax** for building macro expansions:
  - `` `X `` — quasiquote: returns the template `X` with substitutions
  - `,Y` — unquote: replaces with the value of `Y`
  - `,@Z` — unquote-splicing: splices the elements of the list `Z`
  - Nested backquotes raise the level so inner unquotes only fire at the
    matching depth; dotted unquote tails (`` `(a . ,b) ``) are supported.
- **`macroexpand` / `macroexpand-1`** special forms for inspecting
  expansions without evaluating them (`macroexpand-1` expands the
  top-level form once; `macroexpand` repeats until it is no longer a
  macro call). Works with the existing `gensym` to write capture-safe
  macros.
- CI status badge in the README.

### Changed

- **CI now runs across a Node version matrix (24 and 26)** for the
  typecheck / lint / tests / build jobs, aligning verification with the
  declared `engines` range (`node >=24.0.0`).
- The backquote character `` ` `` now denotes quasiquote (previously an
  undocumented alias for `quote`), and the comma `,` is now the unquote
  reader macro (previously a symbol-constituent character at token
  start).
- dependabot PRs are grouped (npm dev / prod, and GitHub Actions) to
  reduce PR noise.
- README example instructions now use
  `node --experimental-strip-types examples/...` instead of the
  uninstalled `pnpm exec tsx`.

### Fixed

- `unquote-splicing` (`,@`) on an improper (dotted) list now signals an
  error instead of silently dropping the dotted tail.
- `typedoc.json` no longer lists the now-exported `Table` /
  `StreamManager` under `intentionallyNotExported`, removing the
  warnings emitted by `pnpm doc`.

## [2.2.0] - 2026-05-28

### Added

- **Plugin mechanism for adding Lisp-callable functions from external
  packages.** Implement `KeiLispPlugin` and register with
  `interpreter.use(plugin)`. The evaluator consults registered plugins
  (in registration order, first match wins) after the special-form
  check and before falling through to `Applier` built-ins. Plugins
  receive already-evaluated arguments and a `PluginContext` that
  exposes `environment` / `streamManager` / `depth` / `eval`, so they
  can recursively re-enter the evaluator (designed so that kei-lisp-web's
  legacy hard-coded graphics hook can be re-implemented as an external
  plugin package).
- New public exports to support plugin authoring: `Evaluator`,
  `StreamManager`, `Table`, and the `KeiLispPlugin` / `PluginContext`
  type definitions.
- Common Lisp-compatible numeric predicates: `evenp` / `oddp` / `zerop`
  / `plusp` / `minusp`. All return `t` / `nil`; non-numbers and (for
  `evenp` / `oddp`) non-integers return `nil` rather than throwing,
  matching the existing `integerp` / `numberp` style.
- Common Lisp-compatible arithmetic functions:
  - `expt` — `(expt B E)` raises B to the exponent E
  - `truncate` / `floor` / `ceiling` — integer rounding (toward zero /
    negative infinity / positive infinity respectively)
  - `min` / `max` — variadic, returns the smallest / largest argument
- Common Lisp-compatible increment / decrement: `1+` / `1-`. Required a
  parser extension: the integer-accumulation state now routes `+` / `-`
  to the symbol state, so `1+` / `1-` / `1+something` parse as symbols
  (matching CL). Exponent sign (`1e+10`) is handled in a different state
  and remains unaffected.
- Higher-order list functions that take a function as the first argument:
  - `reduce` — left-fold with optional initial value (`(reduce fn list)`
    or `(reduce fn list init)`)
  - `every` — t if predicate is non-nil for all elements (vacuous truth
    for empty list)
  - `some` — first non-nil result, or nil
  - `find` — first element equal (`eq`) to item, or nil
  - `mapcan` — map + concatenate the returned lists (non-cons / nil
    results contribute nothing)
  - `sort` — non-destructive sort using a 2-arg predicate

  All accept the positional argument form only; CL's keyword arguments
  (`:test` / `:key` / `:from-end` / `:initial-value` etc.) are not
  supported. See `docs/built-in-functions.md` for per-function
  deviations.

- String functions: `string-upcase` / `string-downcase` / `string-trim` /
  `substring` / `concatenate`. `string-trim` and `concatenate` deviate
  slightly from CL semantics (trim takes no character bag; concatenate
  takes no type designator); see `docs/built-in-functions.md` for
  details.
- Sequence functions that work on both lists and strings: `elt` /
  `subseq` / `count`. `subseq` returns a list when given a list and a
  string when given a string.

### Changed

- **`length` now also accepts strings** (returns code point count) in
  addition to lists. Previously a list-only Lisp lambda; now an Applier
  built-in.
- `format` / `eval` are now also registered in the root environment, so
  they can be referenced as values (`(setq f format)` no longer errors).
  Previously only callable in operator position.
- Restored `extends Object` on the runtime value / parser / interpreter
  classes that had it pre-TS-migration (`Cons`, `InterpretedSymbol`,
  `Loop`, `Parser`, `NextState`, `IntStream`, `Applier`, `Evaluator`,
  `StreamManager`, `LispInterpreter`, `Repl`). Constructors call
  `super()` and `override` is added where TypeScript's
  `noImplicitOverride` requires it (`Cons.toString` / static
  `Cons.toString`, `InterpretedSymbol.toString`, `Table.toString`,
  static `Applier.apply`). Instance behavior is unchanged; the
  static side of each class additionally inherits `Object`'s static
  methods.

### Documentation

- Annotated kei-lisp-specific or non-CL-standard built-ins in
  `docs/built-in-functions.md` with a **(kei-lisp specific)** note so
  users can spot differences from Common Lisp at a glance. Covered
  entries: `=`, `==`, `~=`, `~~`, `//`, `floatp` (range-check semantics),
  `doublep`, `bind`, `exit`, `gc`, `set-allq`. Added a legend explaining
  the convention at the top of the reference.
- `docs/plugins.md` — plugin authoring guide covering the
  `KeiLispPlugin` / `PluginContext` interfaces, dispatch order, and the
  packaging conventions expected for external plugin packages.
- Restored class / field / method JSDoc across the codebase to match the
  pre-TS-migration documentation density. All public classes, fields,
  and methods now carry a one-line English summary with `@param` /
  `@return` tags (no `@type`), matching the `Cons` / `Parser` style.
  TypeDoc output is again exhaustive for `Applier`, `Evaluator`, `Cons`,
  `Parser`, `Table`, `StreamManager`, `LispInterpreter`, `Repl`, `Loop`,
  `IntStream`, `NextState`, `InterpretedSymbol`, and the error family.

## [2.1.0] - 2026-05-26

### Added

- Split `LispInterpreter` into a programmatic interpreter and a separate
  `Repl` class. `Repl` wraps `LispInterpreter` and owns the readline I/O.
- New error types under `src/errors/`:
  - `KeiLispError` — base class for parse / eval failures
  - `ParseError` — thrown by the parser on malformed input
  - `EvalError` — thrown by the evaluator / applier on Lisp-level failures
- Regrouped `src/` directories: `src/interpreter/` (LispInterpreter, Repl)
  and `src/errors/` (KeiLispError family + relocated ExitError).
- `.github/PULL_REQUEST_TEMPLATE.md` for consistent PR descriptions.
- `CONTRIBUTING.md` documents the release-line branch workflow and branch
  creation responsibilities (maintainer-only for version branches).
- Documented the `Cons.isNot*` negation predicates (`isNotCons` /
  `isNotList` / `isNotNil` / `isNotSymbol`) in `docs/api.md`.

### Changed

- **`(gc)` now returns an association list of post-GC memory statistics**
  in bytes: `((heap-used . N) (heap-total . N) (rss . N))`. Use `assoc`
  to extract a specific entry: `(cdr (assoc 'heap-used (gc)))`. Previously
  returned `t`.
- **`LispInterpreter.parse` return type narrowed from `LispValue` to
  `Cons`**. Library users no longer need an `as Cons` cast (the result is
  always a `Cons`, possibly `Cons.nil`, because the source is wrapped in
  an outer list before parsing).
- **Bundler migrated from `tsup` to `tsdown`** (Rolldown-based). `tsup`
  is no longer actively maintained and its README directs new projects to
  `tsdown`. Output layout (`dist/index.js` / `dist/index.cjs` /
  `dist/index.d.ts` / `dist/index.d.cts` / `dist/cli.cjs`) is preserved
  via `fixedExtension: false`, so the `package.json` `exports` field and
  consumers are unaffected.

### Changed (Breaking)

- **Removed `LispInterpreter.run()`** — REPL is now started via
  `new Repl().run()` (import `Repl` from `kei-lisp`).
- **`LispInterpreter.parse` / `eval` / `evalString` / `evalAll` now throw
  on failure** instead of returning `Cons.nil` and writing to stderr.
  Library users should catch `KeiLispError` (or its subclasses
  `ParseError` / `EvalError`); `ExitError` remains a sibling so a
  catch-all `KeiLispError` handler does not swallow `(exit)` requests.
- `Repl.run` catches `KeiLispError` and prints `*** <Name>: <message> ***`
  to preserve the previous interactive behavior; any non-Lisp error
  propagates.
- `ExitError` moved from `src/runtime/ExitError/` to `src/errors/ExitError/`.
  The package-level import (`import { ExitError } from 'kei-lisp'`) is
  unaffected.

## [2.0.0] - 2026-05-22

### Changed

- **Migrated implementation from JavaScript to TypeScript** with strict mode
  and `@typescript-eslint/strictTypeChecked` ruleset
- Restructured source layout into layer-based grouping:
  - `src/parser/` (Parser / IntStream / NextState)
  - `src/runtime/` (Evaluator / Applier / Table / StreamManager / ExitError)
  - `src/value/` (Cons / InterpretedSymbol / Loop)
  - `src/LispInterpreter/` (facade) at root
- Migrated build tool from webpack to tsup (CJS + ESM dual output)
- Migrated package manager from npm + Makefile to pnpm
- Switched Node.js version management to nodenv (requires Node.js >= 24)
- Restructured as npm-publishable package (library + CLI)
- Migrated test framework to vitest with co-located test files
  (`<ClassName>/index.test.ts` per class)
- Switched ESLint to flat config (v10) with sonarjs / unicorn / security plugins
- Moved documentation files to `docs/` directory (atoms / cons /
  built-in-functions / api)
- Translated all source comments and test descriptions to English
- Routed all interpreter diagnostic output to `console.error` (stderr) while
  keeping value/print output on stdout
- Refactored CLI: version is now read from `package.json` via JSON import
  (`resolveJsonModule`); unknown arguments exit with code 1

### Added

- TypeScript type definitions (`.d.ts`)
- `src/index.ts` as library entry point with named exports
- `src/cli.ts` as CLI entry point
- **`LispInterpreter.evalString(source)`** — evaluate a source string and
  return the last expression's result (for programmatic library use)
- **`LispInterpreter.evalAll(source)`** — evaluate multiple expressions and
  return all results as an array
- **`ExitError`** class — thrown when Lisp code calls `(exit)`, allowing
  library consumers to catch and handle gracefully instead of `process.exit()`
- **`Table.toString()`** — returns `"#<Environment>"` (Common Lisp convention)
  instead of the inherited `"[object Map]"`
- **`LispValue`** type alias exported for TypeScript consumers
- Centralized diagnostic message templates in `src/constants/`
- Shared type definitions in `src/types/`
- Runnable usage examples in `examples/` (`basic-eval.ts`, `exit-handling.ts`)
- `CONTRIBUTING.md` with setup, layout, scripts, and PR conventions
- `docs/api.md` with full TypeScript / library API reference
- Comprehensive test suite (12 files, 370 tests) covering all public APIs
  and regression coverage for fixed bugs
- MIT License

### Fixed

- **`InterpretedSymbol.compareTo`** — `charCodeAt` was called without parens
  (returning the function reference and producing `NaN`); fixed to `charCodeAt(0)`
- **`Table.clone`** — `this.keys` was iterated without parens (TypeError on
  call); fixed to `this.keys()`
- **`Table.setIfExit`** — fixed Common Lisp `setq` shadowing violation where
  `(let ((x 1)) (let ((x 2)) (setq x 100)))` would corrupt the outer `x`.
  Now respects lexical scoping correctly.
- **`Applier.format_AUX`** — `~Na` / `~-Na` (width-specified) format directives
  crashed with TypeError due to `value.length()` (calling a property as a method).
  Now functions correctly: `(format "~5a" "hi")` outputs `"hi   "`.
- **Parser** — non-ASCII characters (emoji, Japanese, etc.) in string
  literals are now preserved correctly (changed from `charCodeAt` /
  high-surrogate-only handling to `codePointAt` / Unicode-aware)

### Removed

- **`ramda`** dependency — replaced with standard `Function.prototype.apply`
  and direct method dispatch
- **`expose-gc`** package dependency — replaced with
  `v8.setFlagsFromString('--expose_gc')` + `vm.runInNewContext('gc')`

## [1.0.0] - 2020-12-01

### Added

- Initial release
- Lisp interpreter running in Node.js CLI
