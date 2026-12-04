import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DocumentData, Transaction } from "firebase-admin/firestore";
import { db } from "@/lib/db";

/**
 * Mga miyembro at ang kanilang mga session — ang likod ng Member's Login.
 *
 * Hiwalay na mga collection sa `inquiries-db.ts`: iba ang sensitibo ng datos
 * dito (password hash).
 *
 * PASSWORD: scrypt na may sariling random na salt ang bawat miyembro. Hindi
 * kailanman iniimbak ang mismong password. Nakasulat ang mga parameter sa
 * hash mismo (`scrypt$N$r$p$salt$hash`), kaya maaaring palakasin ang mga ito
 * sa hinaharap nang hindi nasisira ang mga lumang account.
 *
 * SESSION: random na 32-byte na token sa isang httpOnly cookie. Ang SHA-256
 * ng token lang ang nasa database — kapag nanakaw ang database file, hindi
 * magagamit ang laman nito para mag-login bilang kahit sino.
 *
 * DATABASE: Firestore (tingnan ang `db.ts`) — iisa ang database ng website,
 * mobile app at admin. Node runtime lang, kaya `export const runtime = "nodejs"`
 * sa bawat route na gumagamit nito.
 *
 *   members/{id}                    email, email_lower, password_hash, first_name,
 *                                   last_name, mobile, created_at, last_login_at,
 *                                   plan, plan_since, plan_until, google_sub,
 *                                   apple_sub, picture
 *   member_sessions/{token_hash}    member_id, created_at, expires_at
 *   app_login_codes/{code_hash}     member_id, challenge, expires_at
 *
 * Walang UNIQUE sa Firestore: sa loob ng transaction hinahanap muna ang
 * `email_lower` bago gumawa, kaya hindi madodoble ang account.
 */

export const SESSION_COOKIE = "cu-member";
export const SESSION_DAYS = 30;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

export type Member = {
  id: number;
  email: string;
  firstName: string;
  lastName: string;
  mobile: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  /** Membership plan (`membership-plans.ts`), o `null` kung wala pa. */
  plan: string | null;
  planSince: string | null;
  /** Litrato ng Google account (https), kapag Google ang ginamit; kung hindi, `null`. */
  picture: string | null;
  /** Huling araw (YYYY-MM-DD) na bayad ang plan; `null` kapag hindi pa nagbabayad. */
  planUntil: string | null;
};

export type SignupInput = {
  firstName: string;
  lastName: string;
  email: string;
  mobile?: string;
  password: string;
};

export const membersCollection = () => db().collection("members");
const sessions = () => db().collection("member_sessions");
const appCodes = () => db().collection("app_login_codes");

/** Ang miyembro ayon sa ID (para sa membership-db at membership-emails). */
export async function memberRow(id: number): Promise<DocumentData | null> {
  const snap = await membersCollection().doc(String(id)).get();
  return snap.exists ? snap.data()! : null;
}

async function findBy(field: "email_lower" | "google_sub" | "apple_sub", value: string) {
  const snap = await membersCollection().where(field, "==", value).limit(1).get();
  return snap.empty ? null : snap.docs[0].data();
}

/**
 * Bagong miyembro sa loob ng transaction: `null` kapag may account na ang
 * email (hindi case-sensitive). Kapareho ng dating UNIQUE COLLATE NOCASE.
 */
async function insertMember(fields: Record<string, unknown> & { email: string }): Promise<number | null> {
  const counter = db().collection("_counters").doc("members");
  return db().runTransaction(async (tx: Transaction) => {
    const [taken, count] = await Promise.all([
      tx.get(membersCollection().where("email_lower", "==", fields.email.toLowerCase()).limit(1)),
      tx.get(counter),
    ]);
    if (!taken.empty) return null;
    const id = Number(count.get("value") ?? 0) + 1;
    tx.set(counter, { value: id });
    tx.create(membersCollection().doc(String(id)), {
      id,
      email_lower: fields.email.toLowerCase(),
      mobile: null,
      last_login_at: null,
      plan: null,
      plan_since: null,
      plan_until: null,
      google_sub: null,
      apple_sub: null,
      picture: null,
      ...fields,
    });
    return id;
  });
}

/* ---------- Password ---------- */

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, r, p, saltB64, hashB64] = stored.split("$");
  if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/* Isang hash na laging kinukumpara kapag walang ganoong email, para pareho
   ang tagal ng sagot — hindi malalaman sa bilis kung may account ang email. */
const DUMMY_HASH = hashPassword(randomBytes(16).toString("hex"));

/* ---------- Members ---------- */

function toMember(row: DocumentData): Member {
  const text = (value: unknown) => (value == null ? null : String(value));
  return {
    id: Number(row.id),
    email: String(row.email),
    firstName: String(row.first_name),
    lastName: String(row.last_name),
    mobile: text(row.mobile),
    createdAt: String(row.created_at),
    lastLoginAt: text(row.last_login_at),
    plan: text(row.plan),
    planSince: text(row.plan_since),
    picture: text(row.picture),
    planUntil: text(row.plan_until),
  };
}

/** `null` kapag may account na ang email. */
export async function createMember(input: SignupInput): Promise<Member | null> {
  const now = new Date().toISOString();
  const id = await insertMember({
    email: input.email,
    password_hash: hashPassword(input.password),
    first_name: input.firstName,
    last_name: input.lastName,
    mobile: input.mobile ?? null,
    created_at: now,
  });
  if (id === null) return null;
  return {
    id,
    email: input.email,
    firstName: input.firstName,
    lastName: input.lastName,
    mobile: input.mobile ?? null,
    createdAt: now,
    lastLoginAt: null,
    plan: null,
    planSince: null,
    picture: null,
    planUntil: null,
  };
}

/** Ang miyembro kapag tama ang email at password; kung hindi, `null`. */
export async function authenticate(email: string, password: string): Promise<Member | null> {
  const row = await findBy("email_lower", email.toLowerCase());
  if (!row || !row.password_hash) {
    verifyPassword(password, DUMMY_HASH);
    return null;
  }
  if (!verifyPassword(password, String(row.password_hash))) return null;
  const now = new Date().toISOString();
  await membersCollection().doc(String(row.id)).update({ last_login_at: now });
  return { ...toMember(row), lastLoginAt: now };
}

/* ---------- Sessions ---------- */

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Bagong session para sa miyembro; ibinabalik ang token para sa cookie. */
export async function createSession(memberId: number): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  const batch = db().batch();
  /* Paglilinis habang nandito na rin: alisin ang mga lumipas nang session. */
  const expired = await sessions().where("expires_at", "<", now.toISOString()).limit(100).get();
  for (const doc of expired.docs) batch.delete(doc.ref);
  batch.set(sessions().doc(sha256(token)), {
    member_id: memberId,
    created_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
  });
  await batch.commit();
  return { token, expiresAt };
}

export async function memberFromSession(token: string | undefined): Promise<Member | null> {
  if (!token) return null;
  const session = await sessions().doc(sha256(token)).get();
  if (!session.exists || String(session.get("expires_at")) <= new Date().toISOString()) return null;
  const row = await memberRow(Number(session.get("member_id")));
  return row ? toMember(row) : null;
}

export async function deleteSession(token: string | undefined): Promise<void> {
  if (!token) return;
  await sessions().doc(sha256(token)).delete();
}

/* ---------- Google/Apple sa member app ---------- */

const APP_CODE_MINUTES = 3;

/**
 * Pagkatapos ng Google sa in-app browser, isang beses na code ang ibinabalik
 * sa app (hindi ang session token mismo — dumadaan ito sa URL). Ipinapalit ito
 * ng app sa token gamit ang `verifier` na ito lang ang may hawak (PKCE):
 * kahit maagaw ang code mula sa redirect, walang silbi ito nang walang verifier.
 */
export async function createAppLoginCode(memberId: number, challenge: string): Promise<string> {
  const code = randomBytes(32).toString("base64url");
  const now = new Date();
  const batch = db().batch();
  const expired = await appCodes().where("expires_at", "<", now.toISOString()).limit(100).get();
  for (const doc of expired.docs) batch.delete(doc.ref);
  batch.set(appCodes().doc(sha256(code)), {
    member_id: memberId,
    challenge,
    expires_at: new Date(now.getTime() + APP_CODE_MINUTES * 60_000).toISOString(),
  });
  await batch.commit();
  return code;
}

/** Isang beses lang magagamit: binubura agad. Ang member kapag tugma ang verifier. */
export async function redeemAppLoginCode(code: string, verifier: string): Promise<Member | null> {
  const ref = appCodes().doc(sha256(code));
  /* Basa at bura sa iisang transaction: hindi magagamit nang dalawang beses. */
  const found = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref);
    return snap.data()!;
  });
  if (!found || String(found.expires_at) < new Date().toISOString()) return null;
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  if (challenge !== String(found.challenge)) return null;
  const member = await memberRow(Number(found.member_id));
  return member ? toMember(member) : null;
}

/* ---------- Membership plan ---------- */

/** Itinatakda (o inaalis, kapag `null`) ang plan ng miyembro. Ang route ang
    sumusuri na kilalang plan ang `plan`. */
export async function setMemberPlan(memberId: number, plan: string | null): Promise<void> {
  await membersCollection()
    .doc(String(memberId))
    .update({ plan, plan_since: plan ? new Date().toISOString() : null });
}

/* ---------- Google / Apple ---------- */

export type OAuthIdentity = {
  provider: "google" | "apple";
  sub: string;
  email: string;
  emailVerified: boolean;
  firstName: string;
  lastName: string;
  /** Google lang ang nagbibigay; sinasariwa sa bawat login. */
  picture?: string | null;
};

/**
 * Ang miyembrong may ganitong Google/Apple account, o bago kung wala pa.
 *
 * 1. May miyembro nang naka-link sa `sub` na ito → siya.
 * 2. May miyembro na may parehong email AT beripikado ng provider ang email
 *    → ili-link ang account sa kanya (iisang tao, dalawang paraan ng login).
 *    Kapag hindi beripikado, HINDI ili-link — kung hindi ay maaagaw ng
 *    sinumang may pekeng email ang account ng iba.
 * 3. Wala → bagong miyembro. Random at hindi alam na password ang inilalagay,
 *    kaya sa Google/Apple lang siya makakapag-login hangga't hindi nagse-set
 *    ng password.
 */
export async function findOrCreateOAuthMember(identity: OAuthIdentity): Promise<Member | null> {
  const column = identity.provider === "google" ? "google_sub" : "apple_sub";
  const now = new Date().toISOString();
  const picture = identity.picture ?? null;
  /* COALESCE(?, picture): papalitan lang kapag may bagong litrato. */
  const touch = (id: unknown, extra: Record<string, unknown> = {}) =>
    membersCollection()
      .doc(String(id))
      .update({ last_login_at: now, ...(picture ? { picture } : {}), ...extra });

  const linked = await findBy(column, identity.sub);
  if (linked) {
    await touch(linked.id);
    return { ...toMember(linked), lastLoginAt: now, ...(picture ? { picture } : {}) };
  }

  const byEmail = await findBy("email_lower", identity.email.toLowerCase());
  if (byEmail) {
    if (!identity.emailVerified) return null;
    await touch(byEmail.id, { [column]: identity.sub });
    return { ...toMember(byEmail), lastLoginAt: now, ...(picture ? { picture } : {}) };
  }

  const id = await insertMember({
    email: identity.email,
    password_hash: hashPassword(randomBytes(32).toString("hex")),
    first_name: identity.firstName,
    last_name: identity.lastName,
    created_at: now,
    last_login_at: now,
    [column]: identity.sub,
    picture,
  });
  /* Naunahan ng ibang request na may parehong email: kunin na lang iyon. */
  if (id === null) return findOrCreateOAuthMember(identity);
  return {
    id,
    email: identity.email,
    firstName: identity.firstName,
    lastName: identity.lastName,
    mobile: null,
    createdAt: now,
    lastLoginAt: now,
    plan: null,
    planSince: null,
    picture,
    planUntil: null,
  };
}
