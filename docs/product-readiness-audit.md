# Qveyra product readiness audit

**Review date:** 2026-12-29  
**Review scope:** repository, schema and migrations, route handlers, access guards, customer booking/order flows, admin workspaces, revenue/dashboard, and CI configuration. No production database or live tenant was modified.

## Release decision

**Not ready for a production-readiness claim or a push to `main`.** The current change set builds and its unit suite passes, but the product brief includes customer workflows and booking models that are not present in the current data model. The checks available here do not include database-backed integration tests, browser end-to-end tests, or rendered mobile review. The brief explicitly prohibits pushing known-incomplete functionality.

## Findings by priority

### P0 — Production validation still required

- The customer/order migration has only been schema-validated locally. It has not been applied to a disposable or production-like PostgreSQL database, and migration rollback/recovery has not been exercised. Production data and migration state therefore remain unverified.
- The repository has a unit-test CI workflow, but no end-to-end or responsive browser workflow. Critical checkout, access-control and public booking flows have not been exercised against a database-backed application.

### P1 — Core product workflows are incomplete

- **Booking models:** the schema still models service capacity and concurrent venue count. It has no first-class resource identities, staff calendars, seats, blocked periods, recurring schedules, session enrollment, booking holds, or per-business timezone. Kathmandu time and the default 365-day limit are enforced in code, but those rules are not configurable per business/service.
- **Booking lifecycle:** premature completion is rejected and early completion is explicit, but checkout time, staff actor, cancellation reason, no-show, in-progress/check-in and status history are not persisted. Capacity release after early checkout has no cleaning/turnaround policy.
- **Remote customer use:** the “Customer QR” opens the public catalogue in browse mode. It does not verify a registered customer or enable remote order/booking submission. No OTP delivery integration is configured, so exposing customer-specific actions safely needs a verified identity flow first.
- **Customer records:** tenant-scoped CRUD and duplicate-phone protection exist. Customer history, total spending and booking/order detail views are not implemented; phone canonicalization is not country-aware.
- **Ordering:** table QR ordering is the supported checkout flow. Pickup/delivery, remote customer orders, partial settlement, deposits and refunds are not implemented. The new optional `Order.tableSessionId` is groundwork only.
- **Admin configuration:** there is no booking-model selector or model-specific configuration UI. Businesses cannot configure staff, seats, booking windows, timezone, holidays, buffers or resource turnarounds.
- **Dashboard:** the dashboard and revenue module now use module access and recorded payments, but industry-specific occupancy/check-in/session analytics and all requested outstanding-payment/refund metrics are not available.
- **Mobile and accessibility:** source review found responsive layouts, but no rendered viewport checks at the requested sizes or assistive-technology testing were available.

### P2 — Product and operations improvements

- Customer editing uses browser prompts and the customer list is unpaginated.
- Lint reports 13 existing warnings, including image optimization and React Hook Form compiler compatibility warnings.
- Initial `npm audit` found four high-severity advisories in transitive `deepmerge-ts` and `effect` dependencies and 13 moderate advisories in the broader tree. Exact patched overrides for `deepmerge-ts@8.0.0` and `effect@3.22.1`, plus npm's non-forced compatible fixes, cleared the audit without a Prisma major upgrade.
- The checked-in CI workflow validates lint, types, unit tests, build and Docker packaging; it does not run browser workflows or migration integration tests.

## Changes present in this worktree

- Booking creation rejects expired starts using server time and rechecks the time window under the reservation lock.
- Multi-day reservations participate in occupancy and overlap checks; creation serializes reservations by service across dates.
- Normal completion is blocked before the scheduled end. Early completion is explicit and discount minutes are calculated from server time.
- Booking dates use Kathmandu business time in the public picker and past dates are disabled.
- Added unit coverage for expired times, advance-window bounds, multi-day overlap, and early completion.
- Added tenant-scoped customer records, order/booking customer references, remote-source enums, and a backward-compatible migration. Existing orders/bookings and table sessions are preserved.
- Added customer administration and customer/catalogue QR presentation, dashboard revenue/top-performer presentation, module-aware admin navigation, and order/table checkout guards.

## Verification actually run

- Prisma schema validation: passed.
- Unit tests: 21 files, 127 tests passed.
- TypeScript: `tsc --noEmit` passed after the generated client types were refreshed from the validated schema.
- ESLint: passed with 13 warnings and no errors.
- Production build: passed using dummy database URLs; no live database was contacted.
- `git diff --check`: passed.
- Not run: migration against PostgreSQL, integration tests, browser end-to-end tests, mobile screenshots/viewport checks, or production deployment checks.
- `prisma generate` could not finish on this Windows host because Prisma could not rename its query-engine DLL (`EPERM`). The production app build was run directly with the existing generated client and passed; generation should be confirmed in Linux CI before release.
- Dependency audit: `npm audit fix --ignore-scripts` completed with 0 known vulnerabilities; the registry audit ran after the lockfile update.

## Recommended next release sequence

1. Add an OTP provider and customer identity/session model before enabling remote customer actions.
2. Introduce explicit booking model/resource/session entities through additive migrations, then build model-specific admin configuration and transactional availability services.
3. Add database-backed concurrency, tenant isolation, lifecycle and migration tests.
4. Add browser workflows for catalogue-only, table ordering, customer QR, booking and hybrid businesses; review screenshots at mobile/tablet/desktop widths.
5. Apply migrations in a disposable PostgreSQL environment, verify backups and rollback procedures, then run staging acceptance before considering a `main` push.
