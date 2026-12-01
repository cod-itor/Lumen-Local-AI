"use client";

import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useIsFirstMount } from "@/lib/first-mount";
import { DUR, EASE } from "@/lib/motion";

/** Each auth step fades in place inside the fixed card — no movement (not on the first page, see useIsFirstMount). */
export default function AuthTemplate({ children }: { children: ReactNode }) {
  const first = useIsFirstMount();
  return (
    <motion.div initial={first ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.base, ease: EASE }}>
      {children}
    </motion.div>
  );
}
