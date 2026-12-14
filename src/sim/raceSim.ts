import {
  COASTER, COASTER_PADS, FIRE_RAMP, RING_STATIONS, HAZARDS, PICKUPS, RAMPS, TRACK_HALF_WIDTH, TRACK_LENGTH,
  rampAt, sampleHazard, sampleTrack, stormPhase, trackAt,
  type HazardSample, type RampDef,
} from './track.ts';
import {
  BOOST_LABELS, EMPTY_INPUT, GADGET_LABELS, HAZARD_LABELS,
  type Assist, type BoostKind, type DriveAction, type Gadget, type Phase, type RacerId, type RacerState,
  type RaceEvent, type RaceInput, type RaceNotice, type RaceOptions,
} from './types.ts';
import { TrafficContacts } from './contact.ts';
import { PODIUM, podiumRankAt, type PodiumRank } from './podium.ts';

export const TICKS_PER_SECOND = 60;
export const FIXED_STEP = 1 / TICKS_PER_SECOND;
export const STEP = FIXED_STEP;
export const RACE_LIMIT = 300;
export const COUNTDOWN_DURATION = 5;
export const SCENE_DURATION = PODIUM.duration;
const PARRY_WINDOW = .45;
const LANDING_WINDOW = .45;
const HIT_PROTECTION = .85;
const marineRamp = RAMPS.find(ramp => ramp.type === 'marine')!;
const marineLip = trackAt(marineRamp.takeoff).y, marineShore = trackAt(marineRamp.landing).y;

const COUNTDOWN_TICKS = COUNTDOWN_DURATION * TICKS_PER_SECOND;
const WALL = TRACK_HALF_WIDTH - 1;
const AI_IDS = ['luchen', 'aye', 'xiaoman'] as const;
const GRID_LANES = [2.3, -2.3, 2.3, -2.3] as const;

const boostTuning: Record<BoostKind, { duration: number; ceiling: number; kick: number }> = {
  launch: { duration: 1.85, ceiling: 5.2, kick: 7.5 },
  drift: { duration: 1.32, ceiling: 4.5, kick: 2.7 },
  air: { duration: 1.55, ceiling: 6.4, kick: 3.5 },
  landing: { duration: 1.12, ceiling: 4.8, kick: 2.5 },
  parry: { duration: .85, ceiling: 4.2, kick: 2.5 },
  nitro: { duration: 2.0, ceiling: 10.6, kick: 4.9 },
};

const gadgetTuning = {
  emp: { range: 35, warning: .73, impulse: 3.2 },
  mine: { range: 49, warning: 1.12, impulse: 3.8 },
  vortex: { range: 42, warning: .91, impulse: 4.8 },
};

const impactTuning = {
  fireball: { retain: .78, stun: .44 }, hammer: { retain: .78, stun: .48 },
  flame: { retain: .82, stun: .30 }, laser: { retain: .82, stun: .34 },
  gadget: { retain: .84, stun: .34 }, shunt: { retain: .80, stun: .38 },
  rail: { retain: .92, stun: .22 }, contact: { retain: .94, stun: .22 },
} as const;

interface Driver extends RacerState {
  readonly order: number;
  readonly hazardSeen: Uint8Array;
  readonly intent: RaceInput;
  sideSpeed: number;
  previousS: number;
  previousLane: number;
  driftCharge: number;
  driftHeld: boolean;
  boostHeld: boolean;
  sabotageHeld: boolean;
  parryWindow: number;
  stun: number;
  gadgetCooldown: number;
  turboCooldown: number;
  bumpCooldown: number;
  landingAsked: boolean;
  didAirBoost: boolean;
  rampPrimed: boolean;
  lastPickup: number;
  launchArmed: boolean;
  lineJitter: number;
  paceJitter: number;
}

interface Impact {
  hazard?: RaceEvent['hazard'];
  gadget?: Gadget;
  source?: RacerId;
  reason?: RaceEvent['reason'];
  impulse?: number;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const decay = (timer: number) => timer <= FIXED_STEP + 1e-9 ? 0 : timer - FIXED_STEP;
function catchup(gap: number, threshold: number, span: number): number {
  const t = clamp((gap - threshold) / span, 0, 1);
  return t * t * (3 - 2 * t);
}


function crossingFraction(racer: Driver): number {
  if (racer.s < TRACK_LENGTH) return Infinity;
  return (TRACK_LENGTH - racer.previousS) / Math.max(.001, racer.s - racer.previousS);
}

function separation(target: Driver, source: Driver): number {
  return Math.sign(target.lane - source.lane) || Math.sign(target.sideSpeed - source.sideSpeed)
    || (target.order < source.order ? -1 : 1);
}

function driver(id: RacerId, order: number): Driver {
  const s = order < 2 ? 0 : -6.25;
  return {
    id, order, s, lane: GRID_LANES[order],
    speed: 0, y: trackAt(s).y, yaw: 0, pitch: 0, nitro: 1, nitroCharge: 0, hydrofoil: 0, surface: 'land',
    drift: 0, fireTunnelIntensity: 0, ringIndex: 0, ringBurstTime: 0, airborne: false, jumpType: null, boostTime: 0, boostKind: null, gadget: null,
    lock: 0, lockSource: null, lockHazard: -1, lockGadget: null, shield: 0,
    damageFlash: 0, lap: 0, hazardSeen: new Uint8Array(HAZARDS.length), intent: { ...EMPTY_INPUT },
    sideSpeed: 0, previousS: 0, previousLane: 0, driftCharge: 0, driftHeld: false, boostHeld: false, sabotageHeld: false,
    parryWindow: 0, stun: 0, hitCooldown: 0, gadgetCooldown: 0, turboCooldown: 6 + order,
    bumpCooldown: 0, landingWindow: 0, landingAsked: false, didAirBoost: false, rampPrimed: false,
    lastPickup: -1, launchArmed: false, lineJitter: 0, paceJitter: 0,
  };
}

export class RaceSim {
  readonly options: RaceOptions;
  readonly racers: RacerState[];
  readonly player: RacerState;
  readonly rankings: RacerState[];
  readonly events: RaceEvent[] = [];
  readonly notice: RaceNotice = { text: '', until: 0, tone: 'info' };
  phase: Phase;
  tick = 0;
  champion: RacerId | null = null;
  private readonly drivers: Driver[];
  private readonly playerDriver: Driver;
  private readonly rankedDrivers: Driver[];
  private readonly contacts = new TrafficContacts();
  private readonly road = trackAt(0);
  private readonly ahead = trackAt(0);
  private readonly hazardSample: HazardSample = { phase: 'idle', progress: 0, lane: 0 };
  private phaseTick = 0;
  private elapsedTicks = 0;
  private readonly spokenPodiumRanks = new Set<PodiumRank>();
  private randomState: number;

  constructor(options: RaceOptions) {
    this.options = { ...options };
    this.phase = options.mode === 'race' ? 'countdown' : 'racing';
    this.randomState = options.seed >>> 0;
    this.playerDriver = driver(options.hero, 0);
    this.drivers = [this.playerDriver, ...AI_IDS.map((id, i) => driver(id, i + 1))];
    for (let i = 1; i < this.drivers.length; i++) {
      const racer = this.drivers[i];
      racer.lineJitter = (this.random() - .5) * .75;
      racer.paceJitter = (this.random() - .5) * .4;
      racer.turboCooldown += this.random() * 2;
    }
    this.rankedDrivers = this.drivers.slice();
    this.racers = this.drivers;
    this.player = this.playerDriver;
    this.rankings = this.rankedDrivers;
    if (options.mode === 'free') this.show('自由试车 · 无计时压力', 'info', 2.8);
  }

  get phaseTime(): number { return (this.tick - this.phaseTick) / TICKS_PER_SECOND; }
  get elapsed(): number { return this.elapsedTicks / TICKS_PER_SECOND; }
  set elapsed(seconds: number) {
    if (Number.isFinite(seconds)) this.elapsedTicks = Math.max(0, Math.round(seconds * TICKS_PER_SECOND));
  }
  get remaining(): number {
    return this.options.mode === 'free' ? RACE_LIMIT : Math.max(0, RACE_LIMIT * TICKS_PER_SECOND - this.elapsedTicks) / TICKS_PER_SECOND;
  }
  set remaining(seconds: number) {
    if (this.options.mode === 'race' && Number.isFinite(seconds)) this.elapsed = RACE_LIMIT - clamp(seconds, 0, RACE_LIMIT);
  }
  get raceTime(): number { return this.elapsed; }

  get canSkipVictory(): boolean {
    return this.phase === 'victory' && this.phaseTime >= PODIUM.skipAt;
  }

  skipVictory(): boolean {
    if (!this.canSkipVictory) return false;
    this.events.length = 0;
    this.setPhase('results');
    return true;
  }

  setAssist(assist: Assist): void {
    this.options.assist = assist;
  }

  /** Enter the requested station, including the guided flight at its current height. */
  seekFreeRide(metres: number): boolean {
    if (this.options.mode !== 'free' || !Number.isFinite(metres)) return false;
    const checkpoint = clamp(metres, 0, TRACK_LENGTH - 1);
    this.events.length = 0;
    this.setPhase('racing');
    for (const racer of this.drivers) {
      // resetCar backs up to the ramp on a marine gap. Keep the rear row behind that actual grid.
      this.resetCar(racer, racer.order < 2 ? checkpoint : this.player.s - 6.25, 18, GRID_LANES[racer.order]);
      racer.hazardSeen.fill(0);
      racer.lastPickup = -1;
    }
    this.refreshRankings();
    this.show('练习点已切换', 'info');
    return true;
  }

  applyImpact(racer: RacerState, impact: Impact): boolean {
    if (this.phase !== 'racing') return false;
    const hit = this.drivers.find(entry => entry === racer);
    if (!hit || hit.hitCooldown > 0) return false;
    const kind = impact.hazard ?? (impact.gadget ? 'gadget' : impact.reason ?? 'contact');
    const shieldable = kind !== 'rail' && kind !== 'contact';
    hit.hitCooldown = HIT_PROTECTION;
    if (shieldable && (hit.shield > 0 || hit.gadget === 'shield')) {
      if (hit.shield > 0) hit.shield = 0;
      else hit.gadget = null;
      this.events.push({ kind: 'absorb', racer: hit.id, hazard: impact.hazard, source: impact.source });
      if (hit === this.playerDriver) this.show('能量护盾已吸收冲击', 'success');
      return false;
    }
    const tuning = impactTuning[kind];
    const retain = impact.hazard && this.options.assist === 'casual' ? Math.max(.84, tuning.retain) : tuning.retain;
    hit.speed *= retain;
    if (hit.s >= COASTER.first && hit.s < COASTER.takeoff) {
      hit.speed = Math.max(hit.speed, this.options.assist === 'casual' ? 24.5 : 25.5);
    }
    hit.sideSpeed += impact.impulse ?? 0;
    hit.stun = tuning.stun;
    hit.damageFlash = .48;
    this.events.push({ kind: 'hit', racer: hit.id, hazard: impact.hazard, gadget: impact.gadget,
      source: impact.source, reason: impact.reason });
    if (hit === this.playerDriver) {
      const label = impact.hazard ? HAZARD_LABELS[impact.hazard] : impact.gadget ? GADGET_LABELS[impact.gadget]
        : kind === 'rail' ? '擦碰护栏' : '车身碰撞';
      this.show(label + ' · 短暂减速', 'danger', 1.2);
    }
    return true;
  }

  step(input: Readonly<RaceInput> = EMPTY_INPUT): void {
    this.events.length = 0;
    if (this.phase === 'results' || this.phase === 'timeout') return;
    this.tick++;
    if (this.phase === 'victory') {
      if (this.phaseTime >= PODIUM.duration) this.setPhase('results');
      else {
        const rank = podiumRankAt(this.phaseTime);
        if (rank !== null && !this.spokenPodiumRanks.has(rank)) {
          this.spokenPodiumRanks.add(rank);
          this.events.push({ kind: 'podium', rank, racer: this.rankings[rank - 1].id });
        }
      }
      return;
    }
    if (this.phase === 'countdown') {
      this.countdown(input);
      return;
    }

    this.elapsedTicks++;
    if (this.options.mode === 'race' && this.elapsedTicks >= RACE_LIMIT * TICKS_PER_SECOND) {
      this.timeout();
      return;
    }
    for (const racer of this.drivers) {
      racer.previousS = racer.s;
      racer.previousLane = racer.lane;
    }
    const pending = this.contacts.candidates(this.drivers);
    for (const racer of this.drivers) {
      this.advanceDriver(racer, racer === this.playerDriver ? input : this.aiIntent(racer), !!(pending & (1 << racer.order)));
    }

    // Settle this tick's motion before testing pickups, landings and finish crossings.
    const contacts = pending ? this.contacts.resolve(this.drivers) : 0;
    if (pending) {
      for (const racer of this.drivers) if (pending & (1 << racer.order)) this.completeMotion(racer);
    }

    const phase = stormPhase(this.player.s, this.elapsed);
    if (phase < .26 && phase < stormPhase(this.playerDriver.previousS, this.elapsed - FIXED_STEP)) {
      this.events.push({ kind: 'thunder', racer: this.player.id });
    }
    const finisher = this.firstFinisher();
    if (finisher) {
      this.finishRace(finisher);
      return;
    }
    this.bumpCars(contacts);
    this.refreshRankings();
  }

  private random(): number {
    this.randomState = (Math.imul(1664525, this.randomState) + 1013904223) >>> 0;
    return this.randomState / 0x100000000;
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.phaseTick = this.tick;
  }

  private show(text: string, tone: RaceNotice['tone'], duration = 1.9): void {
    this.notice.text = text;
    this.notice.tone = tone;
    this.notice.until = this.tick / TICKS_PER_SECOND + duration;
  }

  private countdown(input: Readonly<RaceInput>): void {
    const racer = this.playerDriver;
    const time = this.tick - this.phaseTick;
    if (time < COUNTDOWN_TICKS && time % TICKS_PER_SECOND === 1) {
      this.events.push({ kind: 'countdown', racer: racer.id, value: Math.ceil((COUNTDOWN_TICKS - time) / TICKS_PER_SECOND) });
    }
    const pressed = input.edges ? input.edges.some(edge => edge.action === 'boost' && edge.down)
      : input.boost && !racer.boostHeld;
    if (pressed && time >= COUNTDOWN_TICKS - 20) racer.launchArmed = true;
    racer.boostHeld = input.boost;
    if (time < COUNTDOWN_TICKS) return;
    this.setPhase('racing');
    this.events.push({ kind: 'start', racer: racer.id });
    this.show('道具光带 · 110 米', 'info', 3);
    if (racer.launchArmed) this.boost(racer, 'launch');
    for (const rival of this.drivers) {
      if (rival !== racer && this.random() < .57) this.boost(rival, 'launch');
    }
  }

  private boost(racer: Driver, kind: BoostKind): void {
    const tuning = boostTuning[kind];
    racer.speed += tuning.kick + (kind === 'air' && racer.rampPrimed ? 1.6 : 0);
    if (!racer.boostKind || tuning.ceiling >= boostTuning[racer.boostKind].ceiling) {
      racer.boostKind = kind;
      racer.boostTime = tuning.duration;
    }
    this.events.push({ kind: 'boost', racer: racer.id, boost: kind });
    if (racer === this.playerDriver) this.show(BOOST_LABELS[kind], 'boost', 1.25);
  }

  private primeRamp(racer: Driver): void {
    racer.rampPrimed = true;
    racer.speed += 3.5;
    racer.boostTime = Math.max(racer.boostTime, .9);
    if (racer === this.playerDriver) this.show('跳台喷射 · 对准落点', 'boost', 1.3);
  }

  private aiIntent(racer: Driver): RaceInput {
    const player = this.playerDriver;
    const road = sampleTrack(racer.s, this.road);
    const ramp = rampAt(racer.s);
    const busy = road.segment === 3;
    const pro = this.options.assist === 'pro';
    const ds = player.s - racer.s;
    const close = Math.abs(ds) < 23;
    const laneWander = Math.sin(this.elapsed * .32 + racer.order * 2.3);
    let targetLane = racer.lineJitter + (pro ? 1.65 : 2.45) * laneWander
      + Math.tanh(road.curvature * 85) * (pro ? 2.6 : 1.4);
    if (racer.id === 'luchen' && close && ds < 8) targetLane = player.lane;
    if (racer.id === 'aye' && close && busy) targetLane = player.lane + Math.sign(player.lane || 1) * 1.65;
    if (racer.id === 'xiaoman' || !racer.gadget || racer.nitro < 2) {
      for (const gate of PICKUPS) {
        if (gate.s < racer.s || gate.s > racer.s + 54) continue;
        let nearest = gate.lanes[0];
        for (const lane of gate.lanes) if (Math.abs(lane - racer.lane) < Math.abs(nearest - racer.lane)) nearest = lane;
        targetLane = nearest;
        break;
      }
    }
    if (busy) {
      for (const hazard of HAZARDS) {
        const distance = hazard.s - racer.s;
        if (distance < -5 || hazard.type === 'laser') continue;
        if (distance > 34) break;
        const sample = sampleHazard(hazard, this.elapsed, this.hazardSample);
        if (sample.phase === 'idle' || Math.abs(targetLane - sample.lane) > hazard.width + 1.1) continue;
        targetLane = sample.lane > 0 ? -3.9 : 3.9;
        break;
      }
    }
    if (ramp && racer.s < ramp.takeoff) targetLane = 0;
    const steer = (targetLane - racer.lane) * .29 - racer.sideSpeed * .076 + road.curvature * racer.speed * .52;
    const hasTarget = this.targetFor(racer, 31) !== undefined;
    const shunt = close && Math.abs(ds) < 7.5 && Math.abs(player.lane - racer.lane) < 2.6;
    const intent = racer.intent;
    intent.steer = clamp(steer, -1, 1);
    intent.drift = (racer.lock > .12 && racer.lock < .32 && racer.id !== 'luchen')
      || (Math.abs(road.curvature) > (pro ? .0075 : .010) && racer.speed > 15);
    const straight = Math.abs(road.curvature) < .009;
    const attack = shunt || !busy || racer.id !== 'aye' || racer.s > 3700;
    const finishSprint = racer.s > TRACK_LENGTH - 360 && (pro || racer.id === 'xiaoman');
    const spendNitro = (racer.turboCooldown === 0 || finishSprint) && racer.nitro > 0 && !racer.airborne
      && !racer.boostKind && straight && attack;
    const jumpAction = pro && (racer.landingWindow > 0
      || (racer.airborne && !racer.didAirBoost && ramp && racer.s > ramp.takeoff + 8));
    intent.boost = Boolean(spendNitro || jumpAction);
    intent.sabotage = racer.gadgetCooldown === 0
      && (racer.gadget === 'shield' ? racer.lock > 0 : hasTarget && (racer.id !== 'aye' || busy || close));
    return intent;
  }

  private advanceDriver(racer: Driver, input: Readonly<RaceInput>, pending: boolean): void {
    const local = racer === this.playerDriver;
    const assisted = this.options.assist === 'casual';
    const road = sampleTrack(racer.s, this.road);
    const ramp = rampAt(racer.s);
    const steer = Number.isFinite(input.steer) ? clamp(input.steer, -1, 1) : 0;
    racer.parryWindow = decay(racer.parryWindow);
    racer.shield = decay(racer.shield);
    racer.hitCooldown = decay(racer.hitCooldown);
    racer.damageFlash = decay(racer.damageFlash);
    racer.stun = decay(racer.stun);
    racer.turboCooldown = decay(racer.turboCooldown);
    racer.gadgetCooldown = decay(racer.gadgetCooldown);
    racer.bumpCooldown = decay(racer.bumpCooldown);
    racer.boostTime = decay(racer.boostTime);
    if (racer.boostTime === 0) racer.boostKind = null;

    if (input.edges) {
      for (const edge of input.edges) this.handleAction(racer, edge.action, edge.down, ramp);
    } else {
      if (racer.driftHeld !== input.drift) this.handleAction(racer, 'drift', input.drift, ramp);
      if (input.sabotage && !racer.sabotageHeld) this.useGadget(racer);
      if (input.boost && !racer.boostHeld) this.handleAction(racer, 'boost', true, ramp);
    }
    racer.driftHeld = input.drift;
    racer.boostHeld = input.boost;
    racer.sabotageHeld = input.sabotage;
    this.resolveLock(racer);
    // Consume the HUD-visible landing window before advancing its final tick.
    if (assisted && racer.landingWindow > 0 && racer.landingWindow <= .22 && racer.s >= FIRE_RAMP.landing && racer.s < FIRE_RAMP.end) {
      racer.landingWindow = 0;
      this.boost(racer, 'landing');
    }
    racer.landingWindow = decay(racer.landingWindow);
    racer.ringBurstTime = decay(racer.ringBurstTime);

    const drifting = input.drift && !racer.airborne && racer.speed > 12;
    const driftTarget = drifting ? 1 : 0;
    racer.drift += (driftTarget - racer.drift) * .13;
    if (drifting) {
      const cornering = Math.abs(steer) > .26 || Math.abs(road.curvature) > .006;
      if (cornering) racer.driftCharge = Math.min(1, racer.driftCharge + FIXED_STEP);
      if (racer.nitro < 2) {
        racer.nitroCharge += FIXED_STEP * (cornering ? .32 : .16);
        if (racer.nitroCharge + 1e-9 >= 1) {
          racer.nitroCharge = Math.max(0, racer.nitroCharge - 1);
          this.refillNitro(racer);
        }
      }
    }

    const approachingRamp = ramp && racer.s < ramp.takeoff;
    if (assisted && approachingRamp && ramp.type === 'up' && racer.s >= ramp.takeoff - 22 && !racer.rampPrimed) {
      this.primeRamp(racer);
    }
    this.updateMotion(racer, steer, local, assisted, road, approachingRamp);
    if (!pending) this.completeMotion(racer, road);
    // Full-width lasers own their lock before the next rival chooses a target.
    // hazardSeen prevents a second trigger even if this driver immediately parries.
    else if (road.segment === 3) this.checkHazards(racer, true);
  }

  private completeMotion(racer: Driver, road = sampleTrack(racer.previousS, this.road)): void {
    const assisted = this.options.assist === 'casual';
    const atRamp = rampAt(racer.previousS) ?? rampAt(racer.s);
    const next = sampleTrack(racer.s, this.ahead);
    if (atRamp) this.jump(racer, atRamp, assisted);
    if (racer.s >= COASTER.first && racer.s < COASTER.takeoff) racer.speed = Math.max(racer.speed, assisted ? 24.5 : 25.5);
    this.stunts(racer, road.inverted, next);
    this.updateSurface(racer, next.surface);
    if (!racer.airborne) {
      racer.y = next.y + (racer.surface === 'water' ? Math.sin(this.elapsed * 3.2 + racer.s * .067) * .034 : 0);
      racer.pitch = -Math.atan(next.grade);
    }
    this.findPickup(racer);
    if (next.segment === 3) this.checkHazards(racer);
    if (racer === this.playerDriver && next.segment !== road.segment) this.announceSegment(next.segment);
    if (this.options.mode === 'free' && racer.s >= TRACK_LENGTH) this.wrap(racer);
  }

  private stunts(racer: Driver, wasInverted: boolean, next: ReturnType<typeof trackAt>): void {
    if (racer.previousS < COASTER.entry && racer.s >= COASTER.entry) this.events.push({kind:'stunt', racer:racer.id, stunt:'s2_enter'});
    if (next.stuntZone === 'coaster') {
      if (next.inverted && !wasInverted) {
        const coil = racer.s < COASTER.second ? 1 : racer.s < COASTER.transfer ? 2 : 3;
        this.events.push({kind:'stunt', racer:racer.id, stunt:'s2_invert', value:coil});
      }
      if (Math.abs(racer.lane) <= 1.65 && COASTER_PADS.some(s => racer.previousS < s && racer.s >= s)) {
        racer.speed = Math.min(38, racer.speed+3.1);
        racer.boostTime = Math.max(racer.boostTime,.7);
        racer.boostKind ??= 'drift';
      }
    }
    if (racer.previousS < COASTER.end && racer.s >= COASTER.end) this.events.push({kind:'stunt', racer:racer.id, stunt:'s3_enter'});
    if (next.stuntZone !== 'fire-rings') return;
    const ring = RING_STATIONS[racer.ringIndex];
    if (ring !== undefined && racer.previousS < ring && racer.s >= ring) {
      racer.ringIndex++;
      racer.didAirBoost = false;
      racer.speed = Math.min(42,racer.speed+1.45);
      racer.ringBurstTime = .40;
      this.events.push({kind:'stunt',racer:racer.id,stunt:'s3_ring',value:racer.ringIndex});
    }
    this.fireEnvelope(racer);
  }

  private fireEnvelope(racer: Driver): void {
    const fade = clamp((FIRE_RAMP.landing-racer.s)/19,0,1);
    racer.fireTunnelIntensity = (racer.ringIndex*.145+racer.ringBurstTime*.52)*fade*fade*(3-2*fade);
  }

  private refillNitro(racer: Driver): void {
    racer.nitro = Math.min(2, racer.nitro + 1);
    if (racer.nitro === 2) racer.nitroCharge = 0;
  }

  private handleAction(racer: Driver, action: DriveAction, down: boolean, ramp?: RampDef): void {
    if (action === 'drift') {
      if (down) racer.parryWindow = PARRY_WINDOW;
      else {
        if (racer.driftCharge >= .46) this.boost(racer, 'drift');
        racer.driftCharge = 0;
      }
    } else if (down && action === 'boost') {
      if (racer.lock > 0 && racer.lock <= PARRY_WINDOW + 1e-9) {
        this.parry(racer);
        if (racer.landingWindow <= 0) return;
      }
      this.useBoostInput(racer, ramp);
    } else if (down) this.useGadget(racer);
  }

  private useBoostInput(racer: Driver, ramp: RampDef | undefined): void {
    if (racer === this.playerDriver && this.elapsed <= .28 && this.options.mode === 'race' && racer.boostKind !== 'launch') {
      this.boost(racer, 'launch');
      return;
    }
    if (racer.airborne) {
      if (ramp && racer.s >= ramp.landing - 7.5) {
        racer.landingAsked = true;
      } else if (!racer.didAirBoost) {
        racer.didAirBoost = true;
        this.boost(racer, 'air');
      }
      return;
    }
    if (racer.landingWindow > 0) {
      racer.landingWindow = 0;
      this.boost(racer, 'landing');
      return;
    }
    if (ramp?.type === 'up' && racer.s < ramp.takeoff && !racer.rampPrimed) {
      this.primeRamp(racer);
      return;
    }
    if (racer.nitro > 0 && racer.boostKind !== 'nitro') {
      racer.nitro--;
      racer.turboCooldown = (this.options.assist === 'pro' ? 5.2 : 8.2) + racer.order * .44 + racer.paceJitter;
      this.boost(racer, 'nitro');
    } else if (racer === this.playerDriver && racer.nitro === 0) {
      this.show('漂移、拾取道具或格挡可补氮', 'info', 1.3);
    }
  }

  private updateMotion(
    racer: Driver, steer: number, local: boolean, assisted: boolean,
    road: ReturnType<typeof trackAt>, approachingRamp: boolean | undefined,
  ): void {
    const water = road.surface === 'water';
    const pro = !assisted;
    const rivalPace = racer.id === 'luchen' ? (pro ? 28.0 : 25.8)
      : racer.id === 'aye' ? (pro ? 27.3 : 25.4)
      : racer.s < 3600 ? (pro ? 26.8 : 25.2) : (pro ? 28.0 : 25.8);
    const base = local ? (pro ? 29.4 : 27.4) : rivalPace + racer.paceJitter;
    let tow = 0;
    if (this.options.mode === 'race') {
      const leader = this.rankedDrivers[0];
      if (local) tow = (pro ? .9 : 2.6) * catchup(leader.previousS - racer.previousS, pro ? 30 : 45, pro ? 75 : 100);
      else {
        const firstRival = leader === this.playerDriver ? this.rankedDrivers[1] : leader;
        tow = (pro ? .9 : 1.6) * catchup(this.playerDriver.previousS - firstRival.previousS, pro ? 30 : 90, 75);
      }
    }
    const magnetic = road.stuntZone === 'coaster';
    const bend = magnetic ? road.curvature*.32 : road.curvature;
    const apex = Math.min(base + tow, Math.max(20.5, Math.sqrt((pro ? 10.2 : 10) / Math.max(.001, Math.abs(bend)))));
    const normalTurbo = racer.boostKind ? boostTuning[racer.boostKind].ceiling
      + (racer.boostKind === 'air' && racer.rampPrimed ? 1.8 : 0) : 0;
    const rampTurbo = approachingRamp && racer.rampPrimed && racer.boostTime > 0 ? 6.4 : 0;
    const ceiling = apex + Math.max(normalTurbo, rampTurbo) - (water ? 1.35 : 0);
    const target = racer.stun > 0 ? ceiling * .82 : ceiling;
    const acceleration = racer.boostTime > 0 ? 12.5 : 6.4;
    racer.speed += clamp(target - racer.speed, -10.6 * FIXED_STEP, acceleration * FIXED_STEP);
    racer.speed = Math.max(magnetic ? (assisted ? 24.5 : 25.5) : 0, racer.speed);
    if (road.stuntZone === 'coaster-launch') racer.speed = clamp(racer.speed,24.5,29.3);
    if (road.stuntZone === 'fire-rings') racer.speed = Math.max(24.5,racer.speed);

    const grip = racer.airborne ? 1.4 : water ? 2.22 : 5.4 - 2.65 * racer.drift;
    const steerScale = local && assisted && approachingRamp ? .68 : 1;
    const yawDemand = steer * steerScale * (.38 + .19 * racer.drift) - bend * racer.speed * (assisted ? .23 : .50);
    racer.yaw += (clamp(yawDemand, -.78, .78) - racer.yaw) * Math.min(1, grip * FIXED_STEP);
    let lateral = Math.sin(racer.yaw) * racer.speed * (racer.airborne ? .23 : .46);
    if (local && assisted) {
      const curveLine = Math.tanh(bend * 94) * 1.85;
      const autoLine = approachingRamp ? 0 : curveLine;
      const guide = approachingRamp ? 1.95 : .72;
      lateral += (autoLine - racer.lane) * guide * (1 - Math.abs(steer) * .91);
    }
    if (road.stuntZone === 'fire-rings') {
      // The guide centres the flight gently, with more pull near the outside of the aperture.
      lateral = lateral*.63 - racer.lane*(.65+.24*Math.abs(racer.lane));
    }
    racer.sideSpeed += (lateral - racer.sideSpeed) * Math.min(1, grip * FIXED_STEP);
    racer.lane += racer.sideSpeed * FIXED_STEP;
    if (Math.abs(racer.lane) > WALL) {
      racer.lane = clamp(racer.lane, -WALL, WALL);
      racer.sideSpeed *= -.23;
      if (Math.abs(steer) > .55 || !assisted) this.applyImpact(racer, { reason: 'rail', impulse: -Math.sign(racer.lane) * 1.8 });
    }
    // The inner lane physically covers a shorter arc at the same surface speed.
    const guided = road.stuntZone === 'coaster-launch' || road.stuntZone === 'fire-rings';
    racer.s += racer.speed * FIXED_STEP * (guided ? 1 : Math.cos(racer.yaw) / Math.max(.74, 1 - bend * racer.lane));
  }

  private jump(racer: Driver, ramp: RampDef, assisted: boolean): void {
    if (!racer.airborne && racer.s >= ramp.takeoff && racer.s < ramp.landing) {
      const clean = racer.speed >= ramp.minSpeed && Math.abs(racer.lane) <= 6.2;
      if (!clean) {
        racer.speed = Math.max(ramp.minSpeed * .85, racer.speed * .94);
        racer.sideSpeed *= .5;
      }
      racer.rampPrimed = clean && (racer.rampPrimed || racer.boostKind === 'nitro'
        || (Math.abs(racer.lane) <= 1.15 && Math.abs(racer.yaw) <= .12));
      if (ramp.type === 'coaster') {
        racer.speed = clamp(racer.speed,24.5,29.3);
        this.events.push({kind:'stunt',racer:racer.id,stunt:'s2_launch'});
      }
      racer.ringIndex = racer.ringBurstTime = racer.fireTunnelIntensity = 0;
      racer.airborne = true;
      racer.jumpType = ramp.type;
      racer.didAirBoost = false;
      racer.landingAsked = false;
      this.events.push({ kind: 'launch', racer: racer.id, ramp: ramp.type });
      if (racer === this.playerDriver) this.show(!clean ? '边缘补跳 · 稳住方向'
        : racer.rampPrimed ? '完美起跳 · 强力空喷' : '腾空 · 可按喷射', 'info');
    }
    if (!racer.airborne) return;
    const distance = ramp.landing - ramp.takeoff;
    const t = clamp((racer.s - ramp.takeoff) / distance, 0, 1);
    if (t === 1) {
      racer.airborne = false;
      racer.rampPrimed = false;
      racer.jumpType = null;
      racer.landingWindow = ramp === FIRE_RAMP ? .8 : LANDING_WINDOW;
      racer.fireTunnelIntensity = racer.ringBurstTime = 0;
      if (ramp === FIRE_RAMP) this.events.push({kind:'stunt',racer:racer.id,stunt:'s3_land'});
      this.events.push({ kind: 'land', racer: racer.id, ramp: ramp.type });
      if ((assisted && ramp !== FIRE_RAMP) || racer.landingAsked) {
        racer.landingWindow = 0;
        this.boost(racer, 'landing');
      }
      return;
    }
    if (ramp.type === 'marine') {
      const lift = 4*ramp.arcHeight*(racer.rampPrimed ? 1.32 : 1);
      racer.y = marineLip+(marineShore-marineLip)*t+lift*t*(1-t);
      racer.pitch = -Math.atan((marineShore-marineLip+lift*(1-2*t))/distance);
    } else {
      racer.y = this.ahead.y;
      racer.pitch = -Math.asin(this.ahead.ty);
    }
    if ((assisted || racer.rampPrimed) && t > .18 && !racer.didAirBoost) {
      racer.didAirBoost = true;
      this.boost(racer, 'air');
    }
  }

  private updateSurface(racer: Driver, surface: RacerState['surface']): void {
    if (racer.surface !== surface) {
      racer.surface = surface;
      this.events.push({ kind: 'surface', racer: racer.id, surface });
      if (racer === this.playerDriver) this.show(surface === 'water' ? '水翼展开 · 港湾滑行' : '水翼收回 · 返回桥面', 'info');
    }
    const target = surface === 'water' ? 1 : 0;
    racer.hydrofoil += clamp(target - racer.hydrofoil, -FIXED_STEP * 3.4, FIXED_STEP * 3.4);
  }

  private findPickup(racer: Driver): void {
    for (let i = racer.lastPickup + 1; i < PICKUPS.length; i++) {
      const gate = PICKUPS[i];
      if (gate.s > racer.s) break;
      racer.lastPickup = i;
      if (gate.s < racer.previousS || racer.airborne) continue;
      let collected = false;
      for (const lane of gate.lanes) if (Math.abs(lane - racer.lane) <= 1.67) collected = true;
      if (!collected) continue;
      racer.gadget = gate.gadget;
      this.refillNitro(racer);
      this.events.push({ kind: 'pickup', racer: racer.id, gadget: gate.gadget });
      if (racer === this.playerDriver) this.show(`拾取 ${GADGET_LABELS[gate.gadget]}`, 'success');
    }
  }

  private targetFor(racer: Driver, range: number): Driver | undefined {
    let bestScore = Number.POSITIVE_INFINITY;
    let target: Driver | undefined;
    for (const rival of this.drivers) {
      const gap = rival.s - racer.s;
      if (rival === racer || rival.lock > 0 || Math.abs(gap) > range) continue;
      const score = Math.abs(gap) + (gap < 0 ? 5.5 : 0) + Math.abs(rival.lane - racer.lane) * .85;
      if (score >= bestScore) continue;
      bestScore = score;
      target = rival;
    }
    return target;
  }

  private useGadget(racer: Driver): void {
    const gadget = racer.gadget;
    if (!gadget || racer.gadgetCooldown > 0) {
      if (!gadget && racer === this.playerDriver) this.show('穿过发光道具带获取损招', 'info', 1.35);
      return;
    }
    if (gadget === 'shield') {
      racer.shield = 5.2;
    } else {
      const target = this.targetFor(racer, gadgetTuning[gadget].range);
      if (!target) {
        if (racer === this.playerDriver) this.show('锁敌范围内暂无可用目标', 'info', 1.35);
        return;
      }
      target.lock = gadgetTuning[gadget].warning;
      target.lockSource = racer.id;
      target.lockGadget = gadget;
      this.events.push({ kind: 'lock', racer: target.id, gadget, source: racer.id });
    }
    racer.gadget = null;
    racer.gadgetCooldown = 2.8;
    this.events.push({ kind: 'sabotage', racer: racer.id, gadget });
    if (racer === this.playerDriver) this.show(`${GADGET_LABELS[gadget]}已部署`, 'success');
  }

  private checkHazards(racer: Driver, lasersOnly = false): void {
    for (const hazard of HAZARDS) {
      if (lasersOnly && hazard.type !== 'laser') continue;
      const dx = racer.s - hazard.s;
      if (dx > hazard.length || racer.hazardSeen[hazard.id] === 1 || racer.airborne) continue;
      if (dx < -Math.max(hazard.length, 11)) break;
      const sample = sampleHazard(hazard, this.elapsed, this.hazardSample);
      if (hazard.type === 'laser') {
        if (racer.lock <= 0 && dx <= 5 && sample.phase !== 'idle') {
          racer.lock = 1.12;
          racer.lockHazard = hazard.id;
          racer.hazardSeen[hazard.id] = 1;
          this.events.push({ kind: 'lock', racer: racer.id, hazard: 'laser' });
          if (racer.driftHeld || racer.parryWindow > 0) this.parry(racer);
        }
        continue;
      }
      const lateral = racer.lane - sample.lane;
      if (sample.phase !== 'active' || dx < -hazard.length || Math.abs(lateral) > hazard.width) continue;
      if (hazard.type === 'fireball' && (dx / hazard.length) ** 2 + (lateral / hazard.width) ** 2 > 1) continue;
      if (hazard.type === 'hammer' && sample.progress > .68) continue;
      racer.hazardSeen[hazard.id] = 1;
      const push = Math.sign(racer.lane - sample.lane || racer.lane || 1) * (hazard.type === 'flame' ? 3.2 : 5.4);
      this.applyImpact(racer, { hazard: hazard.type, impulse: push });
    }
  }

  private clearLock(racer: Driver): void {
    racer.lock = 0;
    racer.lockHazard = -1;
    racer.lockSource = null;
    racer.lockGadget = null;
  }

  private parry(racer: Driver): void {
    this.events.push({ kind: 'parry', racer: racer.id, gadget: racer.lockGadget ?? undefined,
      hazard: racer.lockHazard >= 0 ? 'laser' : undefined, source: racer.lockSource ?? undefined });
    this.clearLock(racer);
    racer.parryWindow = 0;
    this.refillNitro(racer);
    this.boost(racer, 'parry');
    if (racer === this.playerDriver) this.show('偏转格挡 · 回充小喷', 'success', 1.4);
  }

  private resolveLock(racer: Driver): void {
    if (racer.lock <= 0) return;
    if (racer.driftHeld || racer.parryWindow > 0) {
      this.parry(racer);
      return;
    }
    const gadget = racer.lockGadget ?? undefined;
    const hazard = racer.lockHazard >= 0 ? 'laser' : undefined;
    const source = racer.lockSource ?? undefined;
    racer.lock = decay(racer.lock);
    if (racer.lock > 0) return;
    this.clearLock(racer);
    if (gadget && gadget !== 'shield') {
      const attack = gadgetTuning[gadget];
      const attacker = this.drivers.find(candidate => candidate.id === source);
      const direction = attacker ? separation(racer, attacker) : Math.sign(racer.lane) || 1;
      this.applyImpact(racer, { gadget, source, impulse: direction * attack.impulse });
    } else if (hazard) {
      this.applyImpact(racer, { hazard, impulse: -Math.sign(racer.lane || 1) * 3.4 });
    }
  }

  private bumpCars(contacts: number): void {
    for (let a = 0; a < this.drivers.length; a++) {
      const first = this.drivers[a];
      if (first.airborne || first.bumpCooldown > 0) continue;
      for (let b = a + 1; b < this.drivers.length; b++) {
        const second = this.drivers[b];
        if (second.airborne || second.bumpCooldown > 0) continue;
        if (!(contacts & (1 << (a*4+b)))) continue;
        const firstBoosting = first.boostKind === 'nitro';
        const secondBoosting = second.boostKind === 'nitro';
        const direction = separation(first, second);
        first.bumpCooldown = .68;
        second.bumpCooldown = .68;
        if (firstBoosting || secondBoosting) {
          if (firstBoosting) this.applyImpact(second, { source: first.id, reason: 'shunt', impulse: -direction * 6.2 });
          if (secondBoosting) this.applyImpact(first, { source: second.id, reason: 'shunt', impulse: direction * 6.2 });
        } else {
          first.sideSpeed += direction * 1.7;
          second.sideSpeed -= direction * 1.7;
          if (Math.abs(first.speed - second.speed) > 9) {
            const struck = first.speed > second.speed ? second : first;
            this.applyImpact(struck, { reason: 'contact' });
          }
        }
        break;
      }
    }
  }

  refreshRankings(): void {
    if (this.champion !== null) return;
    // Four entries, typically already ordered. Move references without allocating each tick.
    for (let i = 1; i < this.rankedDrivers.length; i++) {
      const current = this.rankedDrivers[i];
      let j = i - 1;
      while (j >= 0) {
        const ahead = this.rankedDrivers[j];
        if (ahead.lap > current.lap || (ahead.lap === current.lap
          && (ahead.s > current.s || (ahead.s === current.s && ahead.order < current.order)))) break;
        this.rankedDrivers[j + 1] = ahead;
        j--;
      }
      this.rankedDrivers[j + 1] = current;
    }
  }

  private firstFinisher(): Driver | undefined {
    if (this.options.mode !== 'race') return undefined;
    let winner: Driver | undefined;
    let crossingAt = Infinity;
    for (const racer of this.drivers) {
      const fraction = crossingFraction(racer);
      if (fraction < crossingAt) {
        winner = racer;
        crossingAt = fraction;
      }
    }
    return winner;
  }

  private finishRace(winner: Driver): void {
    this.refreshRankings();
    this.rankedDrivers.sort((a, b) => {
      const first = crossingFraction(a);
      const second = crossingFraction(b);
      if (first !== second) return first - second;
      // Keep distance order for drivers still on the track and grid order for an exact tie.
      return first === Infinity ? 0 : a.order - b.order;
    });
    winner.s = TRACK_LENGTH;
    this.champion = winner.id;
    this.setPhase('victory');
    this.events.push({ kind: 'winner', racer: winner.id, value: this.elapsed });
  }

  private timeout(): void {
    this.elapsedTicks = RACE_LIMIT * TICKS_PER_SECOND;
    this.refreshRankings();
    this.setPhase('timeout');
    this.events.push({ kind: 'timeout', racer: this.player.id });
  }

  private resetCar(racer: Driver, s: number, speed: number, lane: number): void {
    const ramp = rampAt(s);
    racer.s = ramp?.type === 'marine' && s >= ramp.takeoff && s < ramp.landing ? ramp.takeoff - 24 : s;
    const road = sampleTrack(racer.s, this.ahead);
    racer.previousS = racer.s;
    racer.lane = lane;
    racer.y = road.y;
    racer.pitch = -Math.atan(road.grade);
    racer.yaw = 0;
    racer.speed = road.stuntZone === 'none' ? speed : Math.max(speed,this.options.assist === 'casual' ? 24.5 : 25.5);
    racer.sideSpeed = 0;
    racer.surface = road.surface;
    racer.hydrofoil = road.surface === 'water' ? 1 : 0;
    racer.airborne = road.gap;
    racer.jumpType = road.gap ? ramp!.type : null;
    racer.ringIndex = road.stuntZone === 'fire-rings' ? RING_STATIONS.filter(station => station<=s).length : 0;
    racer.ringBurstTime = racer.fireTunnelIntensity = 0;
    if (racer.ringIndex) this.fireEnvelope(racer);
    racer.nitroCharge = 0;
    racer.nitro = 1;
    racer.gadget = null;
    racer.shield = 0;
    racer.hitCooldown = 0;
    racer.gadgetCooldown = 0;
    racer.turboCooldown = 6 + racer.order;
    racer.bumpCooldown = 0;
    racer.driftHeld = racer.boostHeld = racer.sabotageHeld = false;
    racer.launchArmed = false;
    racer.lap = 0;
    racer.damageFlash = 0;
    racer.rampPrimed = false;
    racer.didAirBoost = false;
    racer.landingWindow = 0;
    racer.landingAsked = false;
    racer.parryWindow = 0;
    racer.drift = 0;
    racer.driftCharge = 0;
    racer.boostTime = 0;
    racer.boostKind = null;
    racer.stun = 0;
    this.clearLock(racer);
  }

  private wrap(racer: Driver): void {
    racer.s -= TRACK_LENGTH;
    racer.lap++;
    racer.hazardSeen.fill(0);
    racer.lastPickup = -1;
    if (racer === this.playerDriver) this.show(`自由试车 · 第 ${racer.lap + 1} 圈`, 'info');
  }

  private announceSegment(segment: number): void {
    if (segment === 1) this.show('飞天回环 · 压过中央青色加速带', 'info', 2.8);
    if (segment === 2) this.show('火圈飞跃 · 对准五环，落地接小喷', 'info', 2.8);
    if (segment === 3) this.show('工业试验场 · 留意落点与红光锁定', 'danger', 2.8);
    if (segment === 4) this.show('港湾入水坡 · 水翼自动展开', 'info', 2.8);
    if (segment === 5) this.show('暴雨跨海桥 · 终段冲刺', 'info', 2.8);
  }
}
