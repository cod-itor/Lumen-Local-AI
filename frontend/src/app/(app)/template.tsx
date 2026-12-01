"use client";

import { motion } from "motion/react";
import { useIsFirstMount } from "@/lib/first-mount";
import { DUR, EASE } from "@/lib/motion";

/** Re-mounts on every navigation inside the app: quick fade + rise (not on the first page, see useIsFirstMount). */
export default function AppTemplate({ children }: { children: React.ReactNode }) {
  const first = useIsFirstMount();
  return (
    <motion.div
      initial={first ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DUR.base, ease: EASE }}
      className="h-full"
    >
      {children}
    </motion.div>
  );
}
