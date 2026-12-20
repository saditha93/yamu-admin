import postgres from "npm:postgres@3.4.7";
import { authorize, deliver, type Job } from "./delivery.ts";
const origin = Deno.env.get("SUPABASE_URL");
const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  prepare: false,
  max: 1,
  idle_timeout: 10,
  connect_timeout: 5,
});
const wake = Deno.env.get("PUSH_WAKE_SECRET");
const account = Deno.env.get("FCM_SERVICE_ACCOUNT");
let cached: { token: string; until: number } | undefined;
Deno.serve(async (request) => {
  if (
    request.method !== "POST" || !wake ||
    request.headers.get("x-yamu-wake") !== wake
  ) {
    return new Response(null, { status: 401 });
  }
  if (origin !== "https://onbmbkmoukooltyaiarv.supabase.co" || !account) {
    return Response.json({ stage: "configuration" }, { status: 503 });
  }
  let stage = "credentials";
  try {
    const credentials = JSON.parse(account);
    stage = "authorization";
    if (!cached || cached.until < Date.now()) {
      cached = {
        token: await authorize(credentials),
        until: Date.now() + 3000000,
      };
    }
    const token = cached.token;
    stage = "queue";
    const jobs = await db.begin(async (sql) => {
      await sql`SET LOCAL ROLE service_role`;
      return await sql<
        Job[]
      >`SELECT job_id,attempt,token,kind,role,expires::text,group_id,language FROM public.yamu_claim_localized_push()`;
    });
    const outcomes = await Promise.allSettled(jobs.map(async (job) => {
      const outcome = await deliver(job, credentials.project_id, token);
      if (outcome === "retry") throw Error("Retry delivery");
      await db.begin(async (sql) => {
        await sql`SET LOCAL ROLE service_role`;
        await sql`SELECT public.yamu_finish_push(${job.job_id},${job.attempt},${outcome})`;
      });
      return outcome;
    }));
    const failed = outcomes.filter((o) => o.status === "rejected").length;
    if (failed) cached = undefined;
    return Response.json({ claimed: jobs.length, failed }, {
      status: failed ? 503 : 200,
    });
  } catch (error) {
    if (
      error instanceof postgres.PostgresError &&
      /^[A-Z0-9]{5}$/.test(error.code)
    ) stage += " " + error.code;
    return Response.json({ stage }, { status: 503 });
  }
});
