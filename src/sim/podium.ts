import { RACERS, type RacerId } from './types.ts';

export const PODIUM = {
  rank3At: .9, rank2At: 4.3, rank1At: 7.8, groupAt: 11.8, duration: 14.8, skipAt: 1.2,
} as const;

export type PodiumRank = 1 | 2 | 3;
export const PODIUM_PLACES = [1, 2, 3] as const;
export const PODIUM_RANKS = {
  1: { start: PODIUM.rank1At, end: PODIUM.groupAt, pose: 'Victory', voicePrefix: 'voice/voice_win_' },
  2: { start: PODIUM.rank2At, end: PODIUM.rank1At, pose: 'Victory_2nd', voicePrefix: 'voice/voice_rank2_' },
  3: { start: PODIUM.rank3At, end: PODIUM.rank2At, pose: 'Victory_3rd', voicePrefix: 'voice/voice_rank3_' },
} as const;

export function podiumRankAt(time: number): PodiumRank | null {
  if (time < PODIUM.rank3At || time >= PODIUM.groupAt) return null;
  if (time < PODIUM.rank2At) return 3;
  return time < PODIUM.rank1At ? 2 : 1;
}

export function podiumVoiceId(rank: PodiumRank, id: RacerId): string {
  return PODIUM_RANKS[rank].voicePrefix + id;
}

export function podiumPoseTime(rank: PodiumRank, time: number): number {
  const start = PODIUM_RANKS[rank].start;
  // The champion has four seconds before the shutter. Sample the entire five-second clip by that beat.
  const available = Math.min(5, PODIUM.groupAt - start);
  return 5 * Math.min(1, Math.max(0, (time - start) / available));
}

const poseTitles = {
  linyu: ['拨发邀战', '两指致意'], susa: ['抱臂侧目', '侧身挥手'],
  luchen: ['从容击掌', '抬腕看表'], aye: ['碰拳再战', '双手点赞'], xiaoman: ['跃步鼓掌', '双手比耶'],
} as const;

export function podiumPoseTitle(rank: PodiumRank, id: RacerId): string {
  return rank === 1 ? RACERS[id].victory : poseTitles[id][rank === 2 ? 0 : 1];
}
