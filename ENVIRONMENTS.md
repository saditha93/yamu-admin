# Staging and live deployment

| Target | Git branch | API | Admin | Install |
| --- | --- | --- | --- | --- |
| Staging | `staging` | `https://api-staging.yamu.taxi` | `https://admin-staging.yamu.taxi` | Expo internal Android APK, marked Staging |
| Live | `main` | `https://api.yamu.taxi` | `https://admin.yamu.taxi` | Store builds |

In each repository work on a feature branch and open a pull request into `staging`. Verify the integrated build there, then promote via a reviewed `staging` → `main` pull request. Use protected branches and required checks when supported by your GitHub plan. Configure Vercel's existing two projects with `main` as Production Branch. Assign staging subdomains to the Preview environment filtered to `staging`. Assign live subdomains only once production cutover is approved. Branch-specific environment variables must include an isolated Supabase project, runtime database credentials, per-environment PIN secret and the matching CORS origin. Keep default preview deployments away from production credentials.

Expo build profiles use Preview for staging and Production for live. Assign staging Rider and Driver identifiers `taxi.yamu.rider.staging` and `taxi.yamu.driver.staging` so the native builds can coexist with the live `taxi.yamu.rider` and `taxi.yamu.driver` builds. Treat all Expo public values as client-readable and keep secret database and provider keys on the backend.

Before promotion, verify HTTPS and readiness on the staging API, sign in to all three roles and finish one trip on two Android devices and Admin. Repeat on weak connectivity and confirm that retries neither assign a second driver nor record extra cash receipts. Keep app/API changes backward compatible during live rollouts. If a release regresses, roll back the deployment and retain database migrations compatible with the previous API. Use the existing Vercel Pro allowance with no paid add-ons.

These URLs describe the target mapping. Deployments and DNS assignments are pending.

[Vercel branch domains](https://vercel.com/docs/domains/working-with-domains/assign-domain-to-a-git-branch) · [Expo app variants](https://docs.expo.dev/build-reference/variants/)
