import { db, nextId, rowOf } from "@/lib/db";

/**
 * Database ng site: mga "request a call back", "ask about availability" at
 * mga newsletter subscriber.
 *
 * Firestore (tingnan ang `db.ts`) — iisang database ng website, mobile app at
 * admin: `callback_requests`, `availability_requests` at `subscribers`, may
 * numerong `id`. Node runtime lang ito, kaya `export const runtime = "nodejs"`
 * ang route na tumatawag dito.
 */

export type CallbackInput = {
  firstName: string;
  lastName: string;
  email: string;
  mobile: string;
  postalCode?: string;
  interest: string;
  guests: number;
  timeframe: string;
  callWindows: string[];
  question?: string;
  context?: string;
};

export type CallbackRow = CallbackInput & {
  id: number;
  createdAt: string;
  status: string;
};

/**
 * "Ask about availability" mula sa isang accommodation page.
 *
 * Kusang alam ng page kung aling stay ang tinitingnan, kaya naka-pre-fill
 * ang slug/title — hindi ito pinipili ng bisita. Isang `preferredDate` lang
 * (YYYY-MM-DD mula sa `<input type="date">`), hindi check-in/check-out.
 */
export type AvailabilityInput = {
  accommodationSlug: string;
  accommodationTitle: string;
  preferredDate: string;
  guests: number;
  firstName: string;
  lastName: string;
  email: string;
  mobile: string;
  message?: string;
};

export async function saveCallbackRequest(input: CallbackInput): Promise<number> {
  const id = await nextId("callback_requests");
  await db()
    .collection("callback_requests")
    .doc(String(id))
    .create({
      id,
      created_at: new Date().toISOString(),
      first_name: input.firstName,
      last_name: input.lastName,
      email: input.email,
      mobile: input.mobile,
      postal_code: input.postalCode ?? null,
      interest: input.interest,
      guests: input.guests,
      timeframe: input.timeframe,
      /* Iniimbak bilang isang string: hindi sulit ang hiwalay na listahan
         para sa apat na posibleng halaga. */
      call_windows: input.callWindows.join(", "),
      question: input.question ?? null,
      context: input.context ?? null,
      status: "new",
    });
  return id;
}

export async function saveAvailabilityRequest(input: AvailabilityInput): Promise<number> {
  const id = await nextId("availability_requests");
  await db()
    .collection("availability_requests")
    .doc(String(id))
    .create({
      id,
      created_at: new Date().toISOString(),
      accommodation_slug: input.accommodationSlug,
      accommodation_title: input.accommodationTitle,
      preferred_date: input.preferredDate,
      guests: input.guests,
      first_name: input.firstName,
      last_name: input.lastName,
      email: input.email,
      mobile: input.mobile,
      message: input.message ?? null,
      status: "new",
    });
  return id;
}

/**
 * Nagdaragdag ng subscriber. `true` kung bago, `false` kung naka-subscribe na.
 *
 * Walang UNIQUE sa Firestore: sa iisang transaction hinahanap muna ang email
 * bago gumawa, kaya hindi madodoble kahit sabay ang dalawang pasa. Sa nagpasa,
 * pareho lang ang hitsura — sinasabi pa rin nating salamat.
 */
export async function addSubscriber(email: string): Promise<boolean> {
  const lower = email.toLowerCase();
  const subscribers = db().collection("subscribers");
  const counter = db().collection("_counters").doc("subscribers");
  return db().runTransaction(async (tx) => {
    const [existing, count] = await Promise.all([tx.get(subscribers.where("email", "==", lower).limit(1)), tx.get(counter)]);
    if (!existing.empty) return false;
    const id = Number(count.get("value") ?? 0) + 1;
    tx.set(counter, { value: id });
    tx.create(subscribers.doc(String(id)), { id, created_at: new Date().toISOString(), email: lower, consented: true });
    return true;
  });
}

export async function listCallbackRequests(limit = 100): Promise<CallbackRow[]> {
  const snap = await db().collection("callback_requests").orderBy("created_at", "desc").limit(limit).get();
  return snap.docs.map(rowOf).map((row) => ({
    id: Number(row.id),
    createdAt: String(row.created_at),
    firstName: String(row.first_name),
    lastName: String(row.last_name),
    email: String(row.email),
    mobile: String(row.mobile),
    postalCode: row.postal_code ? String(row.postal_code) : undefined,
    interest: String(row.interest),
    guests: Number(row.guests),
    timeframe: String(row.timeframe),
    callWindows: String(row.call_windows).split(", ").filter(Boolean),
    question: row.question ? String(row.question) : undefined,
    context: row.context ? String(row.context) : undefined,
    status: String(row.status),
  }));
}
