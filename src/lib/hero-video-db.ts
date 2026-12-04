import { unstable_cache } from "next/cache";
import { db } from "@/lib/db";
import { TEASER_POSTER, TEASER_VIDEO_SOURCES } from "@/lib/site-content";

/**
 * Ang video sa hero ng homepage — pinipili ng staff sa admin
 * (admin-camsuruptowngolf → Hero video), naka-upload sa S3.
 *
 * Binabasa ang `hero_videos` sa Firestore (ang may `active: true`), at
 * naka-cache nang 60 segundo, kaya lumalabas ang pagpapalit sa loob ng isang
 * minuto nang hindi bumabagal ang homepage. Kapag walang aktibo o may error,
 * ang orihinal na video ng site ang ipinapakita — hindi kailanman nasisira
 * ang hero.
 *
 * KAPAREHO ng `admin-camsuruptowngolf/src/lib/hero-videos.ts` ang mga field.
 */

export type HeroScene = { start: number; holes: readonly number[] };

export type HeroVideoSource = {
  desktop: string;
  mobile: string;
  poster: string | null;
  /** Kailan lumalabas ang "Hole 05", atbp. `null`: walang label. */
  scenes: readonly HeroScene[] | null;
};

/* Timeline ng orihinal na video (file-2027-4K, 92s), ikinumpara sa mga
   flyover ng bawat butas. Ang mga aerial ay may kasamang katabing butas;
   ang pambungad lang ang overview. */
export const ORIGINAL_SCENES: readonly HeroScene[] = [
  { start: 0, holes: [] },
  { start: 8, holes: [5] },
  { start: 16, holes: [6] },
  { start: 28, holes: [7] },
  { start: 36, holes: [9] },
  { start: 46, holes: [6, 7, 16, 17] },
  { start: 50, holes: [13] },
  { start: 64, holes: [14] },
  { start: 68, holes: [13, 14] },
  { start: 74, holes: [18] },
  { start: 84, holes: [13, 14] },
];

export const DEFAULT_HERO: HeroVideoSource = {
  desktop: TEASER_VIDEO_SOURCES.desktop,
  mobile: TEASER_VIDEO_SOURCES.mobile,
  poster: TEASER_POSTER,
  scenes: ORIGINAL_SCENES,
};

const readActive = unstable_cache(
  async (): Promise<HeroVideoSource | null> => {
    const snap = await db().collection("hero_videos").where("active", "==", true).limit(1).get();
    if (snap.empty) return null;
    const row = snap.docs[0].data();
    const desktop = String(row.desktop_url ?? "");
    if (!desktop.startsWith("https://")) return null;
    const scenes = Array.isArray(row.scenes) && row.scenes.length > 0 ? (row.scenes as HeroScene[]) : null;
    return {
      desktop,
      /* Walang phone version: ang desktop file din sa cellphone. */
      mobile: typeof row.mobile_url === "string" && row.mobile_url ? row.mobile_url : desktop,
      poster: typeof row.poster_url === "string" && row.poster_url ? row.poster_url : null,
      scenes,
    };
  },
  ["hero-video-active"],
  { revalidate: 60, tags: ["hero-video"] },
);

export async function activeHeroVideo(): Promise<HeroVideoSource> {
  try {
    return (await readActive()) ?? DEFAULT_HERO;
  } catch (error) {
    console.warn("[hero] ginamit ang default:", error instanceof Error ? error.message : error);
    return DEFAULT_HERO;
  }
}
