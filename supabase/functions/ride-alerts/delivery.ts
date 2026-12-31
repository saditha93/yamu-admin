export type Job = {
  job_id: string;
  attempt: number;
  token: string;
  kind: string;
  role: "driver" | "rider";
  expires: string;
  group_id: string;
  language?: "en" | "si" | "ta";
};
const messages: Record<string, string> = {
  driver_assigned: "Ride accepted. Open Driver for pickup details.",
  driver_completed: "Ride finished. Your earnings have been updated.",
  offer_closed: "This ride offer is no longer available.",
  offer: "New ride offer. Open Driver to respond.",
  requested: "Your driver could not continue. We are looking for another driver.",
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
const translated: Record<string, readonly [string,string]> = {
  driver_assigned: ["ගමන පිළිගෙන ඇත. නංවා ගැනීමේ විස්තර සඳහා යෙදුම විවෘත කරන්න.", "பயணம் ஏற்கப்பட்டது. ஏற்றும் விவரங்களுக்கு செயலியைத் திறக்கவும்."],
  driver_completed: ["ගමන අවසන්. ඔබේ ඉපැයීම් යාවත්කාලීන කර ඇත.", "பயணம் முடிந்தது. உங்கள் வருமானம் புதுப்பிக்கப்பட்டது."],
  offer_closed: ["මෙම ගමන් ඉල්ලීම තවදුරටත් ලබාගත නොහැක.", "இந்தப் பயணக் கோரிக்கை இனி கிடைக்காது."],
  offer: ["නව ගමන් ඉල්ලීමක්. පිළිතුරු දීමට යෙදුම විවෘත කරන්න.", "புதிய பயணக் கோரிக்கை. பதிலளிக்க செயலியைத் திறக்கவும்."],
  requested: ["රියදුරුට ගමන ඉදිරියට ගෙන යා නොහැක. වෙනත් රියදුරෙකු සොයමින් සිටිමු.", "உங்கள் ஓட்டுநரால் தொடர முடியவில்லை. வேறொரு ஓட்டுநரைத் தேடுகிறோம்."],
  searching: ["කලින් වෙන් කළ ගමන සඳහා රියදුරෙකු සොයමින්.", "முன்பதிவு செய்த பயணத்திற்கு ஓட்டுநரைத் தேடுகிறோம்."],
  reservation_changed: ["වෙන් කළ ගමන සිදු කළ නොහැක. විස්තර සඳහා Yamu විවෘත කරන්න.", "முன்பதிவு செய்த பயணம் நடைபெறாது. விவரங்களுக்கு Yamu செயலியைத் திறக்கவும்."],
  assigned: ["රියදුරෙකු ඔබේ ගමන පිළිගෙන ඇත.", "ஓட்டுநர் உங்கள் பயணத்தை ஏற்றுக்கொண்டார்."],
  arrived: ["රියදුරු පැමිණ ඇත. Yamu යෙදුමෙන් වාහනය තහවුරු කරන්න.", "ஓட்டுநர் வந்துவிட்டார். Yamu செயலியில் வாகனத்தைச் சரிபார்க்கவும்."],
  in_progress: ["ඔබේ ගමන ඇරඹී ඇත.", "உங்கள் பயணம் தொடங்கியது."],
  completed: ["ගමන අවසන්. ඔබේ රිසිට්පත ලබාගත හැක.", "பயணம் முடிந்தது. உங்கள் ரசீது கிடைக்கிறது."],
  cancelled: ["ගමන අවලංගුයි. විස්තර සඳහා යෙදුම විවෘත කරන්න.", "பயணம் ரத்தானது. விவரங்களுக்கு செயலியைத் திறக்கவும்."],
  verification: ["තහවුරු කිරීමේ තත්ත්වය වෙනස් වී ඇත. විස්තර සඳහා යෙදුම විවෘත කරන්න.", "சரிபார்ப்பு நிலை மாறியுள்ளது. விவரங்களுக்கு செயலியைத் திறக்கவும்."],
};
export function payload(job: Job, now = Date.now()) {
  const ttl = Math.floor((Date.parse(job.expires) - now) / 1000);
  const copy = translated[job.kind];
  const body = (job.language === "si" ? copy?.[0] : job.language === "ta" ? copy?.[1] : undefined) ?? messages[job.kind];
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
