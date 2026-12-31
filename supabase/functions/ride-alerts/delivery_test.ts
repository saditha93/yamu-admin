import { deliver, type Job, payload } from "./delivery.ts";
const job: Job = {
  job_id: "job",
  attempt: 1,
  token: "test",
  kind: "offer",
  role: "driver",
  expires: new Date(Date.now() + 45000).toISOString(),
  group_id: "group",
};
function check(v: boolean) {
  if (!v) throw Error("Unexpected delivery behavior");
}
Deno.test("offers target only staging Driver and expire with the offer", () => {
  const p = payload(job, Date.parse(job.expires) - 12300)!.message;
  check(
    p.android.ttl === "12s" && p.android.notification.channel_id === "ride-offers-v2" && p.android.notification.sound === "yamu_offer" &&
      p.android.restricted_package_name === "taxi.yamu.driver.staging",
  );
  check(payload(job, Date.parse(job.expires)) === null);
});
Deno.test("Rider messages contain no trip details or arbitrary event text", () => {
  for (
    const kind of [
      "searching","requested",
      "reservation_changed",
      "assigned",
      "arrived",
      "in_progress",
      "cancelled",
      "completed",
    ]
  ) {
    const p = payload({ ...job, role: "rider", kind })!.message;
    check(
      p.android.restricted_package_name === "taxi.yamu.rider.staging" &&
        !/\d/.test(p.notification.body),
    );
  }
  check(payload({ ...job, kind: "arbitrary" }) === null);
});
Deno.test("discard only confirmed invalid tokens and retry provider outages", async () => {
  for (
    const [status, code, outcome] of [
      [200, "", "sent"],
      [404, "UNREGISTERED", "invalid"],
      [429, "", "retry"],
      [503, "", "retry"],
    ] as const
  ) {
    const mock = async () =>
      Response.json({ error: { details: [{ errorCode: code }] } }, { status });
    check(
      await deliver(job, "project", "token", mock as typeof fetch) === outcome,
    );
  }
});

Deno.test("both localized catalogs cover every ride notification", () => {
  const kinds = ["driver_assigned","driver_completed","offer_closed","offer","searching","requested",
    "reservation_changed","assigned","arrived","in_progress","completed","cancelled","verification"];
  const now = Date.parse(job.expires)-1000;
  for (const kind of kinds) {
    check(/[\u0D80-\u0DFF]/u.test(payload({...job,kind,language:"si"},now)!.message.notification.body));
    check(/[\u0B80-\u0BFF]/u.test(payload({...job,kind,language:"ta"},now)!.message.notification.body));
    check(payload({...job,kind},now)!.message.notification.body === payload({...job,kind,language:"en"},now)!.message.notification.body);
  }
});
