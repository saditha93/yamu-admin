# Driver verification pilot

Use synthetic images and fictional details in staging. Keep real identity documents out of the test environment. This is a manual review of uploaded photos. It does not check government or insurer records.

1. Sign in to the latest Driver staging APK. Enter the name, registration plate, vehicle make and model, colour and both expiry dates (YYYY-MM-DD). Choose one photo each for the licence, registration and insurance. Submit for review.
2. Sign in to the staging dispatch console with MFA. Open **Driver & vehicle verification**, refresh and select the application. Compare name, vehicle details, plate and validity with the documents. If any details are unclear, write a specific driver-visible note and choose **Request corrections**. The driver submits all three photos again.
3. Open and check every document to enable **Approve driver & vehicle**. Verify the driver appears under eligible drivers. The Driver app refreshes automatically in the foreground.
4. For suspension, select the approved record, give a reason and choose **Suspend approval**. Existing assigned rides can finish. New offers are blocked, open offers expire and presence is removed. Reopening requires a reason and a fresh review. Expired licence or insurance blocks new rides after the last valid day in Sri Lanka.
5. Only one current application per driver and one approved driver per normalized plate are supported. For a vehicle change, suspend, reopen and request corrections. For an expired record the driver can resubmit directly.

Apply migration 006 before deploying the API. The API stores only the current image set in the private database. Review transitions are recorded separately. The APK download host has no role in document handling. Monitor storage and bandwidth during the pilot. Before real onboarding, establish retention and deletion controls including backups, reviewer permissions, applicable licensing and privacy requirements, and support for vehicles shared by multiple drivers.
