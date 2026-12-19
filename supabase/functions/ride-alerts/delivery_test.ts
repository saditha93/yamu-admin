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
      "searching",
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
