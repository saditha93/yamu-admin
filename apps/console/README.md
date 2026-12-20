# yamu.taxi Dispatch console

React and Vite. Run `npm ci` and `npm run dev` with a local `.env` based on `.env.example`. For a hosted deployment set the Vercel Root Directory to `apps/console` and provide the matching API and Supabase public configuration. Staff sign in with an approved account and a verified TOTP factor. Sessions remain in memory and refresh when needed.

The first console displays the latest ride queue and lets staff send a driver offer. The eligibility list reflects account approval and active assignment. It will use online presence once Driver location ingest is implemented. The console refreshes snapshots every five seconds while visible and labels the last successful update during a connection failure.


## Product design

The workspace’s `design-prototypes/` directory is the source for screens, SVGs,
colors and interaction motion. Update the prototype before changing a design.
Run `node design-prototypes/sync-assets.mjs` from the shared workspace when
updating its assets and commit the regenerated files with the app changes.
