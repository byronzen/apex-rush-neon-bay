import { buildCoaster, COASTER } from './coaster.ts';
export { COASTER, COASTER_PADS } from './coaster.ts';
import type { Gadget, HazardType, RampType, Surface } from './types.ts';

export const TRACK_LENGTH = 5600;
export const TRACK_HALF_WIDTH = 7.6;
export const WATER_START = 4040;
export const WATER_END = 4750;
export const SEA_LEVEL = .10;

export const TRACK_SEGMENTS = [
  { id: 1, start: 0, end: 800, name: '落日霓虹起跑段', short: '落日立交' },
  { id: 2, start: 800, end: 1700, name: '三连过山车回环段', short: '飞天回环' },
  { id: 3, start: 1700, end: 2480, name: '跨海风火轮火圈段', short: '火圈飞跃' },
  { id: 4, start: 2480, end: 3900, name: '工业路障暴雨区', short: '工业试验场' },
  { id: 5, start: 3900, end: 4900, name: '跨海陆水切换区', short: '水翼港湾' },
  { id: 6, start: 4900, end: 5600, name: '雷暴霓虹终冲段', short: '暴雨跨海桥' },
] as const;

/** Seconds into the two-flash storm cycle, shared by the sky and the audio cue. */
export function stormPhase(s: number, elapsed: number): number {
  return s >= TRACK_SEGMENTS[3].start ? (elapsed + 1.13) % 9.54 : Infinity;
}

export function lightningAt(s: number, elapsed: number): number {
  const phase = stormPhase(s, elapsed);
  if (phase < .26) return .68 * (1 - phase / .26) ** 2;
  return phase > .43 && phase < .54 ? .29 : 0;
}

export interface RampDef {
  type: RampType;
  start: number;
  takeoff: number;
  landing: number;
  end: number;
  arcHeight: number;
  minSpeed: number;
}

export const FIRE_RAMP: RampDef = { type: 'up', start: 1860, takeoff: 1920, landing: 2075, end: 2130,
  arcHeight: Math.tan(Math.PI/12)*155/4, minSpeed: 22 };
export const RING_STATIONS = [1943.5,1970.5,1997.5,2024.5,2051.5] as const;
export const RAMPS: readonly RampDef[] = [
  { type: 'coaster', start: COASTER.flare, takeoff: COASTER.takeoff, landing: COASTER.landing,
    end: COASTER.landing+30, arcHeight: 1.15, minSpeed: 24.5 },
  FIRE_RAMP,
  { type: 'marine', start: 4688, takeoff: 4750, landing: 4780, end: 4850, arcHeight: 2.1, minSpeed: 18 },
];

const bridgeYaw = COASTER.heading+Math.PI/2;
// The return bearings close both horizontal coordinates after the lateral displacement of the sculpture.
const bearings: readonly (readonly [number, number])[] = [
  [0, 0], [110, 0], [250, .32], [410, .22], [620, .8], [740, .54], [800, COASTER.heading],
  [1700, bridgeYaw], [2100, bridgeYaw], [2240, 2.3638898977], [2480, 2.6545160326],
  [2740, 2.6938090742], [3100, 2.7938090742], [3490, 3.1491098501],
  [3740, 4.0186933638], [3900, 4.5265522719], [4200, 5.1263444973], [4620, 5.2663444973],
  [4800, 5.3329759102], [4900, 5.7059234933], [5120, 6.0391863191], [5330, 6.2022457247], [5450, Math.PI*2], [5600, Math.PI*2],
];

const launchGrade = Math.tan(Math.PI/12);
const rampHeight = 30 + launchGrade*(FIRE_RAMP.takeoff-FIRE_RAMP.start)/2;
const elevations: readonly (readonly [number, number])[] = [
  [0,6], [170,6], [405,10], [630,15], [800,12], [1700,30], [1860,30],
  [2105,rampHeight-15*launchGrade], [2220,29], [2480,13], [2860,11], [3310,9], [3750,7],
  [3910,4.5], [3980,2.7], [4040,.14], [4688,.14], [4725,.17], [4750,.88], [4780,2.45],
  [4850,7.2], [4900,9], [5160,13], [5380,8], [5540,6], [5600,6],
];

function fireBridgeHeight(s: number): number {
  if (s<FIRE_RAMP.takeoff) return 30+launchGrade*(s-FIRE_RAMP.start)**2/(2*(FIRE_RAMP.takeoff-FIRE_RAMP.start));
  if (s<FIRE_RAMP.landing) {
    const t=(s-FIRE_RAMP.takeoff)/(FIRE_RAMP.landing-FIRE_RAMP.takeoff);
    return rampHeight+4*FIRE_RAMP.arcHeight*t*(1-t);
  }
  const d=s-FIRE_RAMP.landing;
  return rampHeight-launchGrade*d*(1-d/60);
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

function curveAt(keys: readonly (readonly [number, number])[], distance: number): number {
  let i = 1;
  while (i < keys.length - 1 && distance > keys[i][0]) i++;
  const [a, first] = keys[i - 1];
  const [b, last] = keys[i];
  const t = clamp01((distance - a) / (b - a));
  return mix(first,last,smooth(t));
}

const xPositions = new Float64Array(TRACK_LENGTH+1), zPositions = new Float64Array(TRACK_LENGTH+1);
const heights = new Float64Array(TRACK_LENGTH+1), headings = new Float64Array(TRACK_LENGTH+1);
// Each metre stores three tangent components followed by three surface-normal components.
const frameTable = new Float64Array((TRACK_LENGTH+1)*6);
const bends = new Float64Array(TRACK_LENGTH+1), progress = new Float64Array(TRACK_LENGTH+1);
const sculpture = buildCoaster();
const sin = Math.sin(COASTER.heading), cos = Math.cos(COASTER.heading);

for (let s=0; s<=TRACK_LENGTH; s++) {
  if (s>COASTER.entry && s<=COASTER.end) {
    const p=sculpture[s-COASTER.entry];
    xPositions[s]=xPositions[COASTER.entry]-cos*p.a+sin*(70+p.f);
    zPositions[s]=zPositions[COASTER.entry]+sin*p.a+cos*(70+p.f);
    heights[s]=p.y;
    progress[s]=p.progress;
  } else {
    if (s>0) {
      const yaw=curveAt(bearings,s-.5);
      xPositions[s]=xPositions[s-1]+Math.sin(yaw);
      zPositions[s]=zPositions[s-1]+Math.cos(yaw);
    }
    heights[s]=s>=FIRE_RAMP.start && s<=2105 ? fireBridgeHeight(s) : curveAt(elevations,s);
  }
}

for (let s=0; s<=TRACK_LENGTH; s++) {
  const lo=Math.max(0,s-1), hi=Math.min(TRACK_LENGTH,s+1), i=s*6;
  const dx=xPositions[hi]-xPositions[lo], dy=heights[hi]-heights[lo], dz=zPositions[hi]-zPositions[lo];
  const len=Math.hypot(dx,dy,dz);
  const tx=dx/len, ty=dy/len, tz=dz/len;
  const p=s>=COASTER.entry && s<=COASTER.end ? sculpture[s-COASTER.entry] : undefined;
  let nx=p ? -cos*p.upA+sin*p.upF : 0, ny=p?.upY ?? 1, nz=p ? sin*p.upA+cos*p.upF : 0;
  const along=nx*tx+ny*ty+nz*tz;
  nx-=along*tx; ny-=along*ty; nz-=along*tz;
  const n=Math.hypot(nx,ny,nz), rc=Math.cos(p?.roll ?? 0)/n, rs=Math.sin(p?.roll ?? 0)/n;
  frameTable.set([tx,ty,tz,nx*rc+(ty*nz-tz*ny)*rs,ny*rc+(tz*nx-tx*nz)*rs,nz*rc+(tx*ny-ty*nx)*rs],i);
  const yaw=Math.atan2(tx,tz);
  headings[s]=s===TRACK_LENGTH ? Math.PI*2 : s>COASTER.end && yaw<0 ? yaw+Math.PI*2 : yaw;
}
for (let s=1; s<TRACK_LENGTH; s++) {
  const i=s*6, [tx,ty,tz,nx,ny,nz]=frameTable.subarray(i,i+6);
  // Only a turn across the deck generates lateral acceleration. A vertical crest has magnetic normal force.
  bends[s]=((frameTable[i+6]-frameTable[i-6])*(ny*tz-nz*ty)
    +(frameTable[i+7]-frameTable[i-5])*(nz*tx-nx*tz)+(frameTable[i+8]-frameTable[i-4])*(nx*ty-ny*tx))*.5;
}

export interface TrackSample {
  x: number; y: number; z: number; yaw: number; grade: number; curvature: number;
  tx: number; ty: number; tz: number; nx: number; ny: number; nz: number; bx: number; by: number; bz: number;
  stuntZone: 'none' | 'coaster' | 'coaster-launch' | 'fire-rings';
  loopProgress: number; inverted: boolean;
  surface: Surface; segment: number; gap: boolean;
}

export function rampAt(s: number): RampDef | undefined {
  for (const ramp of RAMPS) {
    if (s >= ramp.start && s < ramp.end) return ramp;
  }
  return undefined;
}

export function sampleTrack(s: number, out: TrackSample): TrackSample {
  const distance = Math.min(TRACK_LENGTH, Math.max(0, s));
  const i = Math.min(TRACK_LENGTH - 1, Math.floor(distance));
  const t = distance - i;
  const extension = s - distance;
  const k=i*6;
  let tx=mix(frameTable[k],frameTable[k+6],t);
  let ty=mix(frameTable[k+1],frameTable[k+7],t);
  let tz=mix(frameTable[k+2],frameTable[k+8],t);
  const len=Math.hypot(tx,ty,tz);
  tx/=len; ty/=len; tz/=len;
  const nx=mix(frameTable[k+3],frameTable[k+9],t);
  const ny=mix(frameTable[k+4],frameTable[k+10],t);
  const nz=mix(frameTable[k+5],frameTable[k+11],t);
  const bx=ny*tz-nz*ty, by=nz*tx-nx*tz, bz=nx*ty-ny*tx;
  const width=Math.hypot(bx,by,bz);
  out.tx=tx; out.ty=ty; out.tz=tz;
  out.bx=bx/width; out.by=by/width; out.bz=bz/width;
  out.nx=ty*out.bz-tz*out.by; out.ny=tz*out.bx-tx*out.bz; out.nz=tx*out.by-ty*out.bx;
  out.inverted=out.ny<-.1;
  out.x=mix(xPositions[i],xPositions[i+1],t)+tx*extension;
  out.z=mix(zPositions[i],zPositions[i+1],t)+tz*extension;
  out.y=mix(heights[i],heights[i+1],t);
  const h0=headings[i], h1=headings[i+1], change=h1-h0;
  const shortestTurn=Math.abs(change)<=Math.PI ? change : Math.atan2(Math.sin(change),Math.cos(change));
  out.yaw=t===1 ? h1 : h0+shortestTurn*t;
  out.grade=ty/Math.max(.001,Math.hypot(tx,tz));
  out.stuntZone=s>=COASTER.first && s<COASTER.takeoff ? 'coaster' :
    s>=COASTER.takeoff && s<COASTER.landing ? 'coaster-launch' :
    s>=FIRE_RAMP.takeoff && s<FIRE_RAMP.landing ? 'fire-rings' : 'none';
  out.loopProgress=mix(progress[i],progress[i+1]<progress[i]-.5 ? 1 : progress[i+1],t);
  out.curvature = mix(bends[i], bends[i + 1], t);
  out.surface = s >= WATER_START && s < WATER_END ? 'water' : 'land';
  let segment = 0;
  while (segment < TRACK_SEGMENTS.length - 1 && s >= TRACK_SEGMENTS[segment].end) segment++;
  out.segment = segment;
  const ramp = rampAt(s);
  out.gap = !!ramp && s >= ramp.takeoff && s < ramp.landing;
  return out;
}

export function trackAt(s: number): TrackSample {
  return sampleTrack(s, { x: 0, y: 0, z: 0, yaw: 0, grade: 0, curvature: 0, surface: 'land', segment: 0, gap: false, tx:0, ty:0, tz:1, nx:0, ny:1, nz:0, bx:1, by:0, bz:0, stuntZone:'none', loopProgress:0, inverted:false });
}

/** Fixed world landmark in the coaster bay, measured from the first trough. */
export function coasterLandmark(outboard: number, y: number, forward: number) {
  return { x:xPositions[COASTER.first]-cos*outboard+sin*forward, y,
    z:zPositions[COASTER.first]+sin*outboard+cos*forward, yaw:COASTER.heading };
}

export interface HazardDef {
  id: number;
  type: HazardType;
  s: number;
  lane: number;
  period: number;
  offset: number;
  warn: number;
  active: number;
  length: number;
  width: number;
}

type HazardTiming = readonly [period: number, warn: number, active: number, halfLength: number, halfWidth: number];

const hazardTiming: Record<HazardType, HazardTiming> = {
  fireball: [6.4, 2.05, .85, 3.4, 2.05],
  hammer: [7.2, 2.25, 1.1, 2.7, 2.0],
  flame: [6.6, 1.5, 1.6, 3.9, 2.95],
  laser: [5.8, 1.85, 1, 30, 7.6],
};

const hazardLocations: readonly (readonly [type: HazardType, s: number, lane: number, offset: number])[] = [
  ['fireball', 2538, 2.3, 4.9], ['hammer', 2595, -2.8, 1.6],
  ['flame', 2640, -3.9, .9], ['flame', 2640, 3.9, 4.2],
  ['fireball', 2708, -2.35, 2.1], ['hammer', 2744, 2.1, 3.2],
  ['flame', 2784, -3.9, 2.1], ['flame', 2784, 3.9, 5.4],
  ['laser', 2820, -6.65, 1.8], ['fireball', 2873, .25, 4.7],
  ['hammer', 2925, -2.5, 1.3], ['hammer', 2959, 1.8, 3.1],
  ['flame', 3003, -3.9, 0], ['flame', 3003, 3.9, 3.3],
  ['fireball', 3044, -1.9, 4.4], ['laser', 3083, 6.65, 2.4],
  ['fireball', 3145, 2.3, 1.5], ['hammer', 3188, -2.3, 5.9],
  ['flame', 3234, -3.9, 5.9], ['flame', 3234, 3.9, 2.6],
  ['laser', 3281, -6.65, .5], ['hammer', 3342, 2.8, 2],
  ['fireball', 3390, -1.55, 5.5], ['flame', 3437, -3.9, 3], ['flame', 3437, 3.9, 6.3],
  ['hammer', 3495, .4, 1.7], ['laser', 3540, 6.65, 3.25], ['fireball', 3590, 2.6, 4],
  ['flame', 3643, -3.9, .4], ['flame', 3643, 3.9, 3.7],
  ['hammer', 3701, -2, 1.7], ['fireball', 3754, .55, 3.4], ['laser', 3826, -6.65, 1.26],
];

export const HAZARDS: readonly HazardDef[] = hazardLocations.map(([type, s, lane, offset], id) => {
  const [period, warn, active, length, width] = hazardTiming[type];
  return { id, type, s, lane, period, offset, warn, active, length, width };
});

export interface HazardSample {
  phase: 'idle' | 'warn' | 'active';
  progress: number;
  lane: number;
}

export function sampleHazard(hazard: HazardDef, elapsed: number, out: HazardSample): HazardSample {
  const cycle = ((elapsed + hazard.offset) % hazard.period + hazard.period) % hazard.period;
  out.lane = hazard.lane;
  if (cycle < hazard.warn) {
    out.phase = 'warn';
    out.progress = cycle / hazard.warn;
  } else if (cycle < hazard.warn + hazard.active) {
    out.phase = 'active';
    out.progress = (cycle - hazard.warn) / hazard.active;
    if (hazard.type === 'hammer') out.lane += Math.sin((out.progress - .5) * Math.PI) * 1.8;
  } else {
    out.phase = 'idle';
    out.progress = (cycle - hazard.warn - hazard.active) / (hazard.period - hazard.warn - hazard.active);
  }
  return out;
}

export interface PickupDef {
  s: number;
  lanes: readonly number[];
  gadget: Gadget;
}

export const PICKUPS: readonly PickupDef[] = [
  { s: 110, lanes: [-4.5, 0, 4.5], gadget: 'emp' },
  { s: 336, lanes: [-3.4, 3.4], gadget: 'mine' },
  { s: 601, lanes: [-4, 0, 4], gadget: 'vortex' },
  { s: 838, lanes: [-4.1, 4.1], gadget: 'shield' },
  { s: 1085, lanes: [-3.3, 1.2], gadget: 'emp' },
  { s: 1360, lanes: [-4, 0, 4], gadget: 'mine' },
  { s: 1718, lanes: [-3.4, 0, 3.4], gadget: 'shield' },
  { s: 2118, lanes: [-4.3, 1.3], gadget: 'vortex' },
  { s: 2438, lanes: [-4.2, 0, 4.2], gadget: 'emp' },
  { s: 2681, lanes: [-4, .6, 4.8], gadget: 'mine' },
  { s: 2896, lanes: [-4, 0, 4], gadget: 'shield' },
  { s: 3110, lanes: [-4.3, 0, 4.3], gadget: 'vortex' },
  { s: 3381, lanes: [-5, 1, 4.9], gadget: 'emp' },
  { s: 3580, lanes: [-4, 0, 4], gadget: 'mine' },
  { s: 3796, lanes: [-3.4, 0, 3.4], gadget: 'shield' },
  { s: 4120, lanes: [-3.6, 1.1, 4.1], gadget: 'vortex' },
  { s: 4444, lanes: [-4, 0, 4], gadget: 'emp' },
  { s: 4660, lanes: [-4, 0, 4], gadget: 'mine' },
  { s: 4975, lanes: [-4.4, 0, 4.4], gadget: 'shield' },
  { s: 5300, lanes: [-3.5, 0, 3.5], gadget: 'vortex' },
];
