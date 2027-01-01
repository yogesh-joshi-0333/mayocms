# Beta release gate

What "beta" means for Mayo, what is in scope, and what must be proven
before a beta is announced. This page reconciles the task list
([TASKS.md](TASKS.md)), the [release checklist](release-checklist.md) and
the [freeze QA checklist](freeze-qa-checklist.md) with the code as of
2027-01-01. A box is only ticked with evidence (see
[qa-evidence.md](qa-evidence.md)); an unticked box means "not proven yet",
not "not built".

## Controlled beta scope

A controlled beta is for a small number of invited or self-selected
testers who keep backups and report problems. It is not a production
launch and not a promise of stability.

In scope for the beta:

- Install, setup wizard, sign-in, writing and publishing, media, themes
  and plugins from trusted sources, backup and restore, and updates
  between beta versions.
- Core content, users and roles, settings, REST API, import, search,
  feeds, redirects, webhooks, scheduled work and background jobs.
- Plugin platform pieces that already exist in code (see the evidence
  table below), for **trusted extensions only**.

Out of scope for the beta (parked, not promised):

- A public third-party extension directory open to unreviewed uploads.
- Payments as a supported production feature: the code exists (below),
  but no gateway has been proven end to end on a real merchant account,
  so beta testers should use test keys only.
- Publishing to npm or pushing a Docker image. Both switches stay off
  until the maintainer turns them on (see
  [release-checklist.md](release-checklist.md), "Switches").
- Any claim of an external security audit. There has been none yet
  (see [SECURITY.md](../SECURITY.md)).

## Trusted extensions only

- **Astro themes run server code in the main Mayo process, without the
  plugin sandbox.** Installing one is trusting its author like Mayo
  itself. Upload, activation, rebuild and duplication need a Super
  Admin. Official catalogue entries must be reviewed and signed
  ([marketplace-review.md](marketplace-review.md)); a signature means a
  person read the code, not that the code is proven safe.
- **Plugins run in a separate process** with Node's permission model
  and a `vm` sandbox, and only with permissions an admin approved.
  That sandbox is defence in depth, not a hardened boundary: it has
  not had an external audit, and a sandbox escape has been found and
  fixed before. Install only plugins from authors you trust.
- Template themes (simple HTML, no server code) are the safest choice.

## Known limitations to state in beta notes

- Mayo is 0.x: a minor version may contain breaking changes.
- No external security audit yet; the plugin sandbox is not hardened
  or independently reviewed.
- Astro themes are trusted code in the main process (above).
- PostgreSQL and MySQL/MariaDB pass the CI suites but are not yet
  proven on many real sites; upgrades between releases are not yet
  proven on real sites either.
- Razorpay support is one-time payments only and has been tested
  against the documented API with a stand-in, not a real account
  ([payments.md](payments.md)). Plugin-provided gateways do not yet
  receive refund events from gateway webhooks.
- Protected plugin downloads are capped at 10 MB per file stored
  through the plugin API.
- S3 direct upload from the admin is not in this version.
- The name and logo use policy is not published yet; the MIT licence
  covers the code, and no separate brand permission is granted or
  implied by this document.

## Implemented in code, previously listed as unfinished

Checked against the code on 2027-01-01. "Implemented" means the code
and its tests exist; it does not mean proven on real sites.

| Area | Evidence in code |
|---|---|
| Plugin payment gateways (register, checkout, webhook, refund) | `services/payments/gateway-registry.ts`, `routes/payments.ts`; tests `plugin-payment-gateways`, `plugin-gateway-checkout`, `plugin-gateway-webhook`, `plugin-gateway-refund` |
| Core Stripe and Razorpay payments | `services/payments/stripe.ts`, `razorpay.ts`, `payment-service.ts`; [payments.md](payments.md) |
| HTML email for plugins, with plain-text twin and layout filter | `services/email/email-html.ts`, `mailer.ts`; tests `email-html`, `email-layout` |
| Protected downloads with signed, short-lived links | `services/plugins/plugin-files.ts`, `routes/downloads.ts`; permission `files:private` |
| Plugin data and template parts for themes | `services/plugins/theme-data.ts`; test `plugin-theme-data` |
| Plugin dependencies (`requires`) and install/activate order | `services/plugins/plugin-dependencies.ts`; test `plugin-dependencies` |
| Plugin schedules and one-off background jobs | `services/plugins/plugin-schedules.ts`; test `plugin-jobs` |
| Core background job queue (claiming, retries, dead letter) | `services/jobs/job-queue.ts`; tests `background-jobs`, `jobs-v2`, `jobs-exactly-once` |
| Membership levels, expiry, level-restricted content | `services/plugins/plugin-members.ts`; tests `plugin-members`, `plugin-members-content` |
| Marketplace catalogue, signatures, licences, revocations | `services/marketplace/marketplace-service.ts`, `package-signing.ts`, `licences.ts`, `revocations.ts`; tests `marketplace*` |
| A busy server no longer switches a plugin off for good | Rest-and-retry with 503 answers in `services/shared/security-scanner.ts`; test `plugin-restart-crash` |
| Licences stored sealed in the database when a secret key is set | `services/marketplace/licences.ts`; test `marketplace-licence-db` |

## Genuinely unfinished or unproven

- [ ] Version bump, changelog dating and tag for the beta release
      (maintainer decision; see [release-checklist.md](release-checklist.md)).
- [ ] A green CI run on the exact `main` commit being released,
      including database suites and smoke tests, with the run recorded.
- [ ] Freeze QA proof: install matrix, update from earlier schema,
      backup/restore wipe test, cross-OS and real-browser smoke
      ([freeze-qa-checklist.md](freeze-qa-checklist.md) sections A–E).
- [ ] 3–5 people install and publish unaided from the public docs.
- [ ] Live demo running the current build, smoke-tested after deploy.
- [ ] Keyboard-only walk through every admin screen (the automated
      accessibility scan covers every screen; the manual walk is open).
- [ ] Signed compiled theme artefacts for hosts that cannot build
      Astro themes, and a live run on such a host.
- [ ] Real-account payment proof for each gateway offered to testers,
      or the beta notes say "test keys only" (the current position).
- [ ] External security audit (planned before 1.0, not a beta blocker
      as long as the beta notes say so plainly).
- [ ] Name and logo use policy published (maintainer decision).

## Go / no-go for announcing the beta

**Go** requires: the version and changelog are cut from a commit with
a recorded green CI run; install, publish, backup/restore and update
are proven on that commit; the beta notes carry the known limitations
above word for word in substance; and no open defect loses data,
blocks install or sign-in, or breaks a security boundary.

**No-go:** any of those defects open, restore failing the wipe test,
or beta wording that claims production readiness, an audit, or safe
untrusted extensions.
