import { authorize, deliver, type Job } from "./delivery.ts";
const origin = Deno.env.get("SUPABASE_URL");
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const wake = Deno.env.get("PUSH_WAKE_SECRET");
const account = Deno.env.get("FCM_SERVICE_ACCOUNT");
let cached: { token: string; until: number } | undefined;
async function rpc(name: string, params: object) {
  if (!service) throw Error("Missing service key");
  const res = await fetch(origin + "/rest/v1/rpc/yamu_" + name, {
    method: "POST",
    headers: {
      apikey: service,
      Authorization: "Bearer " + service,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw Error("Push database operation failed");
  return res.status === 204 ? null : await res.json();
}
Deno.serve(async (request) => {
  if (
    request.method !== "POST" || !wake ||
    request.headers.get("x-yamu-wake") !== wake
  ) {
    return new Response(null, { status: 401 });
  }
  if (origin !== "https://onbmbkmoukooltyaiarv.supabase.co" || !account) {
    return new Response(null, { status: 503 });
  }
  try {
    const credentials = JSON.parse(account);
    if (!cached || cached.until < Date.now()) {
      cached = {
        token: await authorize(credentials),
        until: Date.now() + 3000000,
      };
    }
    const token = cached.token;
    const jobs: Job[] = await rpc("claim_push", {});
    const outcomes = await Promise.allSettled(jobs.map(async (job) => {
      const outcome = await deliver(job, credentials.project_id, token);
      if (outcome === "retry") throw Error("Retry delivery");
      await rpc("finish_push", {
        job: job.job_id,
        lease: job.attempt,
        outcome,
      });
      return outcome;
    }));
    const failed = outcomes.filter((o) => o.status === "rejected").length;
    if (failed) cached = undefined;
    return Response.json({ claimed: jobs.length, failed }, {
      status: failed ? 503 : 200,
    });
  } catch {
    return new Response(null, { status: 503 });
  }
});
