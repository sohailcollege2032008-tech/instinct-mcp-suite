# Publishing

One version for all four packages: `instinct-mcp-core`, `instinct-transcribe-mcp`,
`instinct-voice-mcp`, `instinct-image-mcp`.

## Normal release

```bash
# 1. bump every package (and the root, for the changelog header)
npm version 0.1.1 --workspaces --no-git-tag-version

# 2. write the new section in CHANGELOG.md, then
git commit -am "release: 0.1.1"
# open a PR, merge it, then on main:
git tag v0.1.1 && git push origin v0.1.1
```

The tag runs `.github/workflows/release.yml`, which:

1. installs, builds, typechecks and runs the 47 offline tests on Node 22,
2. refuses to continue if the tag and the package versions disagree,
3. packs each package and fails if `LICENSE`, `README.md`, `dist/` or
   `package.json` is missing, or if `node_modules` leaked in,
4. publishes in dependency order (core first) with `--provenance`, skipping any
   version that is already on the registry,
5. creates the GitHub release from that version's `CHANGELOG.md` section.

## The one secret

The workflow needs `NPM_TOKEN`: an npm **automation** token (or a granular token
with read-write access to these packages). Add it under
*Settings → Secrets and variables → Actions → New repository secret*.

Without it the workflow still runs and still creates the release page; the
publish step is skipped with a warning. Add the secret and re-run the workflow
with the tag (`workflow_dispatch`) — already-published versions are skipped, so a
re-run is safe.

Provenance is signed through GitHub OIDC (`id-token: write`), so there is no
second secret and the npm page shows the "Built and signed on GitHub Actions"
badge.

## Better than a token: trusted publishing (not yet enabled)

npm is restricting tokens that bypass 2FA — new ones stop being issued for
account changes from **August 2026** and for direct publishing from
**January 2027**. The current granular token (`instinct-suite-ci`, bypass 2FA,
all four packages, expires **2027-02-28**) works today but is a deadline, not a
long-term answer.

Trusted publishing removes the token entirely: GitHub proves the workflow's
identity to npm over OIDC, and `npm publish` signs and uploads with no secret.

**Blocker, and it is a human step:** npm refuses to edit package settings until
the account has 2FA configured, so this needs the account owner:

1. npmjs.com → **Account** → **Two-factor authentication** → enable with an
   authenticator app (save the recovery codes somewhere safe).
2. For each of the four packages: package page → **Settings** → **Trusted
   Publisher** → **GitHub Actions**, then
   - Organization or user: `sohailcollege2032008-tech`
   - Repository: `instinct-mcp-suite`
   - Workflow filename: `release.yml`
   - Environment name: *(blank)*
   - Allowed actions: tick **Allow npm publish** and **Allow npm dist-tag**
3. Then in the workflow: bump npm (`npm i -g npm@^11`, trusted publishing needs
   ≥ 11.5.1), drop `NODE_AUTH_TOKEN`, and delete the `NPM_TOKEN` secret.
4. Verify with a patch release. If it fails, re-add the secret — nothing is lost,
   because already-published versions are skipped on a re-run.

## Publishing by hand

If you must publish from a laptop instead:

```bash
npm run build && npm test
npm run pack:all                  # dry run: what would be in each tarball
npm run publish:all               # core → transcription → voice → image
```

`npm run publish:all` publishes without `--provenance`; prefer the workflow.

## After publishing

- `npx -y instinct-transcribe-mcp --help` must print the help text (npm cache can
  serve a stale tarball for a minute; `--cache /tmp/npmcache` forces a fresh one).
- The three package pages should show the README, the license and the repository
  link; if a README link 404s, npm could not resolve the relative path, so use an
  absolute link to the repo instead.
