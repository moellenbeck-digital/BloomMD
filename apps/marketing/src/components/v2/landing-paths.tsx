import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Branch } from "./branch";
import { bmdFonts } from "./fonts";
import t from "./tokens.module.css";
import type { TriebShape } from "./trieb";
import styles from "./landing-paths.module.css";

export interface LandingPath {
  title: string;
  text: string;
  href: string;
  cta: string;
}

/* Wide: one flat fork. All three ways leave the same point and end at the same height, so the columns stand
   level. The first is the thick, lit one (Stamm 15 → 6), the others are branches (8 → 3). The third way is two
   segments: it stays high over the second column and bends down only above its own. */
const forkShapes: TriebShape[][] = [
  [{ from: [0, 4], at: [44, 76], length: 190, w: [15, 10, 6], bend: "v" }],
  [{ from: [0, 4], at: [444, 76], length: 190, w: [8, 5, 3] }],
  [
    { from: [0, 4], at: [540, 14], length: 0, w: [8, 6, 6] },
    { from: [540, 14], at: [844, 76], length: 190, w: [6, 4.5, 3] },
  ],
];

/* Ornament outside hero, vision and use cases: it stands still (no growth state around it). */
const still = { delay: 0, duration: 0 };

/* Three ways in, one origin. Narrow: the shoot runs down the left edge (CSS) and thins with each way. */
export function LandingPaths({ items, testId = "landing-paths" }: { items: readonly LandingPath[]; testId?: string }) {

  return (
    <section className={`${t.ground} ${bmdFonts} ${styles.section}`} data-testid={testId}>
      <div className={t.wrap}>
        <div className={styles.forkWrap}>
          <svg className={styles.branches} viewBox="0 0 1200 96" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {/* Painted from the last way to the first, so the accent branch lies on top at the fork. */}
            {forkShapes.flatMap((way, i) => way.map((shape, j) => <Branch key={`${i}-${j}`} id={`${testId}-fork-${i}-${j}`} shape={shape} timing={still} lit={i === 0} />)).reverse()}
          </svg>
          <ul className={styles.fork}>
            {items.map((item) => (
              <li key={item.title} className={styles.way}>
                <Link href={item.href} className={styles.link}>
                  <h2 className={styles.title}>{item.title}</h2>
                  <p className={styles.text}>{item.text}</p>
                  <span className={styles.cta}>
                    {item.cta}
                    <ArrowRight size={18} aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
