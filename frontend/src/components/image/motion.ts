import { DUR, EASE } from "@/lib/motion";
export { EASE };

/** Thread items / gallery tiles: fade + rise. */
export const riseItem = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: DUR.base, ease: EASE } },
};
