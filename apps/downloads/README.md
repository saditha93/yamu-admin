# Yamu Android tester downloads

The standalone Vercel project yamu-test-downloads serves https://downloads.yamu.taxi under the existing saditha93s-projects team. Only this project uses the private yamu-test-apks Blob store. Deploy this directory separately from Dispatch and the booking API. Confirm the linked project before deployment. The site is public, including the two staging packages. Testers authenticate in the apps.

Share /rider and /driver for the page with the relevant card first, or /rider.apk and /driver.apk for direct downloads. Share the stable paths instead of the temporary storage URL. Metadata may lag by 30 seconds. The current version is the highest Android version code per role. Each build has an immutable object path with its SHA-256. The previous build is retained for recovery. If a bad build is published, pause builds, check the previous digest and delete only the faulty object. Installed versions require a newer fixed build for in-place update.

GitHub Actions runs a separate publish job after signing and uploading the artifact. The server verifies the GitHub issuer, audience, repository, event, ref and workflow, then derives version code from the run number. A single-file, size-constrained PUT URL expires in 15 minutes. No permanent storage secret goes to Actions. Restrict write and tag permissions on both repositories. Review changes to workflows and signing scripts before pushing to staging. Do not reset workflow counters.

For initial seeding only, run node --env-file=.env.publish seed.mjs from this folder with the dedicated private store token and the verified local staging APKs at the repository parent. Keep the version numbers in sync with the actual APKs. Never commit local environment files. Run node --test before deploying.

Check the existing Pro usage and transfer budget while distributing. Public downloads consume bandwidth and have no hard download count limit. Remove the public download routes if usage approaches the included allowance. Do not distribute credentials.
