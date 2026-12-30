import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimationController, type Point } from './controller';
import { useReducedMotion } from './motion';

export interface SparkStageProps {
  /** Where Spark's bottom centre stands, as fractions of the stage. */
  at: Point;
  children: ReactNode;
  reducedMotion?: boolean;
  travelMs?: number;
}

/**
 * Tap-transparent overlay filling its positioned parent. Give the parent room for Spark:
 * the stage clips to its box, so Spark can never cover content outside it.
 */
export function SparkStage({ at, children, reducedMotion = false, travelMs }: SparkStageProps) {
  const systemReduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const reducedRef = useRef(false);
  const [controller, setController] = useState<AnimationController>();

  useLayoutEffect(() => {
    const next = new AnimationController({ reducedMotion: () => reducedRef.current });
    setController(next);
    return () => next.dispose();
  }, []);

  useLayoutEffect(() => {
    reducedRef.current = reducedMotion || systemReduced;
    if (ref.current) controller?.travel(ref.current, { x: at.x, y: at.y }, travelMs);
  }, [controller, at.x, at.y, reducedMotion, systemReduced, travelMs]);

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      <div
        ref={ref}
        data-testid="spark-traveller"
        style={{ position: 'absolute', width: 'max-content', transform: 'translate(-50%, -100%)' }}
      >
        {children}
      </div>
    </div>
  );
}
