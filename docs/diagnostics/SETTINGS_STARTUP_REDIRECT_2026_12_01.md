# Settings refresh redirect

## Cause and boundary

Settings previously redirected whenever `user === null`, including the initial AuthProvider render before Supabase finished restoring the existing session. Navigation to `/auth` then encountered the restored session and sent the user Home. The same authenticated browser reproduced direct `/settings` navigation ending at `/` before this release.

Settings now waits for the existing `authReady` signal before redirecting a null user to the existing `/auth` destination. The auth provider, middleware, token handling, login/logout, profile save code, database schema and policies are unchanged. This is separate from the completed profile repair (827950a, release 87813c9).

## Regression evidence

Eight integration tests exercise the real AuthProvider with Settings while stubbing Supabase transport and navigation:

- Delayed session restoration does not redirect or expose a form before resolution.
- Delayed signed-out resolution still redirects to `/auth`.
- Rejected, returned-error and malformed session initialization retain existing signed-out behavior.
- Token refresh keeps Settings open.
- Genuine sign-out redirects and hides the form.
- A stale initial result does not override a newer restored session.

Before the fix: five tests failed and three passed. After the fix: all eight pass. Full frontend suite: 1,572 tests across 97 files passed. Type-check, lint (four existing warnings), local production build and scoped diff check passed.

The first remote frontend gate stopped on GHSA-ghv9-86vm-4v8m in the pre-existing development-only `cross-spawn` dependency (7.0.6, brought in by ESLint). A separate release-prerequisite commit updates only that lockfile entry to patched 7.1.2. No audit bypass or threshold change is included; the full gates are rerun with the patched dependency.

## Release validation plan

Release only the Settings guard and its tests/documentation through a separate PR. After Railway confirms the exact release, verify direct navigation to `/settings` and repeated reloads in the owner's existing authenticated Chrome session. Confirm the profile form, names and account status remain visible and the URL remains `/settings`. Do not sign the owner out, change credentials or resubmit profile data merely for this routing check. Signed-out and initialization-failure behavior is covered by the focused tests; anonymous server access can be checked independently without disturbing the owner's session.
