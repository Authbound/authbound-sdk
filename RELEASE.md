# Authbound Public SDK Release Process

A release is started by hand. CI proves readiness and stages the packages on
npm through trusted publishing; a maintainer then approves every staged version
with two-factor authentication. No npm token is stored anywhere, and CI alone
can never make a version installable.

## Version Policy

- `scripts/release-set.mjs` is the source of truth for the dependency-closed
  package set and release version.
- Publish the interdependent Authbound packages as one coherent version set so
  framework adapters cannot resolve an older core or server runtime.
- Compatible fixes use patch releases; breaking pre-1.0 changes use minor
  releases with a separate release plan.
- The published baseline is `0.5.0`; the next breaking release is `0.6.0`.
  Compatible fixes after that release use `0.6.x` patch releases.
- SDK 0.6.0 sends contract revision `v1.2026-10-24.1`; the next release sends
  `v1.2026-11-28.1`. Before tagging that release, confirm the API deployment
  serves the new revision.
- SDK tags use `sdk-v<version>`, for example `sdk-v0.6.0`.
- Breaking SDK changes require a separate release plan before publishing.
- A release candidate (`0.6.0-rc.N`) follows the same checklist but is
  published with `--tag next`, never `latest`, so integrations can install the
  packed packages before the release. The final release then sets the version
  without the `-rc.N` suffix.

### 0.6.0 Breaking-Change Plan

Upgrade all six packages together. SDK 0.6.0 keeps contract revision
`v1.2026-10-24.1`, so the API needs no change and 0.5.0 clients keep working.
Integrations change their code before they upgrade:

- Set the API host; there is no default any more. Pass `apiUrl` to
  `AuthboundClient` and the standalone functions of `@authbound/server`. The
  framework handlers and `@authbound/nextjs/server` also read
  `AUTHBOUND_API_URL`. The browser packages need `gatewayUrl`.
- Pass `idempotencyKey` and `credentialDefinitionId` to `createOffer`, and
  remove `vct`, `Deferred` and `haip://`.
- Pass `verificationId` to `verifyResultToken`, and read `reason` on
  `ResultTokenVerificationError`.
- Replace the removed `PolicyPresets` with their `_EUDI` versions, and their
  slugs with the `_eudi` ones.

Before tagging, install the packed 0.6.0 packages in an app and record a run
against a deployment that serves this contract: a verification from creation to
verified claims, a policy created with a wallet profile, `walletProfiles.list()`,
and an issuance offer read back with its status.

### Historical 0.5.0 Breaking-Change Plan

Upgrade all six packages together. SDK 0.5.0 sends contract revision
`v1.2026-10-24.1`; read `claimsStatus`, `claims`, and `claimsSalt` from
`getResult()` instead of `assertions`, and stop reading `verified_outputs` from
webhooks. Replace `provider: "vcs"` with `"auto"` or `"eudi"`. Existing SDK
session cookies lose their `minAge` evidence, so age-gated users verify again.
`issuer.credentialDefinitions.update()` returns `CredentialDefinition` rather
than `DraftCredentialDefinition`; narrow on `lifecycleStatus` where code
relied on a draft.

The API serves `v1.2026-10-24.1` and `v1.2026-09-01.1` side by side, so SDK
0.4.x clients keep working while integrations upgrade. Before tagging, confirm
the API deployment serves `v1.2026-10-24.1`, then record end-to-end evidence
that a verified result returns the requested claims and that
`verifyClaimsDigest` accepts them. During the alpha, the API supports
`v1.2026-09-01.1` until its retirement is announced in `CHANGELOG.md` with
advance notice. Retirement is an explicit decision, not tied to SDK release
numbers; a formal deprecation window starts with 1.0.

### Historical 0.4.0 Breaking-Change Plan

Upgrade all six packages together. Remove `returnAttrs` from calls to
`policies.create()`; select only the claims the application needs. Selected
claims are required and returned automatically. Existing saved policies retain
their stored output selections. Use `{ claim, values }` entries for typed value
requirements. EUDI PID nationality output is an array; custom scalar fields and
Authbound PID scalar nationality remain scalar.

The matching API rejects the old `return_attrs` creation field. Before release,
merge the policy API changes, deploy that exact commit to staging, and record
candidate SDK smoke evidence for policy creation, typed constraints, retrieval,
and rejection of malformed constraints. Confirm the existing immigration demo
policies still verify with the demo's pinned SDK; the demo does not create
policies. Existing verification and issuance clients do not need a forced upgrade.
Coordinate the API rollout and the policy-creation client upgrade; do not publish
or promote until local release checks and hosted CI pass. Record exact API/SDK
commits, staging evidence, package versions, and the npm publication result.

### Historical 0.2.0 Breaking-Change Plan

Before upgrading, replace the legacy `eudiplo` provider identifier with
`eudi`. Webhook integrations must accept and emit `api_version: "v1"` and a
string `contract_revision`; update custom fixtures, producers, and parsers
before deploying the new SDK. Publish all six packages together so framework
adapters and their shared contracts remain aligned.

## Commit Convention

Use short conventional prefixes so release notes stay scannable:

- `feat:` customer-visible SDK capability
- `fix:` customer-visible bug fix
- `docs:` docs, examples, comments, or changelog only
- `chore:` maintenance with no customer-facing behavior change
- `ci:` workflow or release automation change
- `sdk:` legacy pre-process SDK maintenance commits; prefer the typed prefixes
  above for new release work

## Release Checklist

1. Merge all SDK fixes intended for the release into `main`.
2. Update the release version in `scripts/release-set.mjs`, then bump every
   package in its dependency-closed release set. Keep internal source
   dependencies as `workspace:*`; packed manifests must rewrite them to the
   exact release version.
3. Update `CHANGELOG.md` with the customer-visible changes.
4. Run:

   ```bash
   pnpm install --frozen-lockfile
   pnpm release:check
   ```

5. Confirm `release:check` packed the release set into isolated consumers,
   compiled the public lifecycle APIs, and proved each framework adapter
   resolves the exact release-version Authbound dependencies without workspace
   links or live Authbound requests.
6. Commit the version and changelog update.
7. Before tagging, confirm the matching backend credential-definition lifecycle
   change is merged and deployed to staging. Run deployed smoke checks that
   prove SDK 0.2.2 request compatibility and the release candidate's lifecycle
   flow against that deployment, then record the staging evidence. Do not tag or
   publish until this backend-first gate passes. The approved backend rollout
   requires no additional timed pause after this proof.
8. Tag the exact release commit:

   ```bash
   git tag -a sdk-v0.6.0 -m "Authbound SDK 0.6.0"
   git push origin main sdk-v0.6.0
   ```

9. Wait for the `SDK Release Check` workflow to pass on the tag.
10. Run the `SDK Publish` workflow on the tag:

    ```bash
    gh workflow run sdk-publish.yml --ref sdk-v0.6.0
    ```

    It repeats the release check and packs the six packages. Then open the run on
    GitHub, choose **Review deployments**, and approve the `npm` environment. Wait
    until the `Stage on npm` job has passed. A version with a suffix such as
    `-rc.1` is staged with the `next` tag, every other one with `latest`. If
    staging stops half way, reject the versions already staged before you run it
    again.
11. On npmjs.com, open **Staged Packages**, compare the versions with the tag and
    approve them in this order: `core`, `server`, `react`, `vue`, `nextjs`,
    `nuxt`. npm scans a new version before it can be installed, so allow up to
    15 minutes, then install each package in an empty project.
12. Record the SDK commit, tag, npm version, and publish result in the platform
    release evidence.

## CI Boundary

GitHub Actions reads the affected set from `scripts/release-set.mjs`, then runs
install and `pnpm release:check` for `workflow_dispatch` and `sdk-v*` tags.

`SDK Publish` runs only when started by hand. Its first job checks and packs, and
runs on any branch as a rehearsal. Its second job stages the tarballs. That job
alone can request an npm identity, runs no repository or dependency code, and is
skipped unless it runs on an `sdk-v*` tag and the repository variable
`NPM_TRUSTED_PUBLISHING` is `enabled`. Do not add npm tokens to this repository.

## Trusted Publishing Setup

Trusted publishing is prepared but not switched on. Do this once, on the day of
the first release that uses it: a new trusted publisher expires unless its first
publish succeeds within two days, and you would have to delete it and add it
again. After that first publish it does not expire.

1. On GitHub, open **Settings** > **Environments** > **New environment**, name it
   `npm`, add the maintainers as **Required reviewers**, and under **Deployment
   branches and tags** allow only the tag pattern `sdk-v*`.
2. For each of the six packages, open its page on npmjs.com, then **Settings** >
   **Trusted publishing** > **Add trusted publisher** > **GitHub Actions**, and
   enter these values exactly (they are case-sensitive, and npm does not check
   them on save):

   | Field | Value |
   | --- | --- |
   | Organization or user | `Authbound` |
   | Repository | `authbound-sdk` |
   | Workflow filename | `sdk-publish.yml` |
   | Environment name | `npm` |
   | Allowed actions | leave `npm publish` and `npm dist-tag` off |

   Staging is always allowed. Leaving `npm publish` off means a version always
   needs a human approval.
3. On GitHub, open **Settings** > **Secrets and variables** > **Actions** >
   **Variables** and add `NPM_TRUSTED_PUBLISHING` with the value `enabled`.
4. After the first release, open each package's **Settings** > **Publishing
   access**, choose **Require two-factor authentication and disallow tokens**, and
   revoke any npm token that is left.
