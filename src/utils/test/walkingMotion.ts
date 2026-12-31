// Synthetic steps with one vertical swing per step and alternating lateral motion.
export function walkingMotion(seconds: number, hz: number) {
  const angle = 2 * Math.PI * hz * seconds;
  return {
    x: 0.8 * Math.sin(angle),
    y: 0.5 * Math.sin(angle / 2),
    z: 1.6 * Math.cos(angle),
    alpha: 12 * Math.sin(angle / 2),
  };
}
