import type { PodiumRank } from './podium.ts';

export type RacerId = 'linyu' | 'susa' | 'luchen' | 'aye' | 'xiaoman';
export type HeroId = 'linyu' | 'susa';
export type Assist = 'casual' | 'pro';
export type RaceMode = 'race' | 'free';
export type Quality = 'high' | 'low';
export type Phase = 'countdown' | 'racing' | 'victory' | 'results' | 'timeout';
export type BoostKind = 'launch' | 'drift' | 'air' | 'landing' | 'nitro' | 'parry';
export type Gadget = 'emp' | 'mine' | 'vortex' | 'shield';
export type Surface = 'land' | 'water';
export type HazardType = 'fireball' | 'hammer' | 'flame' | 'laser';
export type RampType = 'coaster' | 'up' | 'down' | 'marine';

interface RacerProfile {
  name: string;
  color: number;
  carName: string;
  victory: string;
  role: string;
}

export const RACERS: Record<RacerId, RacerProfile> = {
  linyu: { name: '林屿', color: 0x53e8ff, carName: '银蓝双涡轮', victory: '银翼致意', role: '银白 × 电光蓝' },
  susa: { name: '苏飒', color: 0xff4b6a, carName: '炽红宽体', victory: '炽焰回眸', role: '炽红 × 曜黑' },
  luchen: { name: '陆沉', color: 0xffcc66, carName: '黑金重装', victory: '黑金定场', role: '卡位压迫' },
  aye: { name: '阿野', color: 0xff823f, carName: '荧橙越野超跑', victory: '改装师狂欢', role: '机关伏击' },
  xiaoman: { name: '陈小满', color: 0x63fbb5, carName: '白绿潮改', victory: '黑马逆袭', role: '道具反击' },
};

export const RANK_LABELS = ['冠军', '亚军', '季军', '无名次（路人选手）'] as const;
export const BOOST_LABELS: Record<BoostKind, string> = {
  launch: '起步喷', drift: '出漂喷', air: '空喷', landing: '落地小喷', nitro: '氮气', parry: '格挡小喷',
};
export const GADGET_LABELS: Record<Gadget, string> = {
  emp: '电磁推波 EMP', mine: '追踪干扰雷', vortex: '强风涡流弹', shield: '能量护盾',
};
export const HAZARD_LABELS: Record<HazardType, string> = {
  fireball: '天降小型火球', hammer: '连环巨锤', flame: '交替喷火阵', laser: '红光防御炮塔',
};

export interface RaceOptions {
  seed: number;
  hero: HeroId;
  assist: Assist;
  mode: RaceMode;
}

export type DriveAction = 'drift' | 'boost' | 'sabotage';
export type DriveControl = DriveAction | 'steer-left' | 'steer-right';
export interface InputEdge { action: DriveAction; down: boolean }

export interface RaceInput {
  /** Positive steering is the driver's left, matching positive lane coordinates. */
  steer: number;
  drift: boolean;
  boost: boolean;
  sabotage: boolean;
  edges?: readonly InputEdge[];
}

export const EMPTY_INPUT: Readonly<RaceInput> = { steer: 0, drift: false, boost: false, sabotage: false };

/** Keyboard aliases and touch pointers share one ordered stream of logical button transitions. */
export class DriveInputBuffer {
  private readonly sources = new Map<string | number, DriveControl>();
  private readonly held = new Set<DriveControl>();
  private edges: InputEdge[] = [];
  private steerTap: 'steer-left' | 'steer-right' | null = null;
  private readonly stepInput: RaceInput = { ...EMPTY_INPUT };

  press(source: string | number, control: DriveControl): void {
    if (this.sources.has(source)) return;
    this.sources.set(source, control);
    if (this.held.has(control)) return;
    this.held.add(control);
    if (control === 'steer-left' || control === 'steer-right') this.steerTap = control;
    else this.edges.push({ action: control, down: true });
  }

  release(source: string | number, cancelled = false): void {
    const control = this.sources.get(source);
    if (!control) return;
    this.sources.delete(source);
    for (const other of this.sources.values()) if (other === control) return;
    this.held.delete(control);
    if (control === 'steer-left' || control === 'steer-right') {
      if (cancelled && this.steerTap === control) this.steerTap = null;
    } else {
      let last = this.edges.length - 1;
      while (last >= 0 && this.edges[last].action !== control) last--;
      if (cancelled && last >= 0 && this.edges[last].down) this.edges.splice(last, 1);
      else this.edges.push({ action: control, down: false });
    }
  }

  peek(out: RaceInput = { ...EMPTY_INPUT }): RaceInput {
    out.steer = Number(this.held.has('steer-left')) - Number(this.held.has('steer-right'));
    out.drift = this.held.has('drift');
    out.boost = this.held.has('boost');
    out.sabotage = this.held.has('sabotage');
    return out;
  }

  read(): RaceInput {
    const input = this.peek(this.stepInput);
    if (this.steerTap && !this.held.has('steer-left') && !this.held.has('steer-right')) {
      input.steer = this.steerTap === 'steer-left' ? 1 : -1;
    }
    this.steerTap = null;
    input.edges = this.edges;
    if (this.edges.length) this.edges = [];
    return input;
  }

  clear(): void {
    this.sources.clear();
    this.held.clear();
    this.steerTap = null;
    this.edges = [];
  }
}

export interface RacerState {
  id: RacerId;
  /** Track distance and leftward offset in metres. */
  s: number;
  lane: number;
  /** Speed in metres per second. */
  speed: number;
  /** Absolute world elevation. */
  y: number;
  /** Heading relative to the track tangent. */
  yaw: number;
  pitch: number;
  nitro: number;
  nitroCharge: number;
  landingWindow: number;
  hydrofoil: number;
  surface: Surface;
  drift: number;
  airborne: boolean;
  jumpType: RampType | null;
  fireTunnelIntensity: number;
  ringIndex: number;
  ringBurstTime: number;
  boostTime: number;
  boostKind: BoostKind | null;
  gadget: Gadget | null;
  lock: number;
  lockSource: RacerId | null;
  lockHazard: number;
  lockGadget: Gadget | null;
  shield: number;
  hitCooldown: number;
  damageFlash: number;
  lap: number;
}

export type RaceEventKind = 'countdown' | 'start' | 'boost' | 'launch' | 'land' | 'surface'
  | 'pickup' | 'lock' | 'parry' | 'absorb' | 'hit' | 'sabotage' | 'thunder' | 'winner' | 'timeout' | 'stunt' | 'podium';

export interface RaceEvent {
  kind: RaceEventKind;
  racer: RacerId;
  value?: number;
  rank?: PodiumRank;
  stunt?: 's2_enter' | 's2_invert' | 's2_launch' | 's3_enter' | 's3_ring' | 's3_land';
  boost?: BoostKind;
  gadget?: Gadget;
  hazard?: HazardType;
  source?: RacerId;
  ramp?: RampType;
  surface?: Surface;
  reason?: 'rail' | 'shunt' | 'contact';
}

export interface RaceNotice {
  text: string;
  until: number;
  tone: 'info' | 'boost' | 'danger' | 'success';
}
