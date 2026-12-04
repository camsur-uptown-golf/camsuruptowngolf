"use client";

import { useRef, useState, type CSSProperties } from "react";
import Image from "next/image";
import type { HeroVideoSource } from "@/lib/hero-video-db";

/**
 * Hero background video.
 *
 * Native <video> sa direktang MP4, kaya walang panlabas na player script at
 * walang iframe. Ang muted + playsInline ang kailangan ng mga browser bago
 * nila payagan ang autoplay — huwag alisin ang alinman sa dalawa.
 *
 * Native loop repeats the full edit. The playback time also drives the hole
 * label, so it resets with the video and follows seeking/buffering.
 *
 * Galing sa admin (Hero video) ang `video`: tingnan ang lib/hero-video-db.ts.
 * Walang `scenes` ang bagong upload, kaya walang hole label para rito.
 */
export default function HeroVideo({ video }: { video: HeroVideoSource }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [sceneIndex, setSceneIndex] = useState(0);
  const scenes = video.scenes;
  const holes: readonly number[] = scenes?.[sceneIndex]?.holes ?? [];

  function updateScene() {
    if (!scenes) return;
    const time = ref.current?.currentTime ?? 0;
    let index = 0;
    for (let i = 1; i < scenes.length; i++) {
      if (time < scenes[i].start) break;
      index = i;
    }
    setSceneIndex(index);
  }

  return (
    <>
    <div aria-hidden="true" data-parallax="-0.04" style={{ "--parallax-scale": "1.15" } as CSSProperties} className="parallax-media pointer-events-none absolute inset-0">
    <div className="hero-image absolute inset-0 overflow-hidden">
      {video.poster ? <Image src={video.poster} alt="" fill preload sizes="100vw" className="object-cover object-center" /> : null}
      {/* Walang poster attribute: hinahayaan nitong makita ang <Image /> na
          nasa likod habang naglo-load, sa halip na itim na parisukat. */}
      <video
        ref={ref}
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        aria-hidden="true"
        tabIndex={-1}
        onTimeUpdate={updateScene}
        onSeeked={updateScene}
        onLoadedData={updateScene}
        className="absolute inset-0 h-full w-full object-cover"
      >
        {/* Ang unang tumugmang `<source>` ang pinipili: ang phone version sa
            cellphone, ang desktop sa iba. `key`: bagong video → bagong player. */}
        <source key={`m-${video.mobile}`} src={video.mobile} type="video/mp4" media="(max-width: 767px)" />
        <source key={`d-${video.desktop}`} src={video.desktop} type="video/mp4" />
      </video>
    </div>
    </div>
    {scenes ? (
    <div className="pointer-events-none absolute bottom-40 right-5 z-20 sm:bottom-9 sm:right-6 lg:bottom-10 lg:right-8">
      <p className="font-navigation text-[13px] font-medium tracking-[0.04em] text-white/85 [text-shadow:0_1px_5px_rgba(0,0,0,0.65)] sm:text-[15px]">
        {holes.length === 0
          ? "Course overview"
          : `${holes.length > 1 ? "Holes" : "Hole"} ${holes.map((hole) => String(hole).padStart(2, "0")).join(" · ")}`}
      </p>
    </div>
    ) : null}
    </>
  );
}
