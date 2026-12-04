import { randomBytes } from "node:crypto";
import type { DocumentData, DocumentReference } from "firebase-admin/firestore";
import { db } from "@/lib/db";
import { COURSE, VILLA_NIGHTS, occupiedSlots, type AddonId, type Holes, type Tee } from "@/lib/golf-booking";
import { cancelledEmail, confirmedEmail, emailGuest } from "@/lib/booking-emails";
import { notifyConfirmed } from "@/lib/push";

/**
 * Mga tee-time reservation at ang kasamang gabi sa Villa Del Rey.
 *
 * WALANG DOBLENG BOOKING. Ang bawat sinasakop na slot (kasama ang crossover)
 * ay isang document sa `tee_locks` na ang ID ay `petsa_tee_oras`; ang bawat
 * villa unit sa isang gabi ay document sa `villa_locks` (`gabi_bahay_unit`).
 * Sa iisang Firestore transaction binabasa ang mga lock at ginagawa ang
 * reservation: kapag sabay na nag-book ang dalawa, isa lang ang makakalusot —
 * ang pangalawa ay makikitang may lock na at tatanggihan.
 *
 * HOLD. Ang bagong reservation ay `held` sa `COURSE.holdMinutes` habang
 * nagbabayad ng downpayment. Kapag hindi nabayaran, nagiging `expired` ito at
 * binubura ang mga lock — bukas ulit ang slot. `confirmed` kapag bayad na.
 *
 * DATABASE: Firestore (tingnan ang `db.ts`) — iisa ang database ng website,
 * mobile app at admin. `tee_reservations/{id}` (numerong id), at laging
 * tahasang binubura ang mga lock kapag natapos ang reservation.
 */

export type ReservationStatus = "held" | "confirmed" | "expired" | "cancelled";

export type Reservation = {
  id: number;
  code: string;
  createdAt: string;
  date: string;
  tee: Tee;
  time: string;
  holes: Holes;
  players: number;
  playerNames: string[];
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  memberId: number | null;
  addons: Partial<Record<AddonId, number>>;
  villaSlug: string | null;
  amountTotal: number;
  amountDeposit: number;
  status: ReservationStatus;
  holdExpiresAt: string;
  paymentSessionId: string | null;
  paymentRef: string | null;
  paidAt: string | null;
};

export type NewReservation = Omit<
  Reservation,
  "id" | "code" | "createdAt" | "status" | "holdExpiresAt" | "paymentSessionId" | "paymentRef" | "paidAt"
>;

const reservations = () => db().collection("tee_reservations");
const teeLocks = () => db().collection("tee_locks");
const villaLocks = () => db().collection("villa_locks");

const teeLockId = (date: string, tee: number, time: string) => `${date}_${tee}_${time}`;
const villaLockId = (night: string, house: string, unit: number) => `${night}_${house}_${unit}`;

/* JSON na text (mula sa lumang SQL) o mismong array/object (Firestore). */
const parsed = <T,>(value: unknown, fallback: T): T =>
  value == null ? fallback : typeof value === "string" ? (JSON.parse(value) as T) : (value as T);

function toReservation(row: DocumentData): Reservation {
  const text = (value: unknown) => (value == null ? null : String(value));
  return {
    id: Number(row.id),
    code: String(row.code),
    createdAt: String(row.created_at),
    date: String(row.date),
    tee: Number(row.tee) as Tee,
    time: String(row.time),
    holes: Number(row.holes) as Holes,
    players: Number(row.players),
    playerNames: parsed<string[]>(row.player_names, []),
    contactName: String(row.contact_name),
    contactEmail: String(row.contact_email),
    contactPhone: String(row.contact_phone),
    memberId: row.member_id == null ? null : Number(row.member_id),
    addons: parsed<Partial<Record<AddonId, number>>>(row.addons, {}),
    villaSlug: text(row.villa_slug),
    amountTotal: Number(row.amount_total),
    amountDeposit: Number(row.amount_deposit),
    status: String(row.status) as ReservationStatus,
    holdExpiresAt: String(row.hold_expires_at),
    paymentSessionId: text(row.payment_session_id),
    paymentRef: text(row.payment_ref),
    paidAt: text(row.paid_at),
  };
}

/* Isang beses bawat process (at bawat hot reload, dahil module-level).
   Kapag pumalya, susubukan ulit sa susunod na tawag. */
let ready: Promise<void> | null = null;

function prepared(): Promise<void> {
  ready ??= rebuildLocksIfRuleChanged().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

/**
 * Kapag nagbago ang patakaran ng pagsakop (`exclusiveNines`, tagal ng nine),
 * binubuo ulit ang `tee_locks` mula sa mga aktibong reservation — kung hindi,
 * ang mga lumang booking ay may lumang hugis ng lock at may makakapasok sa
 * oras nila. Mas naunang booking ang nauuna kapag nagbanggaan.
 */
async function rebuildLocksIfRuleChanged() {
  /* `version`: itaas kapag binago ang LOHIKA ng occupiedSlots (hindi lang ang
     mga setting), para mabuo ulit ang mga lock ng lumang booking. */
  const rule = JSON.stringify({
    version: 2,
    exclusive: COURSE.exclusiveNines,
    turn: COURSE.turnMinutes,
    duration: COURSE.durationMinutes,
    step: COURSE.lockIntervalMinutes,
  });
  const meta = db().collection("booking_meta").doc("lock_rule");
  if ((await meta.get()).get("value") === rule) return;

  const [active, existing] = await Promise.all([
    reservations().where("status", "in", ["held", "confirmed"]).get(),
    teeLocks().get(),
  ]);
  const writes: ((batch: FirebaseFirestore.WriteBatch) => void)[] = existing.docs.map((doc) => (batch) => batch.delete(doc.ref));
  const claimed = new Set<string>();
  for (const doc of active.docs.sort((a, b) => Number(a.get("id")) - Number(b.get("id")))) {
    const row = doc.data();
    for (const slot of occupiedSlots(Number(row.tee) as Tee, String(row.time), Number(row.holes) as Holes)) {
      const id = teeLockId(String(row.date), slot.tee, slot.time);
      if (claimed.has(id)) continue;
      claimed.add(id);
      writes.push((batch) =>
        batch.set(teeLocks().doc(id), { date: String(row.date), tee: slot.tee, time: slot.time, reservation_id: Number(row.id) }),
      );
    }
  }
  writes.push((batch) => batch.set(meta, { value: rule }));
  /* Hanggang 500 na pagsulat bawat batch sa Firestore. */
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db().batch();
    writes.slice(i, i + 400).forEach((write) => write(batch));
    await batch.commit();
  }
}

/**
 * Tinatapos ang reservation (`expired` o `cancelled`) at binubura ang lahat ng
 * lock nito — iisang transaction. `null` kapag hindi na tugma sa `stillApplies`
 * (hal. naunahan ng bayad o ng ibang request).
 */
async function endReservation(
  ref: DocumentReference,
  status: "expired" | "cancelled",
  stillApplies: (row: DocumentData) => boolean,
): Promise<DocumentData | null> {
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || !stillApplies(snap.data()!)) return null;
    const id = Number(snap.get("id"));
    const [tee, villa] = await Promise.all([
      tx.get(teeLocks().where("reservation_id", "==", id)),
      tx.get(villaLocks().where("reservation_id", "==", id)),
    ]);
    tx.update(ref, { status });
    for (const doc of [...tee.docs, ...villa.docs]) tx.delete(doc.ref);
    return { ...snap.data(), status };
  });
}

/** Lumipas na ang hold nang hindi nabayaran → `expired`, at buksan ulit ang slot. */
async function releaseExpired(): Promise<void> {
  await prepared();
  const now = new Date().toISOString();
  const held = await reservations().where("status", "==", "held").get();
  const stale = held.docs.filter((doc) => String(doc.get("hold_expires_at")) < now);
  await Promise.all(
    stale.map((doc) => endReservation(doc.ref, "expired", (row) => row.status === "held" && String(row.hold_expires_at) < now)),
  );
}

/** Mga sinasakop na slot sa isang petsa (held o confirmed). */
export async function bookedSlots(date: string): Promise<{ tee: Tee; time: string }[]> {
  await releaseExpired();
  const snap = await teeLocks().where("date", "==", date).get();
  return snap.docs.map((doc) => ({ tee: Number(doc.get("tee")) as Tee, time: String(doc.get("time")) }));
}

/** Ilang unit pa ang bakante kada bahay para sa gabi ng `night`. */
export async function villaVacancies(night: string): Promise<Record<string, number>> {
  await releaseExpired();
  const snap = await villaLocks().where("night", "==", night).get();
  const used = new Map<string, number>();
  for (const doc of snap.docs) {
    const slug = String(doc.get("house_slug"));
    used.set(slug, (used.get(slug) ?? 0) + 1);
  }
  return Object.fromEntries(VILLA_NIGHTS.map((v) => [v.slug, Math.max(0, v.units - (used.get(v.slug) ?? 0))]));
}

function newCode() {
  /* Walang 0/O/1/I para madaling basahin sa telepono. */
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(10);
  return "CU-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export type CreateResult = { ok: true; reservation: Reservation } | { ok: false; error: "taken" | "villa-full" };

/**
 * Bagong reservation na naka-hold, kasama ang mga lock — lahat o wala
 * (iisang transaction). Kapag naunahan na ang slot o puno ang villa,
 * walang naiiwang kalahating reservation.
 */
export async function createHeldReservation(input: NewReservation): Promise<CreateResult> {
  await releaseExpired();
  const now = new Date();
  const holdExpiresAt = new Date(now.getTime() + COURSE.holdMinutes * 60_000).toISOString();
  const slots = occupiedSlots(input.tee, input.time, input.holes);
  const lockRefs = slots.map((slot) => teeLocks().doc(teeLockId(input.date, slot.tee, slot.time)));
  const house = input.villaSlug ? VILLA_NIGHTS.find((v) => v.slug === input.villaSlug) : undefined;
  if (input.villaSlug && !house) return { ok: false, error: "villa-full" };
  const unitRefs = house
    ? Array.from({ length: house.units }, (_, i) => villaLocks().doc(villaLockId(input.date, house.slug, i + 1)))
    : [];
  const counter = db().collection("_counters").doc("tee_reservations");

  return db().runTransaction(async (tx): Promise<CreateResult> => {
    /* Lahat ng pagbasa muna (patakaran ng Firestore), saka ang pagsulat. */
    const reads = await tx.getAll(...lockRefs, ...unitRefs, counter);
    const lockSnaps = reads.slice(0, lockRefs.length);
    const unitSnaps = reads.slice(lockRefs.length, lockRefs.length + unitRefs.length);
    const count = reads[reads.length - 1];

    if (lockSnaps.some((snap) => snap.exists)) return { ok: false, error: "taken" };
    let unitIndex = -1;
    if (house) {
      unitIndex = unitSnaps.findIndex((snap) => !snap.exists);
      if (unitIndex < 0) return { ok: false, error: "villa-full" };
    }

    const id = Number(count.get("value") ?? 0) + 1;
    tx.set(counter, { value: id });
    const row = {
      id,
      code: newCode(),
      created_at: now.toISOString(),
      date: input.date,
      tee: input.tee,
      time: input.time,
      holes: input.holes,
      players: input.players,
      player_names: input.playerNames,
      contact_name: input.contactName,
      contact_email: input.contactEmail,
      /* Para sa paghahanap na hindi case-sensitive (dating COLLATE NOCASE). */
      contact_email_lower: input.contactEmail.toLowerCase(),
      contact_phone: input.contactPhone,
      member_id: input.memberId ?? null,
      addons: input.addons,
      villa_slug: input.villaSlug ?? null,
      amount_total: input.amountTotal,
      amount_deposit: input.amountDeposit,
      status: "held",
      hold_expires_at: holdExpiresAt,
      payment_session_id: null,
      payment_ref: null,
      paid_at: null,
    };
    tx.create(reservations().doc(String(id)), row);
    lockRefs.forEach((ref, i) => tx.create(ref, { date: input.date, tee: slots[i].tee, time: slots[i].time, reservation_id: id }));
    if (house) {
      tx.create(unitRefs[unitIndex], { night: input.date, house_slug: house.slug, unit: unitIndex + 1, reservation_id: id });
    }
    return { ok: true, reservation: toReservation(row) };
  });
}

/**
 * Ang ipinapakita ng app (at ng /golf/book/[code]) — walang email, telepono
 * o payment id ng guest.
 */
export function publicReservation(reservation: Reservation) {
  return {
    code: reservation.code,
    status: reservation.status,
    date: reservation.date,
    tee: reservation.tee,
    time: reservation.time,
    holes: reservation.holes,
    playerNames: reservation.playerNames,
    addons: reservation.addons,
    villaSlug: reservation.villaSlug,
    amountTotal: reservation.amountTotal,
    amountDeposit: reservation.amountDeposit,
    holdExpiresAt: reservation.holdExpiresAt,
  };
}

async function byCode(code: string) {
  const snap = await reservations().where("code", "==", code).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

export async function getReservation(code: string): Promise<Reservation | null> {
  await releaseExpired();
  const doc = await byCode(code);
  return doc ? toReservation(doc.data()) : null;
}

/**
 * Mga booking ng isang member, pinakabago ang petsa muna. Kasama ang mga
 * booking na ginawa bago nag-sign-in (walang `member_id`) basta pareho ang
 * email — iisang tao iyon, at ang email ang nakasulat sa resibo.
 */
export async function memberReservations(memberId: number, email: string): Promise<Reservation[]> {
  await releaseExpired();
  const [own, guest] = await Promise.all([
    reservations().where("member_id", "==", memberId).get(),
    reservations().where("member_id", "==", null).where("contact_email_lower", "==", email.toLowerCase()).get(),
  ]);
  const byId = new Map([...own.docs, ...guest.docs].map((doc) => [doc.id, toReservation(doc.data())]));
  return [...byId.values()]
    .sort((a, b) => (a.date === b.date ? b.time.localeCompare(a.time) : b.date.localeCompare(a.date)))
    .slice(0, 100);
}

/**
 * Kinakansela ng member ang sarili niyang hold (hindi pa bayad) at binubuksan
 * ulit ang slot. Ang confirmed na may downpayment ay hindi dito — ang club
 * ang bahala sa refund, kaya request ang ipinapadala ng app.
 */
export async function cancelHeldReservation(code: string, memberId: number, email: string): Promise<boolean> {
  await prepared();
  const doc = await byCode(code);
  if (!doc) return false;
  const lower = email.toLowerCase();
  const row = await endReservation(
    doc.ref,
    "cancelled",
    (data) =>
      data.status === "held" &&
      (Number(data.member_id) === memberId || (data.member_id == null && String(data.contact_email).toLowerCase() === lower)),
  );
  await releaseExpired();
  if (row) emailGuest(cancelledEmail(toReservation(row)));
  return row !== null;
}

export async function getReservationBySession(sessionId: string): Promise<Reservation | null> {
  const snap = await reservations().where("payment_session_id", "==", sessionId).limit(1).get();
  return snap.empty ? null : toReservation(snap.docs[0].data());
}

export async function attachPaymentSession(id: number, sessionId: string): Promise<void> {
  await reservations().doc(String(id)).update({ payment_session_id: sessionId });
}

/**
 * Bayad na ang downpayment → `confirmed`. Tinatanggap pa rin kahit lumipas na
 * ang hold, basta buo pa ang mga lock (walang ibang kumuha). Kapag nakuha na
 * ng iba ang slot habang late ang bayad, `false` — ire-refund iyon ng club.
 *
 * Iisang transaction ang pagsusuri ng lock at ang pag-confirm, para walang
 * `releaseExpired` na makakasingit sa pagitan.
 */
export async function confirmReservation(id: number, paymentRef: string): Promise<boolean> {
  await prepared();
  const ref = reservations().doc(String(id));
  const result = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { updated: false, row: null as DocumentData | null };
    const data = snap.data()!;
    if (data.status === "confirmed") return { updated: false, row: data };
    const locks = await tx.get(teeLocks().where("reservation_id", "==", id).limit(1));
    if (locks.empty) return { updated: false, row: data };
    const paidAt = new Date().toISOString();
    tx.update(ref, { status: "confirmed", payment_ref: paymentRef, paid_at: paidAt });
    return { updated: true, row: { ...data, status: "confirmed", payment_ref: paymentRef, paid_at: paidAt } };
  });
  /* Ngayon lang na-confirm (hindi ang pangalawang tawag ng webhook/return):
     abisuhan ang phone ng member (pagkatapos ng sagot — tingnan ang push.ts). */
  if (result.updated && result.row) {
    const reservation = toReservation(result.row);
    notifyConfirmed(reservation);
    emailGuest(confirmedEmail(reservation));
  }
  return result.row?.status === "confirmed";
}
