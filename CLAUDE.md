# firebase-kit

Monorepo for the published `firebase-kit-*` packages.

Never open a pull request for, or merge into another branch, any branch whose tree contains `.mise/`, because that work is still in flight. Run `/mise:next` on that branch to finish it first.

## Releasing

`.github/workflows/publish.yml` computes the version with
`conventional-changelog` **from commit footers only**, and merges are squashed —
so the single squashed commit message decides the release. A breaking change
(replaced peer range, removed or renamed `exports` subpath, dropped peer) must
carry a `BREAKING CHANGE:` footer, or it publishes as a minor or patch; `!`
after the type is optional and not enough on its own. All three packages are
versioned together by `yarn workspaces foreach --all version`, so every package
takes the same major.

## Documentation conventions

- READMEs never restate a dependency's version range. `peerDependencies` is the
  only copy anything enforces; point readers at
  `npm info <pkg> peerDependencies` instead.
- Every install command block in a README shows the npm form and the yarn form
  (`# or`), and the surrounding prose stays package-manager neutral.

## Test file conventions

- In a test file, `vi.mock` calls sit directly below the imports, with
  `vi.hoisted` state above them and every other declaration below.
- Tests are Vitest, colocated with their source as `src/<name>.test.ts`. Every
  new source file has one, unless `## Test exceptions` covers it.
- Tests needing a live Firestore/Auth emulator are named
  `src/<name>.emulator.test.ts` and run as a separate vitest project via
  `firebase emulators:exec` against project `demo-admin-tests`. Only
  `firebase-kit-admin` has them, and `yarn test` runs them along with the unit
  tests.
- Shared fixtures live in `src/__test__/` and module shims in
  `src/__mocks__/<module>/index.ts`, including shims for third-party packages
  and their transitive dependencies. Never inline a `vi.mock` factory in the
  setup file.
- vitest does not auto-apply a `__mocks__` folder to a node_modules package, so
  each test file that wants the shim calls a bare `vi.mock('<module>')` itself.
  `vi.setup.ts` carries that call only for a shim every test in the project
  needs, like `idb-keyval`.
- Every vitest project sets `mockReset: true`, which restores the implementation
  a shim handed to `vi.fn(actual.x)`, so a shim spy needs no per-test re-arming.
  A test that installs its own fake must do it in `beforeEach` rather than at
  module scope.
- Changed behavior has a test that fails without the change.

## Test exceptions

- No e2e or browser infrastructure exists, because these are library packages
  with no UI. Verify with unit tests, emulator tests and manual verification.
- The repo's own tests import source directly, so they cannot exercise
  consumer-facing wiring (README snippets, package `exports`, the publish
  workflow). Verify it by packing the tree with **`yarn pack`** into a throwaway
  consumer project outside the repo and running the documented snippets
  verbatim, each block extracted to the path in its header comment. Reading the
  snippets is not verification.
- Never use `npm pack` for that. Only Yarn's packer rewrites the `workspace:`
  protocol to a concrete version, so an npm-packed tarball of a dependent
  package is uninstallable.

## Code and prose conventions

- One exported function per file, and the file is named after it. A file whose
  one function is a factory may be named after the function it builds, so
  `getDoc.ts` exports `createGetDoc`. Constants files and type exports are
  exempt.
- Types, enums and module-level constant values are PascalCase, never ALL_CAPS.
  Everything else is camelCase, functions included.
- No leftover debug code, meaning print, console and debugger statements or
  commented-out code.
- Every comment explains why, or a non-obvious what. None restates the code.
- No colons, semicolons, or em-dashes inside comment or doc prose. Split into
  two sentences, or join with a comma, `so`, or `because`. A colon that
  introduces a code block, a table, or a list is fine.
