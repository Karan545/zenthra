"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;

export type RevealSide = "left" | "right" | "bottom" | "fade";

interface SectionRevealProps {
  children: React.ReactNode;
  side?: RevealSide;
  className?: string;
  delay?: number;
  /** Viewport amount (0–1) required to trigger. */
  amount?: number;
}

/**
 * Lightweight scroll reveal — opacity + translate only.
 * Alternating left/right; shorter distance & duration on mobile.
 */
export function SectionReveal({
  children,
  side = "left",
  className,
  delay = 0,
  amount = 0.2,
}: SectionRevealProps) {
  const isMobile = useIsMobile();
  const reduceMotion = useReducedMotion();
  const dist = isMobile ? 8 : 14;
  const duration = isMobile ? 0.4 : 0.55;

  // Keep the server-rendered lesson readable even if motion never runs.
  const x = side === "left" ? -dist : side === "right" ? dist : 0;
  const y = side === "bottom" ? dist : 0;

  return (
    <motion.div
      className={cn(className)}
      initial={false}
      whileInView={reduceMotion ? undefined : { opacity: [0.65, 1], x: [x, 0], y: [y, 0] }}
      viewport={{ once: true, amount }}
      transition={{ duration, delay, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}
