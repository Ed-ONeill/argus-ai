# Dependency security correction — December 1, 2026

Scope: frontend dependency manifests and this release record only. No application,
authentication, profile, backend, theme-matching, clustering or historical-data
changes. TM1b1 and Path 1 production controls remain separate.

## Findings and correction

- Next.js 15.5.28 -> 15.5.29, including its environment/compiler packages.
  Manifest minimum for eslint-config-next also moves to 15.5.29; that version
  and its plugin were already resolved in the previous lockfile.
- ws 8.21.1 -> 8.23.1 through the existing compatible dependency ranges, without
  adding a direct dependency or override. Both Supabase Realtime and the test
  DOM dependency resolve to the patched version. The first patched 8.x release
  is 8.23.0; npm selected the later compatible 8.23.1.

Before the update npm reported one high package finding (ws) and one moderate
package finding (Next.js, covering three advisories). After a clean npm ci,
the complete dependency audit and production-only audit report zero findings.
This is the current advisory result, not a guarantee against unknown issues.

Upstream advisories:

- https://github.com/advisories/GHSA-37g9-w4hg-h9qr
- https://github.com/advisories/GHSA-7qx7-33qx-rqx2
- https://github.com/advisories/GHSA-f3mh-rxg3-f5g2
- https://github.com/advisories/GHSA-pc58-hwjq-p385

Bounded exposure review: ws is a production transitive dependency through
Supabase Realtime, although no application WebSocket server or explicit Realtime
channel use was found. No explicit Edge route-handler runtime was found. The
application is self-hosted and forwards upstream API responses; that warrants
patching the framework rather than assuming deployment-level framing protections.
No exploit was run and no compromise is established. Authentication and proxy
behavior are exercised by the existing regression suite.

## Local gates

- Clean npm ci passed.
- 1,572 frontend tests across 97 files passed.
- Type-check passed with incremental output disabled.
- Lint passed with the same four existing warnings.
- Complete and production-only audits: zero vulnerabilities; tooling gate passes
  with no exemptions.
- Production build passed. Protected-branch CI must pass before promotion.

Only the two dependency manifests and this report belong to the implementation
commit. Pre-existing working changes, including TM1b1 tests, are excluded.
Deployment and authenticated UI validation will be recorded separately after
the exact revision is released. No production semantic control is inferred from
passing dependency checks.
