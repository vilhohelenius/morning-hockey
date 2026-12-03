// Simplified single-game Game Score (after Dom Luszczyszyn's public formula).
// ponytail: box scores give only assist totals (primary 0.7 / secondary 0.55 -> 0.625),
// no penalties drawn, Corsi or faceoff counts, and +/- stands in for on-ice goals;
// use goal-by-goal events and shift data if the score needs to be closer to the original.
export function gameScore(p: { goals: number; assists: number; shots: number; blocked_shots: number; plus_minus: number; pim: number }) {
  const scoring = 0.75 * p.goals + 0.625 * p.assists;
  const shooting = 0.075 * p.shots + 0.05 * p.blocked_shots;
  const onIce = 0.15 * p.plus_minus;
  const discipline = p.pim ? -0.15 * (p.pim / 2) : 0;
  return { scoring, shooting, onIce, discipline, total: scoring + shooting + onIce + discipline };
}
