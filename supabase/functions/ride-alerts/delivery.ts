export type Job = {
  job_id: string;
  attempt: number;
  token: string;
  kind: string;
  role: "driver" | "rider";
  expires: string;
  group_id: string;
};
const messages: Record<string, string> = {
  driver_assigned: "Ride accepted. Open Driver for pickup details.",
  driver_completed: "Ride finished. Your earnings have been updated.",
  offer_closed: "This ride offer is no longer available.",
  offer: "New ride offer. Open Driver to respond.",
  searching: "Looking for a driver for your scheduled pickup.",
  reservation_changed:
    "Your reservation could not go ahead. Open Yamu for details.",
  assigned: "A driver accepted your ride.",
  arrived: "Your driver has arrived. Check the vehicle in Yamu.",
  in_progress: "Your trip has started.",
  completed: "Trip completed. Your receipt is available.",
  cancelled: "This ride was cancelled. Open the app for details.",
  verification: "Your verification status changed. Open Driver for details.",
};
export function payload(job: Job, now = Date.now()) {
  const ttl = Math.floor((Date.parse(job.expires) - now) / 1000);
  const body = messages[job.kind];
  if (!body || !Number.isFinite(ttl) || ttl < 1) return null;
  return {
    message: {
      token: job.token,
      notification: {
        title: job.role === "driver" ? "Yamu Driver" : "Yamu",
        body,
      },
      android: {
        priority: "HIGH",
        ttl: ttl + "s",
        restricted_package_name: "taxi.yamu." + job.role + ".staging",
        notification: {
          channel_id: job.kind === "offer" && job.role === "driver" ? "ride-offers-v2" : "rides",
          sound: job.kind === "offer" && job.role === "driver" ? "yamu_offer" : "default",
          tag: job.group_id,
          visibility: "PRIVATE",
        },
      },
    },
  };
}
export async function deliver(
  job: Job,
  project: string,
  access: string,
  send: typeof fetch = fetch,
) {
  const body = payload(job);
  if (!body) return "discard";
  const result = await send(
    "https://fcm.googleapis.com/v1/projects/" + project + "/messages:send",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + access,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    },
  );
  if (result.ok) {
    await result.body?.cancel();
    return "sent";
  }
  const response = await result.json().catch(() => null);
  if (
    response?.error?.details?.some((e: { errorCode?: string }) =>
      e.errorCode === "UNREGISTERED"
    )
  ) return "invalid";
  return "retry";
}

type Credentials = {
  private_key: string;
  client_email: string;
  project_id: string;
};
function encode(data: Uint8Array) {
  return btoa(String.fromCharCode(...data)).replace(/=/g, "").replace(
    /\+/g,
    "-",
  ).replace(/\//g, "_");
}
export async function authorize(service: Credentials) {
  const now = Math.floor(Date.now() / 1000);
  const url = "https://oauth2.googleapis.com/token";
  const encoder = new TextEncoder();
  const segment = (obj: object) => encode(encoder.encode(JSON.stringify(obj)));
  const input = segment({ alg: "RS256", typ: "JWT" }) + "." +
    segment({
      iss: service.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: url,
      iat: now,
      exp: now + 3600,
    });
  const pkcs8 = service.private_key.replace(
    /-----(BEGIN|END) PRIVATE KEY-----|\s/g,
    "",
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pkcs8), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    encoder.encode(input),
  );
  const result = await fetch(url, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: input + "." + encode(new Uint8Array(signature)),
    }),
    signal: AbortSignal.timeout(6000),
  });
  if (!result.ok) throw Error("Messaging authorization failed");
  const { access_token } = await result.json();
  if (!access_token) throw Error("Missing access token");
  return access_token as string;
}
