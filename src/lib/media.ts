/**
 * Saan nakalagay ang malalaking media (video ng flyover, clubhouse, experiences).
 *
 * Nasa AWS S3 sila (bucket `camsur-uptowngolf-media`, Singapore), sa parehong
 * path tulad sa `public/` — hal. `/golf/flyovers/hole-01-1920.mp4`. Dahil dito,
 * hindi na sila kasama sa bawat deploy at hindi kumakain ng bandwidth ng Vercel.
 *
 * Inalis na ang mga file na ito sa `public/` (2 Dis 2026) — S3 na lang ang kopya
 * na ginagamit ng site. Para magdagdag o magpalit ng video, i-upload sa bucket
 * sa parehong path.
 *
 * `NEXT_PUBLIC_MEDIA_URL` para palitan ang pinanggagalingan (hal. CloudFront
 * balang araw). Ang walang laman (`NEXT_PUBLIC_MEDIA_URL=`) ay lokal na path —
 * gagana lang kung ibabalik muna ang mga file sa `public/`.
 */
const DEFAULT_MEDIA_URL = "https://camsur-uptowngolf-media.s3.ap-southeast-1.amazonaws.com";

const MEDIA_BASE = (process.env.NEXT_PUBLIC_MEDIA_URL ?? DEFAULT_MEDIA_URL).replace(/\/+$/, "");

/** `/golf/flyovers/x.mp4` → buong URL sa S3 (o ang lokal na path kung walang base). */
export function mediaUrl(path: string): string {
  return `${MEDIA_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}
