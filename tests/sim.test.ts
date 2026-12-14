import sounds from '../public/assets/audio/sounds.json' with { type: 'json' };
import script from '../art-src/voice_scripts_v3.json' with { type: 'json' };
import { CommentaryDirector, COMMENTARY_PAIRS } from '../src/audio/CommentaryDirector.ts';
import type { VoiceOptions } from '../src/audio/AudioEngine.ts';
import { createCaptureFixture } from '../src/capture.ts';
import { PODIUM, PODIUM_PLACES, PODIUM_RANKS, podiumPoseTime, podiumRankAt, podiumVoiceId } from '../src/sim/podium.ts';
import { boostPrompt } from '../src/ui/HudController.ts';
import { RaceSim, FIXED_STEP, RACE_LIMIT, TICKS_PER_SECOND } from '../src/sim/raceSim.ts';
import {
  COASTER, COASTER_PADS, FIRE_RAMP, RING_STATIONS, HAZARDS, PICKUPS, RAMPS, TRACK_LENGTH, TRACK_SEGMENTS, WATER_START, WATER_END,
  lightningAt, sampleHazard, trackAt, type HazardSample,
} from '../src/sim/track.ts';
import {
  DEFAULT_SETTINGS, loadBest, loadSettings, recordBest, saveSettings, type StorageLike,
} from '../src/sim/storage.ts';
import {
  DriveInputBuffer, EMPTY_INPUT, RACERS, RANK_LABELS, type Assist, type HeroId, type RacerState, type RaceEvent,
  type RaceInput, type RacerId, type RaceMode,
} from '../src/sim/types.ts';

function check(value: unknown, description: string): asserts value {
  if (!value) throw new Error(description);
}

function equal<T>(actual: T, expected: T, description: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${description} (expected ${String(expected)}, got ${String(actual)})`);
  }
}

function near(actual: number, expected: number, tolerance: number, description: string): void {
  check(Math.abs(actual - expected) <= tolerance, `${description}: ${actual} ≈ ${expected}`);
}

const hz = TICKS_PER_SECOND;
const seed = 42;
let passed = 0;

function test(name: string, run: () => void): void {
  run();
  passed++;
  console.log(`PASS ${name}`);
}

function sim(mode: RaceMode = 'race', hero: HeroId = 'linyu', assist: Assist = 'casual'): RaceSim {
  return new RaceSim({ seed, hero, assist, mode });
}

function frames(race: RaceSim, count: number, input: Readonly<RaceInput> = EMPTY_INPUT): void {
  for (let i = 0; i < count; i++) race.step(input);
}

function place(racer: RacerState, s: number, lane = 0, speed = 24): void {
  const road = trackAt(s);
  Object.assign(racer, { s, lane, speed, y: road.y, yaw: 0, pitch: 0, surface: road.surface });
}

function clearTraffic(race: RaceSim): void {
  for (let i = 1; i < race.racers.length; i++) place(race.racers[i], -1400 - i * 200, i % 2 ? 4 : -4, 0);
}

function event(race: RaceSim, kind: RaceEvent['kind'], id: RacerId = race.player.id): RaceEvent | undefined {
  return race.events.find(entry => entry.racer === id && entry.kind === kind);
}

// This is the entire sensor surface of the driver. Sample the road in view and current
// ground warnings. Neither opponent intent nor a future hazard phase reaches the controls.
function observe(race: RaceSim, sight: number) {
  const p = race.player;
  const here = trackAt(p.s);
  const ahead=trackAt(p.s+22);
  // Signed corner within the surface plane also works when the horizon is upside-down.
  const bend=Math.atan2(ahead.tx*here.bx+ahead.ty*here.by+ahead.tz*here.bz,
    ahead.tx*here.tx+ahead.ty*here.ty+ahead.tz*here.tz);
  const sample: HazardSample = { phase: 'idle', lane: 0, progress: 0 };
  let warningLane: number | null = null;
  if (here.segment === 3) {
    for (const hazard of HAZARDS) {
      const distance = hazard.s - p.s;
      if (distance < 0 || hazard.type === 'laser') continue;
      if (distance > sight) break;
      sampleHazard(hazard, race.elapsed, sample);
      if (sample.phase !== 'idle' && Math.abs(sample.lane - p.lane) < 3) {
        warningLane = Math.round(sample.lane);
        break;
      }
    }
  }
  return {
    driving: race.phase === 'racing', speed: Math.round(p.speed * 3.6), lane: Math.round(p.lane * 2) / 2,
    bend: Math.round(bend * 10) / 10, yaw: Math.round(p.yaw * 10) / 10, warningLane,
    locked: p.lock > 0, landing: boostPrompt(p) === 'landing', airborne: p.airborne,
    boosting: p.boostKind !== null, nitro: p.nitro, gadget: p.gadget,
    carAhead: race.racers.some(r => r !== p && r.s >= p.s && r.s < p.s + 28),
  };
}

function randomStream(initial: number): () => number {
  let state = initial >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function driveWholeRace(assist: Assist, raceSeed: number, hero: HeroId = 'linyu', afterStep?: (race: RaceSim) => void) {
  const race = new RaceSim({ seed: raceSeed, hero, assist, mode: 'race' });
  const random = randomStream(raceSeed ^ 0x48ae71c3);
  const skilled = assist === 'pro';
  const sectors = new Set<number>();
  const ramps = new Set<string>();
  const stunts=new Map(race.racers.map(car=>[car.id,[] as string[]]));
  const pending: { at: number; input: RaceInput }[] = [];
  const keys = new DriveInputBuffer();
  let observeAt = 0, nextBoost = 0, nextGadget = 0;
  let sawLock = false, defend = false, wasDriving = false;
  let locks = 0, parries = 0, impacts = 0, s2Rails = 0;
  let lastS = race.player.s;
  const laneBias = (random() - .5) * 1.7;
  for (let tick = 0; tick <= (RACE_LIMIT + 5 + PODIUM.duration) * hz && race.phase !== 'results' && race.phase !== 'timeout'; tick++) {
    if (tick === observeAt) {
      const v = observe(race, skilled ? 37 : 28);
      let lane = laneBias;
      if (skilled && Math.abs(v.bend) >= .1) lane += Math.sign(v.bend) * 1.6;
      if (v.warningLane !== null && random() < (skilled ? .84 : .59)) lane = v.warningLane > 0 ? -3.6 : 3.6;
      const error = lane - v.lane - 2.8 * v.yaw + (random() - .5) * 1.3;
      const steer = Math.abs(error) > (skilled ? 1.05 : 1.45) ? Math.sign(error) : 0;
      if (v.locked && !sawLock) defend = random() < (skilled ? .71 : .48);
      sawLock = v.locked;
      const drift = v.driving && (v.locked && defend || v.speed > 55 && Math.abs(v.bend) >= (skilled ? .2 : .3));
      let boost = false, sabotage = false;
      if (v.driving && !wasDriving) boost = random() < (skilled ? .74 : .36);
      else if (skilled && (v.landing || v.airborne && !v.boosting)) boost = random() < .67;
      else if (v.driving && tick >= nextBoost && v.nitro > 0 && !v.boosting && v.speed > 64 && Math.abs(v.bend) <= .1) {
        boost = true;
        nextBoost = tick + Math.round(hz * ((skilled ? 6 : 11) + random() * 5));
      }
      if (v.gadget && tick >= nextGadget && (v.gadget === 'shield' ? v.locked : v.carAhead)) {
        sabotage = true;
        nextGadget = tick + 3 * hz;
      }
      wasDriving = v.driving;
      // An observation changes the physical keys 11–14 ticks later (183–233 ms).
      pending.push({ at: tick + 11 + Math.floor(random() * 4), input: { steer, drift, boost, sabotage } });
      observeAt = tick + 8 + Math.floor(random() * 5);
    }
    if (pending[0]?.at === tick) {
      const intent = pending.shift()!.input;
      if (intent.steer === 1) keys.press('KeyA', 'steer-left'); else keys.release('KeyA');
      if (intent.steer === -1) keys.press('KeyD', 'steer-right'); else keys.release('KeyD');
      for (const [key, action] of [['ShiftLeft', 'drift'], ['KeyQ', 'sabotage'], ['Space', 'boost']] as const) {
        if (intent[action]) keys.press(key, action); else keys.release(key);
      }
    }
    const driving = keys.read();
    check(driving.steer === -1 || driving.steer === 0 || driving.steer === 1, 'discrete driving controls');
    race.step(driving);
    afterStep?.(race);
    check(race.player.s >= lastS, 'forward progress including the S3 takeoff');
    lastS = race.player.s;
    sectors.add(trackAt(lastS).segment);
    for (const car of race.racers) {
      check(Number.isFinite(car.s+car.speed+car.lane+car.y+car.yaw+car.pitch+car.fireTunnelIntensity), 'finite driver state');
      if (car.s>=COASTER.first && car.s<COASTER.takeoff) {
        check(!car.airborne && car.speed>=(skilled ? 25.5 : 24.5), 'magnetic speed floor and adherence');
      }
    }
    for (const e of race.events) {
      if (e.kind==='stunt') stunts.get(e.racer)!.push(e.stunt+(e.value ?? '').toString());
      if (e.racer !== hero) continue;
      if (e.kind === 'land' && e.ramp) ramps.add(e.ramp);
      if (e.kind === 'lock') locks++;
      if (e.kind === 'parry') parries++;
      if (e.kind === 'hit') {
        impacts++;
        if (e.reason === 'rail' && trackAt(lastS).segment === 1) s2Rails++;
      }
    }
  }
  const expected=['s2_enter','s2_invert1','s2_invert2','s2_invert3','s2_launch','s3_enter',
    's3_ring1','s3_ring2','s3_ring3','s3_ring4','s3_ring5','s3_land'];
  for (const car of race.racers) {
    equal(stunts.get(car.id)!.join(','),expected.join(','),'once-only ordered stunt events for '+car.id);
    check(car.s>=TRACK_SEGMENTS[5].start,'reached S6 after the hazard and water sectors: '+car.id);
  }
  return { race, sectors, ramps, locks, parries, impacts, s2Rails };
}

test('closed 3D circuit, magnetic frames, two circular bores and the 250-degree Q exit', () => {
  equal(TRACK_LENGTH, 5600, 'route length');
  equal(JSON.stringify(TRACK_SEGMENTS.map(segment => segment.end)), '[800,1700,2480,3900,4900,5600]', 'sector marks');
  equal(PICKUPS[0].s, 110, 'first pickup position');
  const first = trackAt(0);
  const last = trackAt(TRACK_LENGTH);
  near(Math.hypot(last.x - first.x, last.z - first.z), 0, .001, 'closed horizontal loop');
  equal(first.y, last.y, 'track ends meet at same elevation');
  near(last.yaw,2*Math.PI,1e-10,'closed yaw');
  for (let s=0; s<=TRACK_LENGTH; s+=.5) {
    const a=trackAt(s), b=trackAt(s+.5);
    for (const [x,y,z] of [[a.tx,a.ty,a.tz],[a.nx,a.ny,a.nz],[a.bx,a.by,a.bz]]) near(Math.hypot(x,y,z),1,1e-9,'unit axis');
    near(a.tx*a.nx+a.ty*a.ny+a.tz*a.nz,0,1e-9,'normal orthogonal to tangent');
    near((a.by*a.nz-a.bz*a.ny)*a.tx+(a.bz*a.nx-a.bx*a.nz)*a.ty+(a.bx*a.ny-a.by*a.nx)*a.tz,1,1e-9,'right-handed basis');
    check(a.nx*b.nx+a.ny*b.ny+a.nz*b.nz>.99, 'continuous frame through verticals and inversion');
    near(Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z),.5,.034,'3D station spacing');
    if (s<800 || s>=1700) near(Math.hypot(b.x-a.x,b.z-a.z),.5,.00001,'horizontal spacing outside sculpture');
  }
  for (const [bottom,end,radius] of [[COASTER.first,COASTER.second,26],[COASTER.second,COASTER.transfer,30]]) {
    const low=trackAt(bottom), high=trackAt((bottom+end)/2), next=trackAt(end);
    near(high.y-low.y,2*radius,.03,'full vertical diameter');
    check(high.ny<-.99 && high.inverted,'inverted apex');
    near(Math.hypot(next.x-low.x,next.z-low.z),17,.01,'helix pitch');
    const axle=trackAt(COASTER.landing+39-(bottom===COASTER.first ? 8.5 : 25.5));
    near(Math.hypot(high.x-axle.x,high.z-axle.z),0,.04,'return bridge pierces bore axis');
    near(axle.y,30,.01,'piercing bridge level');
  }
  const q=trackAt(COASTER.flare);
  near(q.y,4.5+27.5*(1-Math.cos(250*Math.PI/180)),.01,'partial third coil');
  check(trackAt(COASTER.takeoff).ty<0 && trackAt(COASTER.takeoff).gap,'downward launch lip');
  near(Math.atan(trackAt(FIRE_RAMP.takeoff).grade)*180/Math.PI,15,.25,'upward ski ramp');

});

test('complete deterministic 5,600 m race with four valid ranks before 5:00', () => {
  const { race, sectors, ramps } = driveWholeRace('casual', seed);
  const { race: repeated } = driveWholeRace('casual', seed);
  equal(sectors.size, 6, 'all sectors reached through driving');
  equal(ramps.size, 3, 'all three landings observed');
  equal(race.phase, 'results', 'winner reached settlement');
  equal(race.champion, 'linyu', 'player reached finish first');
  equal(race.rankings[0].s, TRACK_LENGTH, 'winner crossed entire route');
  equal(race.rankings.length, 4, 'exact field size');
  equal(new Set(race.rankings.map(racer => racer.id)).size, 4, 'unique field');
  equal(RANK_LABELS.join(' / '), '冠军 / 亚军 / 季军 / 无名次（路人选手）', 'settlement labels');
  check(race.elapsed > 170 && race.elapsed < RACE_LIMIT && race.remaining > 0, 'race completed within time limit');
  equal(JSON.stringify(race.rankings), JSON.stringify(repeated.rankings), 'same seed and input replay exactly');
  equal(race.elapsed, repeated.elapsed, 'repeat clock');
  console.log(`  Seed ${seed}: ${race.elapsed.toFixed(2)} s, ${race.remaining.toFixed(2)} s remaining`);
});

test('Casual line guidance and both live speed ceilings', () => {
  const casual = sim('free');
  const pro = sim('free', 'linyu', 'pro');
  for (const race of [casual, pro]) {
    clearTraffic(race);
    place(race.player, -500, 0, 0);
    frames(race, 6 * hz);
  }
  near(casual.player.speed, 27.4, 1e-8, 'Casual base speed in m/s');
  near(pro.player.speed, 29.4, 1e-8, 'Pro base speed in m/s');
  for (const race of [casual, pro]) {
    race.step({ ...EMPTY_INPUT, boost: true });
    frames(race, hz, EMPTY_INPUT);
  }
  near(casual.player.speed, 38, 1e-8, 'Casual nitro speed');
  near(pro.player.speed, 40, 1e-8, 'Pro nitro speed');
  const simple = sim('free');
  const manual = sim('free', 'linyu', 'pro');
  for (const race of [simple, manual]) {
    clearTraffic(race);
    place(race.player, 420, 4.2);
    frames(race, 255);
  }
  check(Math.abs(manual.player.lane) > Math.abs(simple.player.lane) + 1.2, 'Casual guidance keeps the car on its line');
  manual.setAssist('casual');
  equal(manual.options.assist, 'casual', 'assist switches live');
});

test('countdown input window, drift release and discrete nitro stock', () => {
  const race = sim();
  frames(race, 282);
  equal(race.phase, 'countdown', 'countdown still running');
  near(race.phaseTime, 4.7, 1e-10, 'fixed step countdown');
  race.step({ ...EMPTY_INPUT, boost: true });
  frames(race, 17);
  equal(race.phase, 'racing', 'five-second countdown ended on tick 300');
  equal(event(race, 'boost')?.boost, 'launch', 'timed launch boost');
  equal(race.remaining, 300, 'countdown consumes none of main timer');
  clearTraffic(race);
  place(race.player, 400, 0, 23);
  frames(race, 35, { ...EMPTY_INPUT, steer: .59, drift: true });
  race.step();
  equal(event(race, 'boost')?.boost, 'drift', 'charged drift release boosts');
  race.player.nitro = 2;
  race.step({ ...EMPTY_INPUT, boost: true });
  equal(event(race, 'boost')?.boost, 'nitro', 'nitro on input edge');
  equal(race.player.nitro, 1, 'one bar consumed');
  frames(race, 2, { ...EMPTY_INPUT, boost: true });
  equal(race.player.nitro, 1, 'holding boost does not spend second bar');
});

test('65 m sky launch and five 27 m-spaced fire rings share the physical flight path', () => {
  equal(COASTER.landing-COASTER.takeoff,65,'sky launch gap');
  equal(FIRE_RAMP.landing-FIRE_RAMP.takeoff,155,'open water span');
  for (const assist of ['pro','casual'] as const) for (const speed of [7,39]) {
    const race=sim('free','linyu',assist);
    clearTraffic(race);
    place(race.player,COASTER.takeoff-.05,5.2,speed);
    let airTicks=0;
    for (let t=0;t<250;t++) {
      race.step();
      if (race.player.airborne) airTicks++;
      if (event(race,'land')) break;
    }
    check(!race.player.airborne && race.player.s>=COASTER.landing,'solid receiving deck');
    check(airTicks/hz>=2.2 && airTicks/hz<=2.8,'trackside shot covers the full 2.2-2.8 s flight');
    place(race.player,FIRE_RAMP.takeoff-.06,6.35,speed);
    let previous=race.player.s, maxHeight=0;
    const breaches: number[]=[];
    for (let t=0;t<650;t++) {
      race.step({...EMPTY_INPUT,steer:1});
      const car=race.player;
      check(car.s>=previous,'slow and wide inputs always progress'); previous=car.s;
      if (car.airborne) {
        near(car.y,trackAt(car.s).y,1e-9,'shared parabolic car altitude');
        maxHeight=Math.max(car.y,maxHeight);
      }
      const ring=race.events.find(e=>e.racer===car.id && e.stunt==='s3_ring');
      if (ring) {
        const index=ring.value!;
        near(car.s,RING_STATIONS[index-1],.75,'ring plane crossing');
        check(Math.abs(car.lane)+1.25<6.8,'entire car fits the hoop even with held steering');
        check(car.fireTunnelIntensity>0 && car.ringBurstTime>0,'live vignette and spark burst');
        breaches.push(index);
      }
      if (event(race,'land')) break;
    }
    equal(breaches.join(','),'1,2,3,4,5','all five hoops');
    near(maxHeight,trackAt(FIRE_RAMP.takeoff).y+FIRE_RAMP.arcHeight,.01,'flight apex');
    equal(race.player.fireTunnelIntensity,0,'vignette clears at touchdown');
    near(race.player.landingWindow,.8,1e-9,'generous landing window on both assists');
    const stock=race.player.nitro;
    if (assist==='pro') frames(race,47);
    equal(boostPrompt(race.player),'landing','landing action available');
    race.step({...EMPTY_INPUT,boost:true});
    equal(event(race,'boost')?.boost,'landing','late press gives landing boost');
    equal(race.player.nitro,stock,'free boost preserves inventory');
  }
});

test('boost pad contact, air boost rearming and free-ride flight checkpoints', () => {
  const race=sim('free','linyu','pro');
  for (const s of [0,COASTER.first,956.5,COASTER.takeoff+15,FIRE_RAMP.start,RING_STATIONS[2]+.2,2670,4150,5160]) {
    check(race.seekFreeRide(s),'accept practice station');
    near(race.player.s,s,1e-8,'exact station');
    equal(race.player.airborne,trackAt(s).gap,'physically initialized flight');
    if (trackAt(s).gap) near(race.player.y,trackAt(s).y,1e-8,'correct flight height');
    race.step();
  }
  const approach=(lane: number) => {
    race.seekFreeRide(COASTER_PADS[0]-.1); clearTraffic(race);
    race.player.lane=lane; race.step(); return race.player.speed;
  };
  check(approach(0)>approach(4)+2,'cyan pad only boosts its lane');
  race.seekFreeRide(RING_STATIONS[0]-.99); clearTraffic(race);
  let opportunities=0;
  for (let i=0;i<450 && race.player.airborne;i++) {
    race.step();
    if (race.events.some(e=>e.stunt==='s3_ring' && e.racer===race.player.id)) {
      race.step({...EMPTY_INPUT,boost:true});
      equal(event(race,'boost')?.boost,'air','each ring rearms a manual air boost');
      opportunities++;
    }
  }
  equal(opportunities,5,'five distinct air boosts');
});

test('smooth land-water transitions, hydrofoil extension and marine return', () => {
  const race = sim('free');
  clearTraffic(race);
  place(race.player, WATER_START - .15);
  const pre = race.player.y;
  race.step();
  equal(event(race, 'surface')?.surface, 'water', 'water entry event');
  equal(race.player.surface, 'water', 'simulation switches to water');
  check(Math.abs(race.player.y - pre) < .1, 'no vertical step at water boundary');
  check(race.player.hydrofoil > 0 && race.player.hydrofoil < 1, 'hydrofoil starts a gradual deployment');
  frames(race, 22);
  equal(race.player.hydrofoil, 1, 'hydrofoil fully deployed');
  place(race.player, WATER_END - .22, 0, 24);
  race.step();
  equal(event(race, 'surface')?.surface, 'land', 'surface switches on marine ramp departure');
  equal(event(race, 'launch')?.ramp, 'marine', 'marine jump launches');
  let landed = false;
  for (let i = 0; i < 160 && !landed; i++) {
    race.step();
    landed = event(race, 'land')?.ramp === 'marine';
  }
  check(landed, 'marine return to the bridge');
  equal(race.player.surface, 'land', 'land grip restored');
  equal(race.player.hydrofoil, 0, 'hydrofoil safely retracted');
});

test('fireball, hammer and flame warnings precede contact only inside the visible strike', () => {
  for (const kind of ['fireball', 'hammer', 'flame'] as const) {
    const race = sim('free');
    clearTraffic(race);
    const hazard = HAZARDS.find(entry => entry.type === kind)!;
    const sample: HazardSample = { phase: 'idle', lane: 0, progress: 0 };
    place(race.player, hazard.s, hazard.lane, 0);
    race.elapsed = 2 * hazard.period - hazard.offset + hazard.warn * .5;
    equal(sampleHazard(hazard, race.elapsed, sample).phase, 'warn', `${kind} telegraph`);
    race.step();
    equal(event(race, 'hit'), undefined, kind + ' warning leaves the car untouched');
    race.elapsed = 2 * hazard.period - hazard.offset + hazard.warn + .45 * hazard.active;
    equal(sampleHazard(hazard, race.elapsed, sample).phase, 'active', `${kind} strike`);
    place(race.player, hazard.s, sample.lane + hazard.width + .55, 0);
    race.step();
    equal(event(race, 'hit'), undefined, kind + ' visual near miss');
    place(race.player, hazard.s, sample.lane, 24);
    race.step();
    equal(event(race, 'hit')?.hazard, kind, `${kind} contact signal`);
    check(race.player.speed < 21 && race.player.hitCooldown > .8, 'Casual softens the strike and protects from the next');
  }
  const pairs = HAZARDS.filter(hazard => hazard.type === 'flame' && hazard.s === 2640);
  equal(pairs.length, 2, 'side-by-side flame emitters');
  check(pairs[0].lane < 0 && pairs[1].lane > 0, 'opposite lanes');
  near(Math.abs(pairs[0].offset - pairs[1].offset), pairs[0].period / 2, 1e-12, 'alternating phase');
});

test('red light parries, held drift, final-window nitro and missed attacks', () => {
  for (const action of ['press', 'hold', 'boost', 'miss'] as const) {
    const race = sim('free', 'linyu', 'pro');
    const sentry = HAZARDS.find(hazard => hazard.type === 'laser')!;
    clearTraffic(race);
    if (action === 'hold') frames(race, hz, { ...EMPTY_INPUT, drift: true });
    place(race.player, sentry.s - 15, .4);
    race.elapsed = 2 * sentry.period - sentry.offset + .5;
    race.step({ ...EMPTY_INPUT, drift: action === 'hold' });
    equal(event(race, 'lock')?.hazard, 'laser', 'turret lock signalled');
    if (action === 'miss') {
      for (let i = 0; i < 74 && !event(race, 'hit'); i++) race.step();
      equal(event(race, 'hit')?.hazard, 'laser', 'ignored red light actually hits');
      check(race.player.speed < 25, 'miss costs speed');
      continue;
    }
    if (action === 'boost') {
      for (let i = 0; i < hz && race.player.lock > .45; i++) race.step();
      check(race.player.lock > 0 && race.player.lock <= .45, 'late boost reaches the counter window');
    }
    const speed = race.player.speed;
    if (action !== 'hold') race.step({ ...EMPTY_INPUT, drift: action === 'press', boost: action === 'boost' });
    equal(event(race, 'parry')?.hazard, 'laser', 'lock reflected with ' + action);
    equal(event(race, 'boost')?.boost, 'parry', 'immediate counter boost');
    equal(race.player.nitro, 2, 'parry adds one unit');
    equal(race.player.lock, 0, 'red light cleared');
    equal(race.player.hitCooldown, 0, 'no hit or impulse was applied');
    check(race.player.speed >= speed, 'parry preserves speed');
  }
});

test('four pickups, bidirectional gadgets, shield and nitro side-shunt', () => {
  for (const gate of PICKUPS.slice(0, 4)) {
    const race = sim('free');
    clearTraffic(race);
    place(race.player, gate.s - .11, gate.lanes[0], 24);
    race.step();
    equal(event(race, 'pickup')?.gadget, gate.gadget, 'crossing a light strip grants its gadget');
    equal(race.player.nitro, 2, 'pickup charges second nitro bar');
  }
  for (const gadget of ['emp', 'mine', 'vortex'] as const) {
    for (const playerAttacks of [true, false]) {
      const race = sim('free');
      clearTraffic(race);
      const rival = race.racers[1];
      place(race.player, 300, -1.4);
      place(rival, 308, 1.9);
      const [shooter, victim] = playerAttacks ? [race.player, rival] : [rival, race.player];
      shooter.gadget = gadget;
      race.step({ ...EMPTY_INPUT, sabotage: playerAttacks });
      equal(event(race, 'sabotage', shooter.id)?.gadget, gadget, 'gadget deploys on player or AI intent');
      equal(victim.lockSource, shooter.id, 'targeted rival receives live warning');
      equal(shooter.gadget, null, 'a launched gadget is consumed');
      let hit = false;
      for (let i = 0; i < 75; i++) {
        race.step();
        if (event(race, 'hit', victim.id)?.gadget === gadget) hit = true;
      }
      check(hit, `${shooter.id} hits ${victim.id} with ${gadget}`);
    }
  }
  const shield = sim('free');
  clearTraffic(shield);
  shield.player.gadget = 'shield';
  shield.step({ ...EMPTY_INPUT, sabotage: true });
  check(shield.player.shield > 0, 'shield deploys');
  const protectedSpeed = shield.player.speed;
  const protectedLane = shield.player.lane;
  check(!shield.applyImpact(shield.player, { hazard: 'hammer', impulse: 5 }), 'shield absorbs entire strike');
  equal(event(shield, 'absorb')?.racer, shield.player.id, 'shield absorption feedback');
  equal(shield.player.speed, protectedSpeed, 'shield keeps speed');
  equal(shield.player.lane, protectedLane, 'shield keeps lane');
  equal(shield.player.shield, 0, 'shield consumed by protective contact');

  for (const playerAttacks of [true, false]) {
    const race = sim('free');
    clearTraffic(race);
    const rival = race.racers[1];
    if (playerAttacks) {
      race.elapsed = 1; // Fireball is between strikes as the cars make contact.
      place(race.player, 2703, -1.4, 25);
      place(rival, 2705, -.2, 25);
      race.step({ ...EMPTY_INPUT, boost: true });
      equal(event(race, 'hit', rival.id)?.reason, 'shunt', 'player nitro shunt');
      frames(race, 6);
      check(rival.lane > 0, 'shunt pushes away from striker, despite the fireball on the opposite side');
    } else {
      place(race.player, -400, 0, 0);
      place(rival, -550, -1, 18);
      for (let i = 0; i < 1100 && rival.boostKind !== 'nitro'; i++) race.step();
      equal(rival.boostKind, 'nitro', 'AI autonomously engages nitro');
      place(race.player, 304, .5, 24);
      place(rival, 301, -.7, rival.speed);
      race.step();
      equal(event(race, 'hit')?.reason, 'shunt', 'AI nitro shunt hits player');
    }
  }
});

test('all four cars survive repeated heavy impacts; only racing ticks consume clock', () => {
  const race = sim();
  frames(race, 5 * hz);
  for (let i = 0; i < race.racers.length; i++) place(race.racers[i], 300 + i * 60, 0, 26);
  for (let strike = 0; strike < 12; strike++) {
    const before = race.remaining;
    const positions = race.racers.map(r => r.s);
    for (const car of race.racers) {
      const speed = car.speed;
      check(race.applyImpact(car, { hazard: 'hammer' }), 'heavy contact registered for ' + car.id);
      near(car.speed, speed * .84, 1e-8, 'Casual retained speed');
      near(car.hitCooldown, .85, 1e-10, 'protection duration');
      check(!race.applyImpact(car, { hazard: 'fireball', impulse: 5 }), 'consecutive hit buffered');
      equal(race.remaining, before, 'instant impact never subtracts race time');
    }
    frames(race, 51);
    equal(race.phase, 'racing', 'every driver keeps racing');
    near(race.remaining, before - .85, 1e-9, 'only elapsed time charged');
    for (const [i, car] of race.racers.entries()) check(car.s > positions[i] + 10, 'all four drivers keep advancing');
  }
  place(race.player, TRACK_LENGTH - .06);
  race.step();
  equal(race.champion, race.player.id, 'heavy hits leave the finish reachable');
  near(race.raceTime, race.elapsed, 1e-10, 'results contain only elapsed race time');
  const finishedClock = sim();
  frames(finishedClock, 5 * hz);
  finishedClock.remaining = FIXED_STEP;
  finishedClock.applyImpact(finishedClock.player, { hazard: 'hammer' });
  equal(finishedClock.phase, 'racing', 'a hit in the final tick cannot time out the field');
  place(finishedClock.player, TRACK_LENGTH - .06);
  finishedClock.step();
  equal(finishedClock.phase, 'timeout', 'crossing at the expired tick is too late');
  equal(finishedClock.champion, null, 'timeout elects no winner');
});

test('capture grids publish current standings and S6 captures a live storm flash', () => {
  for (const name of ['s2-scurve', 's4-hazards', 's5-water', 's6-storm', 'desktop'] as const) {
    const race = createCaptureFixture(name, 'linyu', seed, false)!;
    equal(race.rankings[1], race.player, name + ' stages the player in second');
    check(race.rankings.every((racer, i) => i === 0 || race.rankings[i - 1].s > racer.s), name + ' ranks match the pack');
    if (name === 's6-storm') {
      equal(trackAt(race.player.s).segment, 5, 'S6 bridge section');
      check(lightningAt(race.player.s, race.elapsed) > .35, 'screenshot is inside the first flash');
    }
  }
});

test('capture presets separate the coaster climb and apex, ring breaches and locked storm strike', () => {
  for (const key of ['s2-scurve','s2-coaster-wide','s2-inverted','s2-sky-launch','s3-rings-approach','s3-jump','s3-rings-flight','s4-lookdev','s4-storm-high','s4-storm-low'] as const) {
    const race=createCaptureFixture(key,'linyu',seed,false)!;
    const car=race.player, p=trackAt(car.s);
    if (key==='s2-scurve') check(!p.inverted && p.ty>.80 && p.loopProgress>.13 && p.loopProgress<.24 &&
      car.boostKind==='nitro' && car.boostTime>0,'boosting into the first climb');
    if (key==='s2-inverted' || key==='s2-coaster-wide') check(p.ny<-.99,'inverted capture station');
    if (key==='s2-sky-launch') check(car.airborne && p.stuntZone==='coaster-launch','real Q launch');
    if (key==='s3-rings-approach') check(!car.airborne && car.s>=FIRE_RAMP.takeoff-14 && car.s<=FIRE_RAMP.takeoff-10 &&
      car.speed>30 && car.boostTime>0 && car.nitro===1 && !race.notice.text && !car.lock,'clear ramp crest under power');
    if (key==='s3-jump') check(car.airborne && car.ringIndex===1 && car.s<RING_STATIONS[1],'clearing first ring');
    if (key==='s3-rings-flight') check(car.airborne && car.ringIndex===3 && car.fireTunnelIntensity>.4,'third ring burst');
    if (key==='s4-lookdev') check(p.segment===3 && lightningAt(car.s,race.elapsed)>.35,'locked storm flash peak');
    if (key.startsWith('s4-storm-')) check(p.segment===3 && lightningAt(car.s,race.elapsed)>.25,'active S4 bolt');
  }
});

test('all five possible champions lead a 14.8 s podium with exactly three rank-matched speech cues', () => {
  for (const [hero, winner] of [
    ['linyu', 'linyu'], ['susa', 'susa'], ['linyu', 'luchen'], ['susa', 'aye'], ['linyu', 'xiaoman'],
  ] as const) {
    const race = sim('race', hero);
    frames(race, 5 * hz);
    const champion = race.racers.find(racer => racer.id === winner)!;
    place(champion, TRACK_LENGTH - .06);
    race.step();
    equal(race.champion, winner, 'any racer can end the race on crossing');
    equal(race.rankings[0].id, winner, 'finish-order crown');
    equal(event(race, 'winner', winner)?.racer, winner, 'correct animation and voiceover id');
    equal(race.phase, 'victory', 'began victory scene immediately');
    const remaining = race.remaining;
    const speeches: string[] = [];
    for (let tick = 1; tick < 888; tick++) {
      race.step({ ...EMPTY_INPUT, boost: true, sabotage: true });
      equal(race.phase, 'victory', 'cinematic remains active through tick 887');
      for (const cue of race.events.filter(e => e.kind === 'podium')) {
        check(cue.rank !== undefined, 'rank accompanies the speech');
        equal(tick, ({ 1: 468, 2: 258, 3: 54 })[cue.rank], 'speech starts on its own spotlight');
        equal(cue.racer, race.rankings[cue.rank - 1].id, 'rank belongs to this finisher');
        speeches.push(podiumVoiceId(cue.rank, cue.racer));
      }
    }
    const top3 = race.rankings.slice(0, 3).map(r => r.id);
    equal(new Set(top3).size, 3, 'distinct podium racers');
    equal(speeches.join(','), ['voice/voice_rank3_' + top3[2], 'voice/voice_rank2_' + top3[1],
      'voice/voice_win_' + top3[0]].join(','), 'one ordered speech per rank');
    race.step();
    equal(race.phase, 'results', 'settlement unlocked on fixed tick 888');
    frames(race, 600);
    equal(race.events.length, 0, 'results never repeat podium cues');
    equal(race.remaining, remaining, 'clock freezes at finish');
  }
  const race = sim();
  frames(race, 5 * hz);
  place(race.player, TRACK_LENGTH - .31, 2.2, 27);
  place(race.racers[1], TRACK_LENGTH - .11, -2.2, 15);
  place(race.racers[2], TRACK_LENGTH - .27, 4.1, 33);
  race.step();
  equal(race.champion, 'luchen', 'same-tick finish is ordered by crossing fraction, not total overshoot');
  race.refreshRankings();
  equal(race.rankings.slice(0, 3).map(racer => racer.id).join(','), 'luchen,aye,linyu', 'settlement keeps the same-tick finish order');
});

test('podium skipping opens at 1.2 seconds and goes straight to the frozen four-place result', () => {
  for (const tick of [72, 257, 468, 887]) {
    const race = sim();
    frames(race, 5 * hz);
    check(!race.skipVictory(), 'driving cannot skip to settlement');
    place(race.racers[2], TRACK_LENGTH - .06);
    race.step();
    const order = race.rankings.map(racer => racer.id).join(',');
    frames(race, 71);
    check(!race.canSkipVictory && !race.skipVictory(), 'first 71 victory ticks are protected');
    frames(race, tick - 71);
    check(race.canSkipVictory && race.skipVictory(), 'skip succeeds at tick ' + tick);
    equal(race.phase, 'results', 'same-tick result');
    check(!race.skipVictory() && !race.events.length, 'skip is idempotent and clears any current speech event');
    equal(race.rankings.map(racer => racer.id).join(','), order, 'early exit retains the entire order');
  }
});

test('all 26 duets, 52 turns and 15 podium recordings match the local cast and sound manifest', () => {
  equal(COMMENTARY_PAIRS.length, 26, 'authored duet count');
  equal(script.commentary_pairs.length, 26, 'source script count');
  const ids = new Set<string>();
  for (const pair of COMMENTARY_PAIRS) {
    const authored = script.commentary_pairs.find(row => row.id === pair.id);
    check(authored && authored.trigger === pair.trigger, pair.id + ' trigger');
    equal(pair.first, authored.a.speaker, 'opening speaker');
    equal(authored.b.speaker, pair.first === 'akai' ? 'xiaoli' : 'akai', 'reply speaker');
    check(!('prompt' in pair) && !('text' in pair) && !('subtitle' in pair), 'text-free runtime casting');
    for (const turn of ['a', 'b'] as const) {
      equal(authored[turn].clip, 'comm_' + pair.id + '_' + turn, 'clip spelling');
      ids.add('voice/' + authored[turn].clip);
    }
  }
  for (const id of Object.keys(RACERS) as RacerId[]) {
    for (const rank of PODIUM_PLACES) ids.add(podiumVoiceId(rank, id));
  }
  equal(ids.size, 67, 'unique packaged recordings');
  for (const id of ids) {
    const cue = sounds.sounds[id as keyof typeof sounds.sounds];
    check(cue?.files.mp3 === id + '.mp3' && cue.files.ogg === id + '.ogg', 'registered PCM sources for ' + id);
  }
});

function commentaryHarness() {
  const turns: { id: string; options: VoiceOptions }[] = [];
  const queue = {
    busy: false, clears: 0,
    enqueueVoice(id: string, options: VoiceOptions) { turns.push({ id, options }); this.busy = true; },
    clearVoiceQueue() { this.clears++; this.busy = false; },
    isVoiceBusy() { return this.busy; },
  };
  return { director: new CommentaryDirector(queue), queue, turns };
}

test('live commentary queues the A/B beat, prioritizes each player spectacle, and observes the gameplay cooldown', () => {
  const { director, queue, turns } = commentaryHarness();
  const race = sim();
  frames(race, 300);
  const tick = (time: number, events: RaceEvent[] = []) => {
    race.elapsed = time;
    race.events.splice(0, race.events.length, ...events);
    director.update(race);
  };
  director.update(race);
  equal(turns.length, 2, 'opening pair only');
  queue.busy = false;
  tick(6.48, [{ kind: 'hit', racer: race.player.id }]);
  equal(turns.length, 2, 'cooldown strictly at least 6.5 s');
  tick(6.5, [{ kind: 'parry', racer: race.player.id }]);
  check(turns[2].id.includes('parry_01_a'), 'player defense earns a call after cooldown');
  tick(7, [{ kind: 'stunt', racer: 'aye', stunt: 's2_enter' }]);
  queue.busy = false;
  const stunts = ['s2_enter', 's2_invert', 's2_launch', 's3_enter', 's3_ring', 's3_land'] as const;
  const expected = ['loop_01', 'loop_02', 'loop_03', 'ring_01', 'ring_02', 'ring_03', 'storm_01', 'water_01', 'water_02', 'final_01'];
  for (const [index, stunt] of stunts.entries()) {
    race.player.s = [800, 963, 1501, 1700, 1943.5, 2075][index];
    tick(30 + index, [{ kind: 'stunt', racer: race.player.id, stunt, value: 1 }]);
    if (stunt === 's2_invert' || stunt === 's3_ring') tick(30.1 + index, [{ kind: 'stunt', racer: race.player.id, stunt, value: 2 }]);
  }
  for (const [i, station] of [2480, 4040, 4750, 4900].entries()) { race.player.s = station; tick(40 + i); }
  for (let i = 0; i < expected.length; i++) { queue.busy = false; tick(45 + i); }
  equal(turns.filter((_, i) => i >= 4 && i % 2 === 0).slice(0, expected.length).map(t => t.id).join(','),
    expected.map(id => 'voice/comm_' + id + '_a').join(','), 'each section is kept once and in order while the mic is busy');
  const heard = new Set<string>();
  for (let i = 0; i < turns.length; i += 2) {
    const a = turns[i], b = turns[i + 1];
    check(!heard.has(a.id), 'no repeated pair this race');
    heard.add(a.id);
    check(Object.hasOwn(sounds.sounds, a.id) && Object.hasOwn(sounds.sounds, b.id), 'played authored turns');
    equal(b.id, a.id.slice(0, -1) + 'b', 'reply follows its own setup');
    check(a.options.speaker !== b.options.speaker && b.options.gapBefore === .18, 'real two-host handoff');
    check(!('text' in a.options) && !('subtitle' in b.options), 'transport carries no captions');
  }
});

test('silent racing gets a fresh idle duet, while victory hands the microphone to the three racers', () => {
  for (const fourth of [true, false]) {
    const { director, queue, turns } = commentaryHarness();
    const race = sim();
    frames(race, 300);
    race.events.length = 0;
    race.elapsed = 20;
    place(race.player, 300);
    const originalNotice = { ...race.notice };
    director.update(race);
    race.elapsed = 28.9;
    director.update(race);
    equal(turns.length, 0, 'idle filler waits for sustained silence');
    for (let i = 0; i < 3; i++) {
      race.elapsed = 32 + 13 * i;
      director.update(race);
      check(turns[2 * i]?.id.includes('banter_'), 'idle silence filled within 12 s');
      queue.busy = false;
    }
    equal(new Set(turns.map(t => t.id)).size, 6, 'three distinct idle pairs');
    equal(JSON.stringify(race.notice), JSON.stringify(originalNotice), 'speaking never writes dialogue to the gameplay notice');
    place(race.player, fourth ? 20 : TRACK_LENGTH - .08);
    if (fourth) {
      place(race.racers[1], TRACK_LENGTH - .08);
      place(race.racers[2], 100);
      place(race.racers[3], 90);
    }
    queue.busy = true;
    race.step();
    const clears = queue.clears;
    director.update(race);
    equal(queue.clears, clears + 1, 'victory cancels both racing turns immediately');
    for (let i = 1; i <= 900; i++) {
      race.step();
      director.update(race);
      if (i < 708) equal(turns.length, 6, 'podium speeches have the mic through the champion close-up');
    }
    equal(turns.slice(6).map(t => t.id).join(','), fourth ? 'voice/comm_fourth_01_a,voice/comm_fourth_01_b' : '',
      'only fourth gets one pair on the group photo');
    director.reset();
    check(!queue.busy, 'new race clears the mic');
    const next = sim();
    frames(next, 300);
    director.update(next, true);
    equal(turns.length, fourth ? 8 : 6, 'muted start schedules no voice');
  }
});

test('all live calls respond to the player, including actual positional overtakes, hammer clearance and a close final', () => {
  const start = (s: number) => {
    const h = commentaryHarness(), race = sim();
    frames(race, 300);
    race.elapsed = 28;
    place(race.player, s);
    race.refreshRankings();
    race.events.length = 0;
    h.director.update(race);
    h.queue.busy = false;
    h.turns.length = 0;
    race.elapsed = 35;
    return { ...h, race };
  };
  for (const [kind, pair] of [['hit','hit_01'],['parry','parry_01'],['sabotage','sabotage_01'],
    ['boost','drift_01'],['thunder','storm_03']] as const) {
    const { race, director, turns, queue } = start(kind === 'thunder' ? 2700 : 100);
    race.events.push({ kind, racer: race.racers[1].id });
    director.update(race);
    equal(turns.length, 0, 'rival action does not speak for the player');
    race.events[0].racer = race.player.id;
    director.update(race);
    equal(turns[0]?.id, 'voice/comm_' + pair + '_a', 'player ' + kind);
    if (kind === 'hit') {
      queue.busy = false;
      race.elapsed += 6.5;
      director.update(race);
      equal(turns[2]?.id, 'voice/comm_hit_02_a', 'second collision gets a different callback');
    }
  }
  const pack = start(210);
  place(pack.race.racers[1], 212);
  pack.race.refreshRankings();
  pack.director.update(pack.race);
  equal(pack.turns[0]?.id, 'voice/comm_overtake_02_a', 'lost place');
  pack.race.elapsed += 6.5;
  pack.queue.busy = false;
  place(pack.race.player, 214);
  pack.race.refreshRankings();
  pack.director.update(pack.race);
  equal(pack.turns[2]?.id, 'voice/comm_overtake_01_a', 'gained place');

  const hammer = HAZARDS.find(h => h.type === 'hammer')!;
  const dodge = start(hammer.s + hammer.length - .2);
  dodge.race.elapsed = 8 * hammer.period - hammer.offset + hammer.warn + hammer.active * .5;
  const strike = sampleHazard(hammer, dodge.race.elapsed, { phase: 'idle', lane: 0, progress: 0 });
  place(dodge.race.player, hammer.s + hammer.length + .1, strike.lane + hammer.width + .4);
  dodge.director.update(dodge.race);
  equal(dodge.turns[0]?.id, 'voice/comm_storm_02_a', 'cleared the live hammer near its edge');

  const final = start(5030);
  place(final.race.racers[1], 5038);
  final.race.refreshRankings();
  final.director.update(final.race);
  equal(final.turns[0]?.id, 'voice/comm_final_02_a', 'player duels the leader in the final sector');
});

test('capture fixtures match the exact spotlight, rank order and signature pose for every podium shot', () => {
  for (const [name, rank] of [['podium-rank3', 3], ['podium-rank2', 2], ['podium-rank1', 1], ['podium-group', null]] as const) {
    const race = createCaptureFixture(name, 'linyu', seed, false)!;
    equal(race.phase, 'victory', name);
    equal(podiumRankAt(race.phaseTime), rank, 'capture timeline beat');
    equal(race.rankings[3].id, race.player.id, 'fourth-place host fixture');
    if (rank) equal(PODIUM_RANKS[rank].pose, ({ 1: 'Victory', 2: 'Victory_2nd', 3: 'Victory_3rd' } as const)[rank], 'rank clip');
    else for (const place of PODIUM_PLACES) {
      equal(podiumPoseTime(place, PODIUM.groupAt), 5, 'group holds the last keyframe from its first tick');
    }
  }
  equal(createCaptureFixture('commentary-active', 'linyu', seed, false)?.phase, 'racing', 'commentary HUD fixture');
});

test('full races with authored recording durations cover every spectacle and keep silences within twelve seconds', () => {
  for (const assist of ['casual', 'pro'] as const) {
    let clock = 0, until = 0, longestSilence = 0;
    const played: string[] = [];
    const director = new CommentaryDirector({
      isVoiceBusy: () => clock < until,
      clearVoiceQueue: () => { until = clock; },
      enqueueVoice(id, options) {
        const duration = sounds.sounds[id as keyof typeof sounds.sounds].duration_seconds;
        if (id.endsWith('_a')) {
          check(clock >= until, 'new pair waits for the previous reply');
          played.push(id.slice('voice/comm_'.length, -2));
        }
        until = Math.max(clock, until + (options.gapBefore ?? 0)) + duration / (options.tempo ?? 1);
      },
    });
    driveWholeRace(assist, seed, 'linyu', race => {
      clock = race.tick / hz;
      director.update(race);
      if (race.phase === 'racing') longestSilence = Math.max(longestSilence, clock - until);
    });
    equal(new Set(played).size, played.length, 'no repeated dialogue');
    const required = ['start','s2_enter','s2_invert','s2_launch','s3_enter','s3_rings','s3_land','s4_enter','s5_water','s5_exit','s6_enter'];
    const heard = played.map(id => COMMENTARY_PAIRS.find(pair => pair.id === id)!.trigger);
    equal(heard.filter(trigger => required.includes(trigger)).join(','), required.join(','), 'all 11 race sections aired once, in order');
    check(longestSilence <= 12 + FIXED_STEP, assist + ' longest silence ' + longestSilence);
  }
});

test('Free Ride loops, has no clock penalty and clean construction clears race effects', () => {
  const free = sim('free', 'susa');
  equal(free.phase, 'racing', 'Free Ride begins immediately');
  check(free.seekFreeRide(3150), 'hazard practice checkpoint can be selected');
  equal(free.player.s, 3150, 'practice checkpoint repositioned player');
  place(free.player, TRACK_LENGTH - .09);
  free.elapsed = 450;
  free.step();
  equal(free.phase, 'racing', 'Free Ride never forces a victory cutscene or timeout');
  equal(free.player.lap, 1, 'Free Ride loops continuously');
  equal(free.champion, null, 'no winner during practice');
  equal(free.remaining, 300, 'practice clock does not decrement');
  frames(free, 84);
  free.applyImpact(free.player, { hazard: 'hammer' });
  equal(free.remaining, 300, 'impacts cost no time in practice');
  free.player.nitroCharge = .9;
  free.player.landingWindow = .3;
  free.player.gadget = 'mine';
  check(free.seekFreeRide(4100), 'practice checkpoint after impact');
  equal(free.player.lap, 0, 'practice grid resets its lap');
  equal(free.player.hitCooldown + free.player.damageFlash + free.player.nitroCharge + free.player.landingWindow, 0,
    'practice action windows and charge reset');
  equal(free.player.gadget, null, 'practice inventory reset');

  const restarted = sim('race', 'susa');
  const another = sim('race', 'susa');
  equal(JSON.stringify(restarted.racers), JSON.stringify(another.racers), 'restart has no cross-run racer state');
  equal(restarted.remaining, 300, 'full clock on restart');
  equal(restarted.phase, 'countdown', 'fresh starting grid state');
  equal(restarted.player.gadget, null, 'old inventory cleared');
  equal(restarted.racers.map(racer => racer.id).join(','), 'susa,luchen,aye,xiaoman', 'hero replaces the other protagonist');
  equal(restarted.seekFreeRide(3150), false, 'checkpoint jump cannot alter a ranked race');
});

test('checksummed settings and personal best recover predictably', () => {
  const entries = new Map<string, string>();
  const storage: StorageLike = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
  };
  const settings = { ...DEFAULT_SETTINGS, hero: 'susa' as const, muted: true, voiceMuted: true, quality: 'low' as const };
  check(saveSettings(storage, settings), 'settings written');
  equal(JSON.stringify(loadSettings(storage)), JSON.stringify(settings), 'all preferences round trip');
  check(recordBest(storage, 'susa', 211.22), 'new record saved');
  check(!recordBest(storage, 'susa', 211.85), 'slower time cannot overwrite the best');
  check(recordBest(storage, 'susa', 206.38), 'faster time replaces record');
  equal(loadBest(storage).susa, 206.38, 'winner best retained');
  equal(loadBest(storage).linyu, null, 'records separated by protagonist');
  for (const [key, value] of entries) entries.set(key, value.replace(/"checksum":"./, '"checksum":"?'));
  equal(loadSettings(storage).muted, false, 'checksum rejects altered preferences');
  equal(loadBest(storage).susa, null, 'checksum rejects altered records');
  const denied: StorageLike = {
    getItem: () => { throw new Error('privacy'); },
    setItem: () => { throw new Error('quota'); },
  };
  equal(loadSettings(denied).hero, 'linyu', 'storage denied defaults');
  equal(saveSettings(denied, settings), false, 'storage write failure is recoverable');
});

test('10,000 stochastic fixed ticks preserve finite state and resource bounds', () => {
  const race = sim('free');
  let state = 0xda65bb4a;
  function random(): number {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  }
  const checkpoints = [620, 1020, 1792, 2540, 2760, 3200, 4028, 4690, 5280];
  for (let frame = 0; frame < 10000; frame++) {
    if (frame % 1100 === 0 && frame / 1100 < checkpoints.length) race.seekFreeRide(checkpoints[frame / 1100]);
    if (frame % 607 === 0) race.setAssist(race.options.assist === 'casual' ? 'pro' : 'casual');
    race.step({ steer: random() * 2 - 1, drift: random() > .54, boost: random() > .85, sabotage: random() > .89 });
    for (const racer of race.racers) {
      for (const query of Object.values(racer)) {
        if (typeof query === 'number') check(Number.isFinite(query), `non-finite racer data at tick ${frame}`);
      }
      check(racer.nitroCharge >= 0 && racer.nitroCharge < 1 && racer.nitro >= 0 && racer.nitro <= 2, 'valid resource range');
      check(racer.hydrofoil >= 0 && racer.hydrofoil <= 1 && racer.speed >= 0, 'valid motion range');
    }
  }
  equal(race.tick, 10000, 'all fuzz ticks advanced');
});

test('shared keyboard and touch preserve ordered releases, re-presses, taps and cancellation', () => {
  const buffer = new DriveInputBuffer();
  const race = sim('free');
  clearTraffic(race);
  place(race.player, -120, 0, 26);
  buffer.press('ShiftLeft', 'drift');
  buffer.press(11, 'drift');
  buffer.press('KeyA', 'steer-left');
  for (let i = 0; i < 35; i++) race.step(buffer.read());
  buffer.release('ShiftLeft');
  equal(buffer.read().edges?.length, 0, 'touch still holds the same drift');
  buffer.release(11);
  buffer.press('ShiftRight', 'drift');
  const edge = buffer.read();
  equal(edge.drift, true, 'physical end state is held');
  equal(edge.edges?.map(e => e.down).join(','), 'false,true', 'both logical edges retained in order');
  race.step(edge);
  equal(event(race, 'boost')?.boost, 'drift', 'release discharges old drift on same-tick re-press');
  buffer.press('Space', 'boost');
  buffer.release('Space');
  const tap = buffer.read();
  equal(tap.boost, false, 'short tap ends released');
  race.step(tap);
  equal(event(race, 'boost')?.boost, 'nitro', 'short tap still fires once');
  race.step(buffer.read());
  equal(event(race, 'boost'), undefined, 'tap is consumed only once');
  buffer.press(12, 'sabotage');
  buffer.release(12, true);
  equal(buffer.read().edges?.length, 0, 'cancelled pointer cannot deploy a gadget');
  buffer.clear();
  equal(buffer.peek().steer, 0, 'no stale steering after pause');
  equal(buffer.peek().drift, false, 'no stuck drift after pause');
});

test('continuous drift builds fractional nitro, stores two units and pays an exit boost', () => {
  const race = sim('free');
  clearTraffic(race);
  place(race.player, -1400, 0, 26);
  race.player.nitro = 0;
  const drift = { ...EMPTY_INPUT, drift: true, steer: 1 };
  frames(race, hz, drift);
  near(race.player.nitroCharge, .32, 1e-8, 'one second of steering under drift');
  race.step();
  equal(event(race, 'boost')?.boost, 'drift', 'exit boost independent of partial nitro');
  near(race.player.nitroCharge, .32, 1e-8, 'partial fill survives release');
  frames(race, 2 * hz + 8, drift);
  equal(race.player.nitro, 1, 'drift converted accumulated charge to stock');
  frames(race, 6 * hz, drift);
  equal(race.player.nitro, 2, 'two-unit cap');
  equal(race.player.nitroCharge, 0, 'no extra unit banked behind the cap');
});

test('boost release and re-press between two ticks can claim a landing bonus', () => {
  const race = sim('free', 'linyu', 'pro');
  clearTraffic(race);
  const keys = new DriveInputBuffer();
  place(race.player, RAMPS[0].takeoff - .2, 3, 25);
  keys.press('Space', 'boost');
  for (let i = 0; i < 240 && !event(race, 'land'); i++) race.step(keys.read());
  equal(boostPrompt(race.player), 'landing', 'landing prompt while the old boost press is still held');
  const stock = race.player.nitro;
  keys.release('Space');
  keys.press('Space', 'boost');
  race.step(keys.read());
  equal(event(race, 'boost')?.boost, 'landing', 'new press captured even with identical final held state');
  equal(race.player.nitro, stock, 'the re-press claims the free landing boost');
});

test('simultaneous nitro side contacts push both cars away from each other', () => {
  const race = sim('free', 'linyu', 'pro');
  clearTraffic(race);
  const rival = race.racers[1];
  place(race.player, -250, -.7, 30);
  place(rival, -249, .7, 30);
  for (const car of [race.player, rival]) {
    car.boostKind = 'nitro';
    car.boostTime = 1;
  }
  race.step();
  equal(event(race, 'hit')?.source, rival.id, 'rival shunt registered');
  equal(event(race, 'hit', rival.id)?.source, race.player.id, 'player shunt registered');
  frames(race, 5);
  check(race.player.lane < -.9 && rival.lane > .9, 'both cars physically separate');
});

test('rubber band starts smoothly at the gap thresholds and respects both speed caps', () => {
  function straight(gap: number, assist: Assist) {
    const race = sim('race', 'linyu', assist);
    frames(race, 5 * hz);
    place(race.player, -8000, 0, 27);
    for (let i = 1; i < 4; i++) place(race.racers[i], -8000 + gap - (i - 1) * 75, i % 2 ? 3 : -3, 27);
    race.refreshRankings();
    frames(race, 75);
    return { player: race.player.speed, rival: race.racers[1].speed };
  }
  const casual = straight(32, 'casual');
  near(casual.player, 27.4, 1e-8, 'below 45 m no catch-up');
  const partial = straight(100, 'casual');
  check(partial.player > 27.4 && partial.player < 30, 'intermediate catch-up ramps smoothly');
  near(straight(320, 'casual').player, 30, 1e-8, 'player maximum catch-up is 2.6 m/s');
  near(straight(-320, 'casual').rival - casual.rival, 1.6, 1e-8, 'AI chase limited to 1.6 m/s');
  near(straight(320, 'pro').player, 30.3, 1e-8, 'Pro catch-up capped at 0.9 m/s');
});

test('Pro driver and rivals share corner limits and the same unassisted contact losses', () => {
  const race = sim('free', 'linyu', 'pro');
  clearTraffic(race);
  place(race.player, 1004, 1, 8);
  place(race.racers[1], 1004, -4, 8);
  race.step({ ...EMPTY_INPUT, drift: true, steer: -1 });
  equal(race.player.speed,25.5,'S2 magnetic stator recovers a slow Pro car');
  near(race.racers[1].speed, race.player.speed, 1e-10, 'Pro AI has the same magnetic support');
  const fireball = HAZARDS.find(h => h.type === 'fireball')!;
  for (const order of [0, 1]) {
    const encounter = sim('free', 'linyu', 'pro');
    clearTraffic(encounter);
    const car = encounter.racers[order];
    place(car, fireball.s - .4, fireball.lane, 25);
    encounter.elapsed = 2 * fireball.period - fireball.offset + fireball.warn + .4;
    encounter.step();
    equal(event(encounter, 'hit', car.id)?.hazard, 'fireball', 'S4 strike hits either human or AI on the same line');
    near(car.speed, (25 + 6.4 * FIXED_STEP) * .78, 1e-8, 'both lose the same speed to the live strike');
  }
  for (const impact of [
    { effect: { hazard: 'hammer' }, retain: .78 },
    { effect: { hazard: 'fireball' }, retain: .78 },
    { effect: { hazard: 'flame' }, retain: .82 },
    { effect: { hazard: 'laser' }, retain: .82 },
    { effect: { gadget: 'emp' }, retain: .84 },
    { effect: { reason: 'rail' }, retain: .92 },
    { effect: { reason: 'shunt' }, retain: .80 },
  ] as const) {
    const pack = sim('free', 'linyu', 'pro');
    for (const driver of pack.racers) {
      driver.speed = 25;
      check(pack.applyImpact(driver, impact.effect), 'unprotected driver takes the strike');
      near(driver.speed, 25 * impact.retain, 1e-10, 'same impact factor for each car');
    }
  }
});

test('shield absorbs lateral impulse and red-light defense buffers the full 0.45 seconds', () => {
  for (const deployed of [false, true]) {
    const race = sim('free', 'linyu', 'pro');
    const control = sim('free', 'linyu', 'pro');
    for (const r of [race, control]) {
      clearTraffic(r);
      place(r.player, -150, 1.5, 26);
      r.player.gadget = 'shield';
      r.step({ ...EMPTY_INPUT, sabotage: deployed });
    }
    race.applyImpact(race.player, { gadget: 'vortex', impulse: -5 });
    equal(event(race, 'absorb')?.kind, 'absorb', 'held and deployed shield intercept a gadget');
    for (let i = 0; i < 15; i++) {
      race.step();
      control.step();
      near(race.player.lane, control.player.lane, 1e-9, 'no hidden side impulse on next ticks');
      near(race.player.speed, control.player.speed, 1e-9, 'shielded car keeps its reference speed');
    }
  }
  const sentry = HAZARDS.find(h => h.type === 'laser')!;
  for (const delay of [26, 28]) {
    const race = sim('free', 'linyu', 'pro');
    clearTraffic(race);
    race.step({ ...EMPTY_INPUT, drift: true });
    frames(race, delay - 1);
    place(race.player, sentry.s - 15, .4);
    race.elapsed = 2 * sentry.period - sentry.offset + .5;
    race.step();
    equal(!!event(race, 'parry'), delay === 26, 'released drift buffer at tick ' + delay);
  }
  const race = sim('free', 'linyu', 'pro');
  clearTraffic(race);
  place(race.player, -300, 0, 24);
  const rival = race.racers[1];
  place(rival, -289, 3, 24);
  rival.gadget = 'vortex';
  race.step();
  equal(event(race, 'lock')?.source, rival.id, 'real AI announces its attack');
  race.step({ ...EMPTY_INPUT, drift: true });
  equal(event(race, 'parry')?.gadget, 'vortex', 'AI attack reflected');
  equal(race.player.nitro, 2, 'AI parry earns a unit');
  equal(race.player.boostKind, 'parry', 'AI parry triggers acceleration');
  frames(race, hz);
  near(race.player.lane, 0, 1e-8, 'reflected AI attack produces no lateral shove');
});

test('manual air boost and input just before touchdown give two distinct rewards', () => {
  const race = sim('free', 'linyu', 'pro');
  clearTraffic(race);
  const ramp = RAMPS[0];
  place(race.player, ramp.takeoff - .1, 4, 25);
  race.step();
  check(race.player.airborne, 'normal jump leaves the ramp');
  const stock = race.player.nitro;
  race.step({ ...EMPTY_INPUT, boost: true });
  equal(event(race, 'boost')?.boost, 'air', 'manual air boost');
  for (let i = 0; i < 3 * hz && race.player.s < ramp.landing - 5; i++) race.step();
  check(race.player.airborne && race.player.s >= ramp.landing - 5, 'approach the landing while still in flight');
  race.step({ ...EMPTY_INPUT, boost: true });
  for (let i = 0; i < hz && race.player.airborne; i++) race.step();
  equal(event(race, 'boost')?.boost, 'landing', 'touchdown honors buffered late air press');
  equal(race.player.landingWindow, 0, 'consumed buffer suppresses the manual prompt');
  equal(race.player.nitro, stock, 'neither free boost spends inventory');
});

test('thunder sounds once for each double flash throughout S4-S6', () => {
  for (const s of [2270, 3200, 4070, 5060]) {
    const race = sim('free');
    clearTraffic(race);
    place(race.player, s, 0, 22);
    race.elapsed = 7.9;
    let sounds = 0;
    for (let i = 0; i < hz; i++) {
      race.step();
      if (event(race, 'thunder')) {
        sounds++;
        check(lightningAt(race.player.s, race.elapsed) > .50, 'audio and primary flash share their onset');
      }
    }
    equal(sounds, s >= 2480 ? 1 : 0, 'single thunder roll across both flash pulses');
  }
});

for (const assist of ['casual', 'pro'] as const) {
  test(assist + ' · 20-seed delayed-keyboard full race gate', () => {
    const seeds = randomStream(0x4e454f4e);
    let finished = 0, playerCrossed = 0, wins = 0, timeouts = 0, missedBridge = 0;
    let locks = 0, parries = 0, hits = 0, s2Rails = 0, seconds = 0, margin = 0;
    let fastest = Infinity, slowest = 0;
    for (let i = 0; i < 20; i++) {
      const raceSeed = Math.floor(seeds() * 0x100000000);
      const run = driveWholeRace(assist, raceSeed, i % 2 ? 'susa' : 'linyu');
      const { race } = run;
      if (race.phase === 'timeout') timeouts++;
      if (!run.ramps.has('up') || !run.ramps.has('coaster')) missedBridge++;
      if (race.phase === 'results' && race.rankings[0].s === TRACK_LENGTH) {
        finished++;
        seconds += race.elapsed;
        fastest = Math.min(fastest, race.elapsed);
        slowest = Math.max(slowest, race.elapsed);
        margin += race.rankings[0].s - race.rankings[1].s;
      }
      if (race.player.s >= TRACK_LENGTH) playerCrossed++;
      if (race.champion === race.player.id) wins++;
      locks += run.locks;
      parries += run.parries;
      hits += run.impacts;
      s2Rails += run.s2Rails;
      equal(run.sectors.size, 6, 'player visited all six sectors, seed ' + raceSeed);
      equal(run.ramps.size, 3, 'player landed all three jumps, seed ' + raceSeed);
      near(race.remaining + race.elapsed, RACE_LIMIT, 1e-8, 'clock conservation, seed ' + raceSeed);
    }
    console.log(`  ${assist}: finished=${finished}/20, playerCrossed=${playerCrossed}/20, wins=${wins}/20 (${wins * 5}%), `
      + `mean=${(seconds / finished).toFixed(3)} s, timeouts=${timeouts}, S3 failures=${missedBridge}, `
      + `parries=${parries}/${locks}, hits=${hits}, S2 rail hits=${s2Rails}, range=${fastest.toFixed(2)}–${slowest.toFixed(2)} s, mean winning margin=${(margin / finished).toFixed(1)} m`);
    equal(timeouts, 0, 'zero timeouts');
    equal(missedBridge, 0, 'zero bridge failures');
    equal(finished, 20, 'all twenty races settle after 5,600 m');
    equal(playerCrossed, 20, 'all twenty human drivers physically reach the finish');

    check(wins >= 18, assist + ' win-rate floor');
    check(locks > 0 && parries < locks && hits > 0, 'imperfect defense in live traffic');
    check(seconds / finished >= 175 && seconds / finished <= 195, 'mean race duration in target band');
  });
}

test('bumper, rail-side and four-car contacts stay separated on the straight', () => {
  // Half-width and half-length of each shipped body with wheels, rounded down to centimetres.
  const bounds = { linyu: [1.11, 2.27], luchen: [1.06, 2.36], aye: [1.03, 2.25], xiaoman: [1.09, 2.08], susa: [1.08, 2.27] };
  function separated(a: RacerState, b: RacerState) {
    const [w, l] = bounds[a.id], [otherW, otherL] = bounds[b.id];
    const dx = b.lane - a.lane, dz = b.s - a.s;
    const c = Math.abs(Math.cos(b.yaw - a.yaw)), s = Math.abs(Math.sin(b.yaw - a.yaw));
    // Project onto the lateral and longitudinal axes of a. The caller also checks b's axes.
    return Math.abs(dx * Math.cos(a.yaw) - dz * Math.sin(a.yaw)) >= w + otherW * c + otherL * s
      || Math.abs(dx * Math.sin(a.yaw) + dz * Math.cos(a.yaw)) >= l + otherL * c + otherW * s;
  }
  for (const grid of [
    [[-505.2, 0, 34], [-500, 0, 17]],
    [[-500, 4.25, 24], [-500, 6.5, 24]],
    [[-500, -.8, 24], [-500, -3.25, 24], [-500, 1.65, 24], [-500, 4.1, 24]],
  ]) {
    const race = sim('free');
    clearTraffic(race);
    const pack = race.racers.slice(0, grid.length);
    grid.forEach(([s, lane, speed], i) => place(pack[i], s, lane, speed));
    for (let tick = 0; tick < hz; tick++) {
      const progress = pack.map(car => car.s);
      race.step({ ...EMPTY_INPUT, steer: grid[0][1] === 0 ? 0 : 1 });
      for (const [i, a] of pack.entries()) {
        check(a.s >= progress[i] && Math.abs(a.lane) <= 6.6, `reversal or rail violation by ${a.id} on tick ${tick}`);
        for (const b of pack.slice(i + 1)) {
          check(separated(a, b) || separated(b, a), `overlap of ${a.id} and ${b.id} on tick ${tick}`);
        }
      }
    }
  }
});

test('launch traffic, guided jumps and marine practice keep distinct car centres', () => {
  const practice = sim('free');
  const rowOffset = practice.racers[0].s - practice.racers[2].s;
  check(practice.seekFreeRide(WATER_END + 10), 'select marine jump for practice');
  for (let i = 0; i < 2; i++) {
    near(practice.racers[i].s - practice.racers[i + 2].s, rowOffset, 1e-8, 'marine approach keeps both rows apart');
  }

  // A rear-row launch boost closes the gap while the front row turns away from the grid.
  const grid = new RaceSim({ seed: 309863513, hero: 'linyu', assist: 'casual', mode: 'race' });
  frames(grid, 5 * hz);
  for (let i = 0; i < hz; i++) {
    const previous = grid.player.lane;
    grid.step({ ...EMPTY_INPUT, steer: -1 });
    check(Math.abs(grid.player.lane - previous) <= .25, `abrupt lateral jump at launch tick ${grid.tick}`);
  }

  for (const raceSeed of [1529412755, 3009683383]) {
    const race = new RaceSim({ seed: raceSeed, hero: 'linyu', assist: 'casual', mode: 'race' });
    let driftAt = Infinity;
    for (let tick = 0; tick < 100 * hz && race.player.s < FIRE_RAMP.landing; tick++) {
      if (race.player.s >= 412 && !Number.isFinite(driftAt)) driftAt = tick;
      const drift = tick >= driftAt && tick < driftAt + 35;
      race.step({ ...EMPTY_INPUT, drift, steer: drift ? -1 : 0, boost: tick === 287 });
      for (const [i, a] of race.racers.entries()) {
        for (const b of race.racers.slice(i + 1)) {
          // The narrowest car is over two metres wide. Check the straight grid and ring runway.
          if (a.s < 100 || a.jumpType === 'up' && b.jumpType === 'up') {
            check(Math.hypot(a.s - b.s, a.lane - b.lane) >= 2, `centres coincide in seed ${raceSeed} tick ${tick}`);
          }
        }
      }
    }
    check(race.player.s >= FIRE_RAMP.landing, 'reached the end of the fire ring flight');
  }
});

test('unrelated traffic leaves steering, drifting and nitro unchanged', () => {
  for (const assist of ['casual', 'pro'] as const) {
    const solo = sim('free', 'susa', assist), nearby = sim('free', 'susa', assist);
    for (const race of [solo, nearby]) {
      clearTraffic(race);
      place(race.player, -500, 0, 25);
    }
    place(nearby.racers[1], -500, 5.5, 25);
    for (let i = 0; i < hz; i++) {
      const input = { ...EMPTY_INPUT, steer: i < 22 ? -1 : 0, drift: i < 22, boost: i === 40 };
      solo.step(input);
      nearby.step(input);
      for (const key of ['lane', 's', 'yaw', 'speed', 'drift', 'nitro', 'boostKind', 'boostTime'] as const) {
        equal(nearby.player[key], solo.player[key], `${assist} unchanged ${key} at tick ${i}`);
      }
    }
  }

  // A collision between distant rivals must not pull the player in from the outer rail.
  function laneWithTraffic(rearLane: number) {
    const race = sim('free', 'susa', 'pro');
    place(race.player, -500, 6.35, 25);
    race.player.yaw = -.37;
    place(race.racers[1], -511, 0, 25);
    place(race.racers[2], -620, -1.07, 25);
    place(race.racers[3], -620, rearLane, 25);
    race.step({ ...EMPTY_INPUT, steer: -1 });
    return race.player.lane;
  }
  equal(laneWithTraffic(1.07), laneWithTraffic(4), 'separate pair 120 m behind the player');
});

test('the S4 laser takes priority over a same-tick rival mine without contact', () => {
  const laser = HAZARDS.find(hazard => hazard.type === 'laser')!;
  // Both gaps allow a mine attack, even when the rival is close enough to be checked for contact.
  for (const gap of [19.8, 15]) {
    const race = sim('free', 'linyu', 'pro');
    const rival = race.racers[1];
    place(race.player, laser.s - laser.length - .2, 0, 25);
    place(rival, race.player.s - gap, 0, 25);
    place(race.racers[2], 2500, 0, 25);
    place(race.racers[3], 2330, 0, 25);
    rival.gadget = 'mine';
    race.step();
    equal(race.player.lockHazard, laser.id, `laser owns the lock with a ${gap} m gap`);
    equal(race.player.lockGadget, null, 'mine does not replace the lock');
    equal(event(race, 'lock')?.hazard, 'laser', 'laser warning signalled');
    equal(rival.gadget, 'mine', 'blocked rival keeps the mine');
    equal(event(race, 'sabotage', rival.id), undefined, 'no mine deployed');
  }
});

console.log(`PASS ${passed} simulation scenarios at ${hz} Hz.`);
