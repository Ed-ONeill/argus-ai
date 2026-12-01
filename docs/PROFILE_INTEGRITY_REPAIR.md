# Profile integrity repair — local verification

Final verification: November 30, 2026.

Status: implemented and locally validated; NOT deployed. No production database changes were made. This report does not close production validation.

## Problem and repair

The retained production diagnosis showed a profiles table missing `first_name`, `last_name`, and `onboarding_completed`, together with no owner INSERT policy. Frontend saves could therefore fail while onboarding dismissed itself and stored a browser-global completion flag.

`frontend/supabase/migrations/20261120_profile_integrity.sql` is a targeted, transactional repair. It adds the missing columns, enables authenticated owner insertion under row-level security, and repairs signup profile creation. It fills NULL names from account metadata without replacing existing profile names, display names, avatars, timestamps, IDs, or recorded completion. Existing SELECT/UPDATE policies remain unchanged. It does not modify preferences, research data, credentials, sessions, or auth users.

Onboarding and Settings now check acknowledged owner rows and returned errors, handle transport failures, retain entered values on failure, and allow retry. Onboarding completion is trusted only when recorded in the current user's profile; the legacy browser-global flag is ignored. Untouched preference fields are omitted from saves so returning users' preferences are preserved. Account changes reset the onboarding form and stop subsequent stages of an old save. Name metadata is updated only after required database writes, because metadata changes can immediately hide the parent's name prompt.

Profile backfill no longer reports a failed write as saved locally or replaces an existing surname. Home waits for profile loading, and onboarding dismissal is scoped to the current account. Existing authentication/session handling is unchanged.

## Verification

- Full frontend suite: **1,564 tests passed across 96 files** (`npm test`).
- Focused coverage is included in that suite: profile migration (8 tests), profile persistence UI (14 tests), profile hook (12 tests), and existing profile-load contract (7 tests).
- Type-check: passed (`npx tsc --noEmit --incremental false`).
- Lint: passed, with four existing warnings in ListenHero, MiniPlayer, IntelligenceNetwork, and useProfile.
- Production build: passed (`npm run build`). This is a local build, not a deployment.
- Final tracked source diff whitespace check: passed.

Database tests use an isolated, in-memory PostgreSQL engine (PGlite, a development-only dependency). They reproduce the original column/INSERT failures, apply the actual migration, verify existing-data preservation and repeat application, exercise owner upserts and signup, and deny cross-account access and anonymous writes. They also apply the migration after the repository's fresh schema.

UI tests cover returned errors, thrown failures, empty returned rows, retries, preserved entries, preference/completion failures, untouched preferences, duplicate saves, account switching, signed-out saves, and the metadata-update/unmount race. Hook tests preserve ownership gating and authentication on failed reads/backfills.

These tests model the database side of authentication and mock browser persistence calls. They do not replace a real Supabase/PostgREST integration check or authenticated deployed UI validation.

## Remaining release considerations

1. Before any later approved migration, confirm the live schema, policies, and signup trigger still match the diagnosed baseline and verify a usable backup. The migration intentionally preserves existing policies; it is not a general repair for arbitrary policy drift.
2. Apply only the targeted migration through the approved release process, not the full historical schema file. Deploy the compatible frontend and verify actual authenticated profile saves, retries, signup, onboarding completion, and reload persistence.
3. Users whose earlier completion existed only in the browser flag may see onboarding again. The repair does not invent historical completion. Untouched preferences remain preserved.
4. Profile, preferences, and auth metadata are separate requests. An earlier successful write may remain if a later step fails; the UI retains entries and permits retry rather than claiming the whole operation succeeded or rolling back user data.
5. Dependency audit reports one moderate vulnerable package, the unchanged existing Next.js dependency, covering three advisories. The only dependency added here is development-only PGlite. No framework upgrade was bundled into this repair; dependency remediation remains separate.

## Scope

Changes are limited to the profile migration, profile/onboarding save and load behavior, focused regression tests, and the local database-test dependency. Pre-existing unrelated workspace changes were left outside this repair. No production migration, deploy, push, or live write was performed. Production validation awaits a separately approved release.

Local execution logs: `outputs/profile-fix-tests.log` and `outputs/profile-fix-build.log`.
