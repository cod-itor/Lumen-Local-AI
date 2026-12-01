"use client";

import { MotionConfig } from "motion/react";
import { ThemeProvider as NextThemesProvider } from "next-themes";

/**
 * Dark by default (per request). Users can still switch with <ThemeToggle />.
 * MotionConfig reducedMotion="user": under the OS "reduce motion" setting every motion/react animation drops its
 * movement (transforms, layout) and keeps only quick fades; CSS animations are cut by the rule in globals.css.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </NextThemesProvider>
  );
}
