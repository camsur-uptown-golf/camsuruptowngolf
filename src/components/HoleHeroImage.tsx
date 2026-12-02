"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { HOLE_BLURS } from "@/lib/hole-blurs";

/**
 * Hero ng pahina ng butas, may loading animation.
 *
 * Sa unang bukas, ~1–2s bago maihanda ng Vercel ang 3840px na larawan (Retina).
 * Imbes na madilim na berde lang habang naghihintay:
 *   1. malabong preview ng mismong aerial (HOLE_BLURS, ~300 bytes) — agad;
 *   2. banayad na gintong kislap na dumadaan (`.hole-hero-shimmer`) — tanda na
 *      naglo-load (wala kapag prefers-reduced-motion);
 *   3. fade-in ng buong larawan pag-load, saka nawawala ang kislap.
 *
 * Ligtas kung na-load na ang larawan bago mag-hydrate (`complete` sa mount), at
 * kung hindi kailanman dumating ang `load`: lilitaw pa rin pagkalipas ng 6s.
 */
export default function HoleHeroImage({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const blur = HOLE_BLURS[src];

  useEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) setLoaded(true);
    const fallback = window.setTimeout(() => setLoaded(true), 6000);
    return () => window.clearTimeout(fallback);
  }, [src]);

  return (
    <>
      {blur ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-0 scale-110 bg-cover bg-bottom blur-2xl"
          style={{ backgroundImage: `url("${blur}")` }}
        />
      ) : null}
      <div aria-hidden="true" className="hole-hero-shimmer" data-loaded={loaded ? "" : undefined} />
      <Image
        ref={imgRef}
        src={src}
        alt=""
        fill
        quality={85}
        preload
        /* sync: sa `async` (default ng next/image) ay paminsan-minsang
           hindi ipinipinta ng Chrome ang larawan matapos itong ma-decode —
           nananatiling madilim na berde ang hero hanggang mag-scroll. */
        decoding="sync"
        sizes="100vw"
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(true)}
        /* Nakatutok sa pinakaibaba ng larawan: lapag ang nakikita —
           fairway, green at tubig — halos walang langit.
           z-0, hindi negatibo: sa -z-20 ay paminsan-minsang hindi
           ipinipinta ng Chrome ang larawan (madilim na berde lang ang
           hero ng hole 1). Nasa ibabaw pa rin ang FairwayDivider dahil
           mas huli ito sa DOM. */
        className={`z-0 object-cover object-bottom transition-opacity duration-700 ease-out ${loaded ? "opacity-100" : "opacity-0"}`}
      />
    </>
  );
}
