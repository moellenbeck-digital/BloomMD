import type { CSSProperties } from "react";
import motion from "./branch.module.css";
import styles from "./hero-trieb.module.css";
import type { TriebShape } from "./trieb";

/* Drawn in CSS px: it leaves to the right, turns down once and runs straight on. Far longer than the
   way to the recording, which lies on top and hides the rest, so no height has to be known. */
const LENGTH = 460;
/* 3 px at the map tip, still 2 px where it meets the recording (about 240 px further down). */
const AREA = `M-2 -1.4 C46 -1.4 73.2 30 73.2 96 L73 240 L72.5 ${LENGTH} L71.5 ${LENGTH} L71 240 L70.8 96 C70.8 36 44 1.4 -2 1.4 Z`;
const MIDDLE = `M-2 0 C45 0 72 34 72 96 L72 ${LENGTH}`;

/* The twig from the hero map into the top edge of the demo recording (wide layout only): it ties the
   map to its proof. It continues `from`, the lowest branch of the map. */
export function Handover({ from, map, delay }: { from: TriebShape; map: { w: number; h: number }; delay: number }) {
  const place = { left: `${((from.at[0] + from.length) / map.w) * 100}%`, top: `${(from.at[1] / map.h) * 100}%` };
  return (
    <svg className={styles.handover} style={place} width="80" height={LENGTH} viewBox={`0 -4 80 ${LENGTH}`} aria-hidden="true" focusable="false" data-testid="hero-handover">
      <mask id="hero-handover" maskUnits="userSpaceOnUse" x="-8" y="-8" width="96" height={LENGTH + 16}>
        <path className={motion.grow} style={{ "--d": `${delay}ms`, "--t": "560ms" } as CSSProperties} d={MIDDLE} pathLength={1} fill="none" stroke="#fff" strokeWidth="10" />
      </mask>
      <path className={motion.shoot} d={AREA} mask="url(#hero-handover)" />
    </svg>
  );
}
