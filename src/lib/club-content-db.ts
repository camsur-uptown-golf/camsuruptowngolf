import type { DocumentData } from "firebase-admin/firestore";
import { db, rowOf } from "@/lib/db";

/**
 * Mga event (club calendar) at members' offer ng member app.
 *
 * Ang staff ang naglalagay nito sa admin (admin-camsuruptowngolf → Events &
 * offers); binabasa lang dito para sa `/api/app/club`. Walang laman ang
 * dalawang table hangga't walang inilalagay ang club — walang sample.
 *
 * Firestore: `club_events/{id}` at `club_offers/{id}`. KAPAREHO ng
 * `admin-camsuruptowngolf/src/lib/club-content.ts` ang mga field, kaya
 * baguhin nang sabay.
 *
 * `image`: susi ng larawang kasama na sa app (`mobile/src/lib/club-images.ts`)
 * — walang upload, kaya laging mabilis at maayos ang kuha ng larawan.
 */

export const EVENT_KINDS = ["Tournament", "Social", "Clinic"] as const;
export const CONTENT_IMAGES = ["tournament", "social", "lounge", "pool", "practice", "sky-bar", "course"] as const;

export type ClubEvent = {
  id: number;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM, 24-oras
  kind: (typeof EVENT_KINDS)[number];
  title: string;
  detail: string;
  image: (typeof CONTENT_IMAGES)[number];
};

export type ClubOffer = {
  id: number;
  eyebrow: string;
  title: string;
  text: string;
  code: string;
  image: (typeof CONTENT_IMAGES)[number];
  endsOn: string | null; // YYYY-MM-DD, kasama ang araw na iyon
};

const pick = <T extends readonly string[]>(list: T, value: unknown, fallback: T[number]): T[number] =>
  (list as readonly string[]).includes(String(value)) ? (String(value) as T[number]) : fallback;

function toEvent(row: DocumentData): ClubEvent {
  return {
    id: Number(row.id),
    date: String(row.date),
    time: String(row.time),
    kind: pick(EVENT_KINDS, row.kind, "Social"),
    title: String(row.title),
    detail: String(row.detail),
    image: pick(CONTENT_IMAGES, row.image, "course"),
  };
}

function toOffer(row: DocumentData): ClubOffer {
  return {
    id: Number(row.id),
    eyebrow: String(row.eyebrow),
    title: String(row.title),
    text: String(row.text),
    code: String(row.code),
    image: pick(CONTENT_IMAGES, row.image, "course"),
    endsOn: row.ends_on == null ? null : String(row.ends_on),
  };
}

/** Mga event mula `from` hanggang `to` (YYYY-MM-DD, kasama ang dalawa). */
export async function eventsBetween(from: string, to: string): Promise<ClubEvent[]> {
  const snap = await db().collection("club_events").where("date", ">=", from).where("date", "<=", to).orderBy("date").limit(200).get();
  /* Ang oras sa loob ng araw ay dito na inaayos (walang composite index). */
  return snap.docs
    .map((doc) => toEvent(rowOf(doc)))
    .sort((a, b) => (a.date === b.date ? a.time.localeCompare(b.time) : a.date.localeCompare(b.date)));
}

/** Mga offer na hindi pa tapos sa `today`, pinakabago muna. */
export async function activeOffers(today: string): Promise<ClubOffer[]> {
  /* Walang "IS NULL OR >=" sa isang query, kaya sinasala rito ang 100 pinakabago. */
  const snap = await db().collection("club_offers").orderBy("id", "desc").limit(100).get();
  return snap.docs
    .map((doc) => toOffer(rowOf(doc)))
    .filter((offer) => offer.endsOn === null || offer.endsOn >= today)
    .slice(0, 20);
}
