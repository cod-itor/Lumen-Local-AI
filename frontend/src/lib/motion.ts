/**
 * The app's motion set: one ease and three durations for UI chrome (menus, panels, messages, cards, route fades).
 * Use these instead of new values so screens feel the same. Loops (pulses, typing dots) and the landing page's
 * choreography keep their own timings. Reduced motion is handled once, by <MotionConfig reducedMotion="user"> in the
 * theme provider, plus the CSS rule in globals.css.
 */
export const EASE = [0.22, 1, 0.36, 1] as const;

export const DUR = {
  /** Small things: icons, chips, hints, exits. */
  fast: 0.16,
  /** Most enters: messages, cards, route fades, menus. */
  base: 0.24,
  /** Large moves: sidebars, drawers, panels. */
  slow: 0.32,
} as const;
