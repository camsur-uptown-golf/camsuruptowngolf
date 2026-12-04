import { randomBytes } from "node:crypto";
import type { DocumentData } from "firebase-admin/firestore";
import { db, nextId } from "@/lib/db";
import { membersCollection } from "@/lib/members-db";
import type { BillingTerm, PlanId } from "@/lib/membership-plans";

/**
 * Mga bayad sa membership (PayMongo o PayPal, o cash/bank sa clubhouse na itinatala
 * ng staff sa admin).
 *
 * DALOY: pending na bayad → PayMongo/PayPal checkout → `confirmMembershipPayment`
 * (mula sa pagbalik ng member o sa webhook, alinman ang mauna) → `paid`, at
 * ang member ay may `plan` at `plan_until` (huling araw na bayad).
 *
 * PAG-RENEW NG PAREHONG PLAN habang aktibo pa: idinudugtong ang bagong buwan
 * pagkatapos ng `plan_until` — walang nasasayang na araw. Ibang plan, o
 * lumipas na: magsisimula ngayon.
 *
 * Firestore: `membership_payments/{id}` (iisang database ng site, app at admin).
 */

export type MembershipPaymentStatus = "pending" | "paid" | "cancelled";

export type MembershipPayment = {
  id: number;
  code: string;
  memberId: number;
  plan: PlanId;
  months: number;
  amount: number;
  status: MembershipPaymentStatus;
  source: "paymongo" | "paypal" | "manual" | "test";
  checkoutSessionId: string | null;
  paymentRef: string | null;
  createdAt: string;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
};

const payments = () => db().collection("membership_payments");

async function findOne(field: "code" | "checkout_session_id", value: string): Promise<MembershipPayment | null> {
  const snap = await payments().where(field, "==", value).limit(1).get();
  return snap.empty ? null : toPayment(snap.docs[0].data());
}

function toPayment(row: DocumentData): MembershipPayment {
  const text = (value: unknown) => (value == null ? null : String(value));
  return {
    id: Number(row.id),
    code: String(row.code),
    memberId: Number(row.member_id),
    plan: String(row.plan) as PlanId,
    months: Number(row.months),
    amount: Number(row.amount),
    status: String(row.status) as MembershipPaymentStatus,
    source: String(row.source) as MembershipPayment["source"],
    checkoutSessionId: text(row.checkout_session_id),
    paymentRef: text(row.payment_ref),
    createdAt: String(row.created_at),
    paidAt: text(row.paid_at),
    periodStart: text(row.period_start),
    periodEnd: text(row.period_end),
  };
}

function newCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "MB-" + Array.from(randomBytes(10), (b) => alphabet[b % alphabet.length]).join("");
}

/** Ngayon sa Maynila, YYYY-MM-DD. */
const todayInManila = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Huling araw ng `months` na buwan mula `start`: 2026-11-10 + 1 buwan → 2026-12-09. */
function periodEnd(start: string, months: number) {
  const date = new Date(`${start}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  /* Hal. Ene 31 + 1 buwan → Peb 28/29, hindi Marso 3. */
  const lastOfMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastOfMonth));
  return addDays(date.toISOString().slice(0, 10), -1);
}

export async function createPendingPayment(input: {
  memberId: number;
  plan: PlanId;
  months: BillingTerm;
  amount: number;
  source: MembershipPayment["source"];
}): Promise<MembershipPayment> {
  const id = await nextId("membership_payments");
  const row = {
    id,
    code: newCode(),
    member_id: input.memberId,
    plan: input.plan,
    months: input.months,
    amount: input.amount,
    status: "pending",
    source: input.source,
    checkout_session_id: null,
    payment_ref: null,
    created_at: new Date().toISOString(),
    paid_at: null,
    period_start: null,
    period_end: null,
  };
  await payments().doc(String(id)).create(row);
  return toPayment(row);
}

export async function attachMembershipCheckout(id: number, sessionId: string): Promise<void> {
  await payments().doc(String(id)).update({ checkout_session_id: sessionId });
}

export async function getMembershipPayment(code: string): Promise<MembershipPayment | null> {
  return findOne("code", code);
}

export async function getMembershipPaymentBySession(sessionId: string): Promise<MembershipPayment | null> {
  return findOne("checkout_session_id", sessionId);
}

/** Mga bayad ng member, pinakabago muna — para sa resibo/history. */
export async function memberPayments(memberId: number): Promise<MembershipPayment[]> {
  const snap = await payments().where("member_id", "==", memberId).where("status", "==", "paid").get();
  /* Dito inaayos ayon sa `paid_at` (walang composite index). */
  return snap.docs
    .map((doc) => toPayment(doc.data()))
    .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)))
    .slice(0, 50);
}

/**
 * Bayad na → `paid`, at aktibo ang plan ng member hanggang sa bagong
 * `plan_until`. Isang beses lang: ang pangalawang tawag (webhook pagkatapos
 * ng pagbalik, o kabaligtaran) ay walang ginagawa at `null` ang balik —
 * iisang transaction ang pagsusuri ng `pending` at ang pag-update.
 */
export async function confirmMembershipPayment(id: number, paymentRef: string): Promise<MembershipPayment | null> {
  const paymentRef_ = payments().doc(String(id));
  return db().runTransaction(async (tx) => {
    const found = await tx.get(paymentRef_);
    if (!found.exists || found.get("status") !== "pending") return null;
    const payment = toPayment(found.data()!);
    const memberRef = membersCollection().doc(String(payment.memberId));
    const member = await tx.get(memberRef);
    if (!member.exists) return null;

    const today = todayInManila();
    const currentUntil = member.get("plan_until") == null ? null : String(member.get("plan_until"));
    const extends_ = member.get("plan") === payment.plan && currentUntil !== null && currentUntil >= today;
    const start = extends_ ? addDays(currentUntil, 1) : today;
    const end = periodEnd(start, payment.months);
    const now = new Date().toISOString();

    tx.update(paymentRef_, { status: "paid", payment_ref: paymentRef, paid_at: now, period_start: start, period_end: end });
    /* `plan_since`: bago lang kapag ibang plan (o unang bayad). */
    const keepSince = member.get("plan") === payment.plan && member.get("plan_since") != null;
    tx.update(memberRef, { plan: payment.plan, plan_until: end, plan_since: keepSince ? member.get("plan_since") : now });
    return { ...payment, status: "paid" as const, paymentRef, paidAt: now, periodStart: start, periodEnd: end };
  });
}
