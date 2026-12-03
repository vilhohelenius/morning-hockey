// Dom Luszczyszyn's single-game Game Score for skaters. Counts come from
// game_score_stats (src/morning_hockey/xg/gamescore.py), same order as KEYS there.
export type GameScoreCounts = [g: number, a1: number, a2: number, sog: number, blk: number, pd: number, pt: number,
  fow: number, fol: number, cf: number, ca: number, gf: number, ga: number];

export function gameScore([g, a1, a2, sog, blk, pd, pt, fow, fol, cf, ca, gf, ga]: GameScoreCounts) {
  const scoring = 0.75 * g + 0.7 * a1 + 0.55 * a2;
  const shooting = 0.075 * sog + 0.05 * blk;
  const onIce = 0.05 * (cf - ca) + 0.15 * (gf - ga);
  const faceoffs = 0.01 * (fow - fol);
  const discipline = 0.15 * (pd - pt);
  return { scoring, shooting, onIce, faceoffs, discipline, total: scoring + shooting + onIce + faceoffs + discipline };
}
