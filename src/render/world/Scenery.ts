import {
  BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute, PlaneGeometry, ShaderMaterial, Group, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, TorusGeometry, Vector3,
} from 'three'
import type { ColorRepresentation } from 'three'
import type { SharedTextures } from '../AssetManager'
import { COASTER, FIRE_RAMP, SEA_LEVEL, coasterLandmark, HAZARDS, PICKUPS, RAMPS, TRACK_HALF_WIDTH, TRACK_LENGTH, WATER_START, trackAt } from '../../sim/track'
import type { Gadget, Quality } from '../../sim/types'
import { nearby } from './Deck'
import {
  Form, ShapeBatch, Sign, TrackPose, buildSigns, form, makeBox, makeSignMaterial,
  fixtures, curbYaw, projectedInstances, makeVolumeCone, makeVolumeMaterial, mergeKitPbr, place, span,
} from './geometry'
import { lookdev, stageMaterial } from './lookdev'
import { makeFacadeMaterial, makeStructureMaterial, makeTurntableMaterial, noise } from './materials'

export const STAGES = {
  garage: { s: 22, lane: 18, rise: 0.18 },
  podium: { s: 5555, lane: 17, rise: 0.02 },
} as const

export function stagePose(which: keyof typeof STAGES): TrackPose & { s: number } {
  const stage = STAGES[which]
  const pose = trackAt(stage.s)
  const position = place(pose, stage.lane, stage.rise, 0, new Vector3())
  // The finish straight is a viaduct. The ceremony dock floats on the harbor below it.
  if (which === 'podium') position.y = SEA_LEVEL + stage.rise
  return { x: position.x, y: position.y, z: position.z, yaw: pose.yaw, s: stage.s }
}

export const SIGNAL = 0x43e9ff
export const MAGENTA = 0xff4d9f
export const AMBER = 0xffc248
export const RED = 0xff294f
const NAVY = 0x293953
const STEEL = 0x455571
const CONCRETE = 0x293548
const half = TRACK_HALF_WIDTH
const yardSpacing = 57
const startGate = 10.5
const finishGate = TRACK_LENGTH
const props = ['barrier_panel', 'tyre_wall', 'container', 'cone', 'street_lamp',
  'guardrail_module', 'building_module', 'bridge_pylon', 'laser_turret', 'flame_emitter', 'hammer_gantry', 'pickup_arch', 'coaster_tower', 'lantern_mast', 'monolith_beacon'] as const
export const GADGET_HUES: Record<Gadget, number> = { emp: SIGNAL, mine: 0xff67ad, vortex: 0xffb840, shield: 0x3df8b6 }
const intervals = [0, 800, 1700, 2480, 3900, 4900]

interface Artwork {
  gateLamps: { s: number; position: Vector3; color: Color; falloff: number }[]
  curtains: Form[]
  beams: Form[]
  pipes: Form[]
  towerBraces: Form[]
  structure: Form[]
  lights: Form[]
  towers: Form[]
  circular: Form[]
  rims: Form[]
  props: Record<typeof props[number], Form[]>
  signs: Sign[]
}

function artwork(): Artwork {
  return {
    gateLamps: [], curtains: [], beams: [], pipes: [], towerBraces: [], structure: [], lights: [], towers: [], circular: [], rims: [], signs: [],
    props: { barrier_panel: [], tyre_wall: [], container: [], cone: [], street_lamp: [], guardrail_module: [],
      building_module: [], bridge_pylon: [], laser_turret: [], flame_emitter: [], hammer_gantry: [], pickup_arch: [], coaster_tower: [], lantern_mast: [], monolith_beacon: [] },
  }
}

const rand = (seed: number): number => {
  const a = Math.imul(seed + 0x335a9517, 0x1b873593)
  return ((a ^ (a >>> 13)) >>> 0) / 0xffffffff
}

const a = new Vector3()
const b = new Vector3()

function bar(out: Form[], s: number, pose: TrackPose, from: readonly [number, number, number],
  to: readonly [number, number, number], width: number, color: ColorRepresentation, detail = false): void {
  out.push(span(s, place(pose, ...from, a), place(pose, ...to, b), width, color, detail))
}

function coastalCity(out: Artwork, s: number): void {
  const pose = trackAt(s)
  const sector = pose.segment
  // The last city blocks used to occupy the water between the camera and the coils.
  if (sector !== 0 || s >= 660) return
  for (const side of [-1, 1]) {
    if (side === 1 && (s < 125 || (s > 1710 && s < 2380))) continue
    const hub = pose.y * -1
    out.structure.push(form(s, pose, side * 36, hub + 0.65, 0, 41, 1.3, 31, CONCRETE))
    for (let i = 0; i < 6; i++) {
      const n = Math.round(s) * 31 + i * 19 + side * 63
      const row = Math.floor(i / 2)
      const x = side * (17.5 + row * 28 + 4.4 * rand(n))
      const z = (i % 2 === 0 ? 1 : -1) * (12 + 7 * rand(n * 3))
      const floors = 7 + 24 * rand(n * 8)
      const height = floors * 2.15 * (row === 2 ? 1.4 : 1)
      const width = 7.2 + 14.5 * rand(n * 5)
      const depth = 8.6 + 12.7 * rand(n * 7)
      const rotation = (rand(n * 9) - 0.5) * 0.43
      const color = [0x426083, 0x33466a, 0x5b5975, 0x345972, 0x56677a][i % 5]
      if (row < 2) {
        out.props.building_module.push(form(s, pose, x, hub + 1.3, z, width / 16, height / 40,
          depth / 16, 0xffffff, rotation + (i % 2) * Math.PI / 2, row === 1))
        continue
      }
      out.towers.push(form(s, pose, x, hub + height * 0.5, z, width, height, depth, color, rotation, row === 2 && i % 2 === 1))
      out.towers.push(form(s, pose, x + width * 0.06, hub + height + 2.6, z, width * 0.71, 5.2, depth * 0.71,
        color, rotation, true))
      out.structure.push(form(s, pose, x, hub + 2.2, z, width * 1.13, 4.4, depth * 1.11, CONCRETE, rotation, true))
      if (i % 3 === 0) {
        out.lights.push(form(s, pose, x, hub + height - 2, z - depth * 0.49, width * 0.62, 0.30,
          0.35, side < 0 ? MAGENTA : SIGNAL, rotation, true))
        out.structure.push(form(s, pose, x, hub + height + 5.2, z, 0.32, 6, 0.32, 0x7689a0, rotation, true))
        out.lights.push(form(s, pose, x, hub + height + 8.15, z, 0.32, 0.35, 0.32, RED, rotation, true))
      }
    }
  }
}

function industrialYard(out: Artwork, s: number): void {
  const pose = trackAt(s)
  const inlet = trackAt(s-yardSpacing/2), outlet = trackAt(s+yardSpacing/2)
  for (const side of [-1, 1]) {
    const x = side * 26
    out.structure.push(form(s, pose, x, -pose.y + 0.7, 0, 35, 1.4, 51, CONCRETE))
    const floor = 1.4-pose.y
    const height = 17+7*rand(s+11*side)
    const bay = Math.round((s-2500)/yardSpacing) + (side > 0 ? 1 : 0)
    if (bay % 2 === 0) {
      out.props.building_module.push(form(s,pose,x+side*4,floor,2,1.08,height/40,1.42,
        0x718292,side*Math.PI*.5))
    } else {
      // Recessed glazing sits behind open floor trusses and a shallow sawtooth roof.
      out.towers.push(form(s,pose,x+side*2,floor+height*.35,0,11,height*.69,21,0x344c65))
      const wall = x-side*4.1, eaves = floor+height*.76
      for (const z of [-12,-4,4,12]) {
        bar(out.structure,s,pose,[wall,floor,z],[wall,eaves,z],.44,STEEL)
        if (z < 12) {
          bar(out.structure,s,pose,[wall,eaves-3.2,z],[wall,eaves,z+8],.28,0x677784)
          bar(out.structure,s,pose,[wall,eaves,z],[wall,eaves-3.2,z+8],.22,STEEL)
          out.structure.push(form(s,pose,x+side*1.1,eaves+.2,z+4,11.6,.37,8.0,0x465566,0,false,-.105))
          out.lights.push(form(s,pose,wall-side*.28,eaves-3.42,z+3.6,.13,.12,4.8,0xffb568))
        }
      }
    }
    const tank = x-side*6.4
    const tankZ = side*16, top = floor+height*.72
    bar(out.pipes,s,pose,[tank,floor,tankZ],[tank,top,tankZ],5.2,0x465665)
    for (const t of [.19,.58,.94]) {
      const y = floor+(top-floor)*t
      bar(out.pipes,s,pose,[tank,y,tankZ],[tank,y+.17,tankZ],5.38,0x87939c)
    }
    const flue = x+side*5.7
    bar(out.pipes,s,pose,[flue,floor,-16],[flue,top+8,-16],1.53,0x596470)
    bar(out.pipes,s,pose,[flue,top+6.9,-16],[flue,top+7.25,-16],1.65,0xb8775e)
    out.lights.push(form(s,pose,flue,top+8.15,-16,.38,.28,.38,RED))
    // An open service gantry carries the pipework and amber working lamps above the tank stacks.
    const serviceX = side * (half + 5.4)
    for (const z of [-16, 16]) {
      bar(out.structure,s,pose,[serviceX,-.45,z],[serviceX,6.7,z],.28,STEEL)
      bar(out.structure,s,pose,[serviceX,6.6,z],[serviceX-side*2.7,6.6,z],.24,STEEL)
      bar(out.structure,s,pose,[serviceX,5.2,z],[serviceX-side*1.9,6.6,z],.16,STEEL)
      out.lights.push(form(s,pose,serviceX-side*2.5,6.41,z,.92,.14,.58,AMBER))
    }
    for (const height of [4.7, 5.6]) {
      const pipeX = side * (half + 4.65)
      // Both yards terminate at the very same world-space socket, even through the bend.
      out.pipes.push(span(s,place(inlet,pipeX,height,0,a),place(pose,pipeX,height,0,b),.48,0x98704d))
      out.pipes.push(span(s,place(pose,pipeX,height,0,a),place(outlet,pipeX,height,0,b),.48,0x98704d))
      for (const socket of [pose,outlet]) {
        bar(out.pipes,s,socket,[pipeX,height,-.38],[pipeX,height,.38],.63,0x596575)
        bar(out.structure,s,socket,[pipeX,height-.28,0],[serviceX+side*.5,height-.28,0],.25,STEEL)
      }
      if (s===2500 || s+yardSpacing>=3900) {
        const end=s===2500 ? inlet : outlet
        bar(out.pipes,s,end,[pipeX,height,0],[serviceX+side*.5,height,0],.48,0x98704d)
      }
    }
    for (const socket of s===2500 ? [inlet,pose,outlet] : [pose,outlet]) {
      bar(out.pipes,s,socket,[serviceX+side*.5,1.4-socket.y,0],[serviceX+side*.5,5.85,0],.66,0x5e6265)
    }
    const shelfLane = x - side * 12
    const shelfTop = -0.42
    const shelfThickness = 0.58
    const pierBase = 1.37 - pose.y
    const pierTop = shelfTop - shelfThickness + 0.03
    out.structure.push(form(s, pose, shelfLane, shelfTop - shelfThickness * 0.5, 0.5,
      3.74, shelfThickness, 18.1, STEEL))
    for (const z of [-5.7, 6.8]) {
      out.structure.push(form(s, pose, shelfLane, (pierTop + pierBase) * 0.5, z,
        1.56, pierTop - pierBase, 1.65, 0x506480))
    }
    out.props.container.push(form(s, pose, shelfLane, shelfTop, -4, 1, 1, 1, 0xffffff, Math.PI * 0.5))
    out.props.container.push(form(s, pose, shelfLane, shelfTop, 6, 1, 1, 1, 0xffffff, Math.PI * 0.5, true))
    out.props.barrier_panel.push(form(s, pose, shelfLane - side * 1.54, shelfTop, 1,
      .86, 1, 1, 0xffffff, Math.PI * .5))
    for (const distance of [-9, 13]) {
      out.props.cone.push(form(s, pose, side * (half + 0.4), 0, distance, 1, 1, 1, 0xffffff))
    }
  }
}

function portal(out: Artwork, s: number, width: number, height: number, color: number, signal: number,
  sign?: number): void {
  const pose = trackAt(s)
  for (const side of [-1, 1]) {
    const x = width * side
    out.structure.push(form(s, pose, x, (height - 0.4) * 0.5, 0, 1.30, height + 0.7, 2.3, color))
    out.structure.push(form(s, pose, x - side * 0.44, 0.58, 0, 2.03, 1.17, 3.5, NAVY))
    out.lights.push(form(s, pose, x, height * 0.58, -1.18, 0.17, height * 0.52, 0.12, signal))
    bar(out.structure, s, pose, [x, height - 3.8, 0], [x - side * 4.3, height, 0], 0.64, color)
  }
  out.structure.push(form(s, pose, 0, height, 0, width * 2, 1.05, 2.3, color))
  out.structure.push(form(s, pose, 0, height + 1.07, 0, width * 2 - 2.2, 0.36, 1.55, NAVY))
  out.lights.push(form(s, pose, 0, height - 0.41, -1.17, width * 2 - 0.7, 0.13, 0.11, signal))
  for (const lane of [-width*.65, width*.65]) {
    const practical=s<1700 ? 0xffae57 : signal
    out.gateLamps.push({ s, position: place(pose,lane,height-.49,-.5,new Vector3()),
      color: new Color(practical), falloff: 3.2/(height*height) })
    out.beams.push(form(s, pose, lane, height*.49, -.5, 2.7, height*.92, 3.6, practical))
    out.lights.push(form(s, pose, lane, height-.49, -.5, .66,.11,.52,practical))
  }
  if (sign !== undefined) {
    out.signs.push({ s, pose, x: 0, y: height + 0.56, z: -1.23, width: 6.2, height: 2.1, face: sign })
  }
}

function sectorSupports(out: Artwork, approachPiers: Form[]): void {
  const openings = HAZARDS.filter(h => h.type === 'flame' || h.type === 'laser').map(h => {
    const width = h.type === 'flame' ? 4.45 : 1.43
    return { side: Math.sign(h.lane), start: h.s-width, end: h.s+width }
  })
  const cuts = [...new Set([WATER_START, RAMPS[2].start, ...RAMPS.flatMap(r => [r.takeoff,r.landing]),
    ...openings.flatMap(o => [o.start,o.end])])].sort((a,b) => a-b)
  for (let s = 0; s < TRACK_LENGTH; s += 8) {
    const end = Math.min(s + 8, TRACK_LENGTH)
    const boundaries = [s, ...cuts.filter(x => x > s && x < end), end]
    for (let i=1; i<boundaries.length; i++) {
      const from = boundaries[i-1], to = boundaries[i]
      const centre = (from+to)*.5
      const mid = trackAt(centre)
      if (centre>=COASTER.entry && centre<2480) continue // continuous compact rails are part of the ribbon mesh
      if (mid.gap || mid.surface === 'water' && centre<RAMPS[2].start) continue
      for (const side of [-1,1]) {
        if (openings.some(o => o.side === side && centre > o.start && centre < o.end)) continue
        const lateral = side*(half+.27)
        place(trackAt(from),lateral,0,0,a)
        place(trackAt(to),lateral,0,0,b)
        const dx=b.x-a.x, dy=b.y-a.y, dz=b.z-a.z
        const yaw = Math.atan2(dx,dz), pitch = -Math.atan2(dy,Math.hypot(dx,dz))
        const frame = { x:(a.x+b.x)*.5, y:(a.y+b.y)*.5, z:(a.z+b.z)*.5, yaw }
        out.props.guardrail_module.push(form(centre,frame,0,0,0,1,1,a.distanceTo(b)/8,0xffffff,
          side<0 ? Math.PI : 0,false,side<0 ? -pitch : pitch))
      }
    }
    const pose = trackAt(s)
    if (pose.gap || pose.surface === 'water' && s < RAMPS[2].start) continue
    if (s>=COASTER.entry && s<2480) {
      if ((s>=COASTER.landing || s<COASTER.first) && s%8===0) {
        for (const side of [-1,1]) out.structure.push(form(s,pose,side*(half+.14),.38,0,.14,.85,.23,STEEL))
      }
      continue
    }
    if (s % 40 === 0 && pose.y > 2) {
      const first = out.structure.length
      for (const side of [-1, 1]) {
        out.structure.push(form(s, pose, side * 4.2, -pose.y * 0.5 - 0.42, 0,
          1.85, pose.y + 0.6, 2.8, CONCRETE))
        bar(out.structure, s, pose, [side * 4.28, -3.35, 0], [side * 6.9, -0.58, 0], 0.94, CONCRETE)
      }
      out.structure.push(form(s, pose, 0, -0.86, 0, 12.6, 0.84, 2.55, STEEL))
      if (s>=432 && s<COASTER.entry) approachPiers.push(...out.structure.slice(first))
    }
    if (s % fixtures.lamp.spacing === 0) {
      const side = (s / fixtures.lamp.spacing) % 2 ? 1 : -1
      const lamp = fixtures.lamp
      out.structure.push(form(s,pose,side*(half+.42),-.15,0,1.06,.30,1.18,CONCRETE))
      out.props.street_lamp.push(form(s, pose, side * lamp.base, 0, 0, 1, 1, 1, 0xffffff, side > 0 ? Math.PI : 0))
      out.beams.push(form(s, pose, side*(lamp.base-lamp.inset), lamp.height*.5, 0, 3.1,lamp.height,3.1, s < 1700 ? 0xff8a38 : 0xffb85c))
    }
  }
}

function expressways(out: Artwork): void {
  for (const s of [81, 290, 469, 692]) {
    const pose = trackAt(s)
    const overpass = { x:pose.x,y:pose.y,z:pose.z, yaw: pose.yaw + (s < 800 ? 0.34 : -0.30) }
    out.structure.push(form(s, overpass, 0, 8.2, 0, 88, 1.08, 6.3, CONCRETE))
    out.structure.push(form(s, overpass, 0, 8.83, -3.15, 87.9, 0.29, 0.27, STEEL))
    out.lights.push(form(s, overpass, 0, 8.5, -3.32, 87.8, 0.10, 0.08, 0xffad5c))
    for (const lane of [-35, -9.75, 9.75, 35]) {
      out.structure.push(form(s, overpass, lane, (8.12 - pose.y) * 0.5, 0,
        1.34, 8.12 + pose.y, 2.05, STEEL))
      bar(out.structure, s, overpass, [lane, 5.32, 0], [lane + 4, 7.72, 0], 0.43, STEEL)
    }
  }
}

// Found the towers directly below the outside rail. Knee braces land on the same rail on either side.
function stuntArchitecture(out: Artwork): void {
  for (const [station,side] of [
    [COASTER.first+48, 1], [COASTER.second+133, -1], [COASTER.third+49, -1], [COASTER.flare+5, 1],
  ]) {
    const rail=trackAt(station)
    const seat=place(rail,side*(half+1.6),-.70,0,new Vector3())
    // Offset further out of the riding envelope, including the other turn of the same coil.
    const base={x:seat.x+rail.bx*side*3.8,y:SEA_LEVEL-1.1,z:seat.z+rail.bz*side*3.8,yaw:rail.yaw}
    const height=seat.y-base.y
    out.props.coaster_tower.push(form(station,base,0,0,0,1,height/43.6,1,0xffffff))
    for (const ds of [-6,0,6]) {
      a.set(base.x,seat.y-(ds ? 6.4 : .5),base.z)
      place(trackAt(station+ds),side*(half+.25),-.72,0,b)
      out.towerBraces.push(span(station,a,b,ds ? .62 : 1.0,0x3b4e58))
    }
  }
  // Short, splayed piles carry the two lower troughs to the waterline.
  for (const station of [COASTER.first,COASTER.second,COASTER.transfer]) for (const side of [-1,1]) {
    const rail=trackAt(station)
    place(rail,side*(half-.65),-.68,0,a)
    b.copy(a); b.x+=side*rail.bx; b.z+=side*rail.bz; b.y=SEA_LEVEL-1.
    out.towerBraces.push(span(station,a,b,1.17,0x34464e))
  }
  for (let s=COASTER.landing+4; s<2460; s+=24) {
    const pose=trackAt(s)
    if (pose.gap) continue
    for (const side of [-1,1]) {
      const x=side*(half+.75)
      // The receiving pair reaches over the deck, visible through the nested apertures.
      const arrival = s===fixtures.landingLantern.station
      const reach=arrival ? fixtures.landingLantern.reach : 1, height=arrival ? fixtures.landingLantern.rise : 1
      out.props.lantern_mast.push(form(s,pose,x,0,0,reach,height,arrival ? 1.45 : 1,0xffffff,side>0 ? Math.PI : 0))
      out.beams.push(form(s,pose,x-side*2.12*reach,2.47*height,0,2.1,4.8*height,2.1,0xff8a38))
    }
    // Keep the two circular apertures open beneath their piercing bridge.
    if (s>COASTER.landing+52 && s%48===(COASTER.landing+4)%48) {
      for (const side of [-1,1]) {
        const top=place(pose,side*5.4,-.64,0,a)
        b.copy(top).y=SEA_LEVEL-1.1
        out.pipes.push(span(s,top,b,1.6,STEEL))
      }
    }
  }
  for (const [s,lane,height] of [[FIRE_RAMP.takeoff+17,24,1.33],[FIRE_RAMP.landing+10,41,1.11]]) {
    const road=trackAt(s)
    const base={x:road.x,y:SEA_LEVEL-.35,z:road.z,yaw:road.yaw}
    for (const side of [-1,1]) out.props.monolith_beacon.push(form(s,base,side*lane,0,0,1,height,1,0x79868b))
  }
}

function marineForms(out: Artwork): void {
  for (let s = WATER_START + 10; s < RAMPS[2].start; s += 18) {
    const pose = trackAt(s)
    for (const side of [-1, 1]) {
      const x = side * (half + 1.35)
      bar(out.pipes,s,pose,[x,-.20,0],[x,.30,0],1.18,NAVY)
      bar(out.pipes,s,pose,[x,.17,0],[x,.28,0],1.28,0x627a87)
      bar(out.pipes,s,pose,[x,.29,0],[x,.86,0],.27,STEEL)
      bar(out.pipes,s,pose,[x,.78,0],[x,.85,0],.57,NAVY)
      out.lights.push(form(s, pose, x, 0.94, 0, 0.40, 0.23, 0.60, side < 0 ? SIGNAL : MAGENTA))
    }
  }
  for (const s of [4155, 4299, 4434, 4656, 4820]) {
    const pose = trackAt(s)
    const side = s % 2 === 0 ? 1 : -1
    const x = side * 46
    out.structure.push(form(s, pose, x, -pose.y + 0.64, 0, 31, 1.4, 58, CONCRETE))
    const crane = 0x59819a
    for (const z of [-9, 9]) {
      out.structure.push(form(s, pose, x, 9, z, 1.16, 19, 1.24, crane))
      out.structure.push(form(s, pose, x - side * 7.3, 9, z, 1.16, 19, 1.24, crane))
      bar(out.structure, s, pose, [x, 15.2, z], [x - side * 7.3, 18.6, z], 0.5, crane)
    }
    bar(out.structure, s, pose, [x + side * 6, 19, 0], [x - side * 23, 18.5, 0], 0.85, crane)
    bar(out.structure, s, pose, [x, 23, 0], [x - side * 23, 18.5, 0], 0.46, crane)
    bar(out.structure, s, pose, [x - side * 14, 18.5, 0], [x - side * 14, 7.0, 0], 0.12, STEEL)
    out.lights.push(form(s, pose, x - side * 18.5, 18.65, -0.45, 7, 0.2, 0.16, side > 0 ? SIGNAL : MAGENTA))
    for (let i = 0; i < 3; i++) {
      out.props.container.push(form(s, pose, x + side * (i % 2) * 4.5, 1.3 - pose.y,
        (i - 1) * 6, 1, 1, 1, 0xffffff, Math.PI * 0.5))
    }
  }
}

function bridgeForms(out: Artwork): void {
  for (const s of [4928, 5091, 5264, 5422]) {
    const pose = trackAt(s)
    out.props.bridge_pylon.push(form(s, pose, 0, 0, 0, 1, 1, 1, 0xffffff))
    for (const side of [-1, 1]) {
      const x = side * 9.9
      for (const z of [-64, -42, -18, 18, 42, 64]) {
        const anchor = trackAt(s + z)
        const y = 2.9 + Math.abs(z) * 0.012
        place(pose, x, 23.15 - (64 - Math.abs(z)) * .071, 0, a)
        place(anchor, side * (half + .64), y-1.75, 0, b)
        out.pipes.push(span(s, a, b, .135, 0xa0afbd))
        out.structure.push(form(s, anchor, side*(half+.64), (y-1.75)*.5, 0, .67, y-1.75, 1.25, STEEL))
      }
    }
  }
  portal(out, finishGate, 9.4, 7.0, STEEL, 0x41ffb1, 7)
  const finish = trackAt(finishGate)
  for (const side of [-1, 1]) {
    out.lights.push(form(finishGate, finish, side * 8.18, 4.2, -1.30, 0.20, 5.9, 0.13, SIGNAL))
  }
}

function hazardStationForms(out: Artwork): void {
  for (const hazard of HAZARDS) {
    const s = hazard.s
    const pose = trackAt(s)
    const side = Math.sign(hazard.lane || 1)
    if (hazard.type === 'flame' || hazard.type === 'laser') {
      const extent = hazard.type === 'flame' ? 4.6 : 1.6
      const lane = side*(half+.66)
      out.structure.push(form(s,pose,lane,-.24,0,2.6,.48,extent*2,STEEL))
      for (const z of [-extent+.45,extent-.45]) {
        bar(out.structure,s,pose,[side*(half-.58),-1.28,z],[side*(half+1.8),-.30,z],.23,STEEL)
      }
    }
    if (hazard.type === 'hammer') {
      out.props.hammer_gantry.push(form(s,pose,0,0,0,1,1,1,0xffffff))
      for (const lane of [-5.3,5.3]) {
        out.gateLamps.push({s, position:place(pose,lane,7.5,0,new Vector3()),color:new Color(AMBER),falloff:.075})
        out.beams.push(form(s,pose,lane,3.7,0,3.1,7.3,3.4,0xff9b45))
      }
      for (let ix = -6; ix <= 6; ix++) {
        if (ix % 2 === 0) out.lights.push(form(s, pose, ix, 0.03, -hazard.length, 0.65, 0.025, 0.35, AMBER))
      }
    }
    if (hazard.type === 'flame') {
      for (const z of [-3.3, 0, 3.3]) {
        out.props.flame_emitter.push(form(s, pose, side * fixtures.flame.base, 0, z,
          1, 1, 1, 0xffffff, curbYaw(side)))
      }
      if (side < 0 && s % 3 === 0) {
        out.signs.push({ s, pose, x: -half - 1.20, y: 2.8, z: -6.5, width: 3.7, height: 1.4, face: 11 })
      }
    }
    if (hazard.type === 'laser') {
      out.props.laser_turret.push(form(s, pose, side * fixtures.laser.base, 0, 0,
        1, 1, 1, 0xffffff, curbYaw(side)))
    }
  }
}

function startup(out: Artwork): void {
  portal(out, startGate, 8.92, 5.9, NAVY, SIGNAL, 0)
  portal(out, 794, 9.1, 6.55, NAVY, SIGNAL, 2)
  portal(out, 2481, 9.4, 6.65, NAVY, AMBER, 5)
  portal(out, 4026, 9.5, 6.35, STEEL, SIGNAL, 6)
  portal(out, 4908, 9.6, 7.15, STEEL, SIGNAL, 8)
  const first = trackAt(110)
  out.structure.push(form(110, first, 0, 4.80, 0, half * 2, 0.35, 0.56, NAVY))
  for (const lane of [-4.5, 0, 4.5]) {
    out.lights.push(form(110, first, lane, 4.55, 0, 2.40, 0.19, 0.64, AMBER))
  }
  for (const [i, ramp] of RAMPS.entries()) {
    if (ramp.type === 'marine') portal(out,ramp.takeoff-12.5,9,5.65,STEEL,AMBER,[3,4,6][i])
    const pose = trackAt(ramp.landing + 2.2)
    for (const side of [-1, 1]) {
      out.lights.push(form(ramp.landing, pose, side * 6.9, 1.78, 0, 0.24, 3.56, 0.37, SIGNAL))
      out.structure.push(form(ramp.landing, pose, side * 7.4, 1.54, 0, 0.72, 3.08, 0.81, STEEL))
    }
  }
  for (const pickup of PICKUPS) {
    const pose = trackAt(pickup.s)
    for (const lane of pickup.lanes) {
      out.props.pickup_arch.push(form(pickup.s,pose,lane,0,0,1,1,1,0xffffff))
      out.curtains.push(form(pickup.s,pose,lane,1.32,0,1.98,2.40,1,GADGET_HUES[pickup.gadget]))

    }
  }
}

function makeGarage(out: Artwork): void {
  const pose = stagePose('garage')
  const { s } = pose
  const accent = SIGNAL
  const width = 9.4
  out.structure.push(form(s, pose, 0, -0.79, 0, width * 2, 1.24, 19.0, 0x333c50))
  out.structure.push(form(s, pose, 0, -0.185, 0, width * 2 - 0.12, 0.23, 18.7, 0x56667f))
  for (const x of [-width, width]) {
    out.lights.push(form(s, pose, x - Math.sign(x) * 0.15, -0.02, 0, 0.14, 0.12, 18.9, accent))
    for (const z of [-7, 7]) {
      out.structure.push(form(s, pose, x * 0.72, -pose.y * 0.5, z, 1.45, pose.y, 1.58, CONCRETE))
    }
  }
  for (const z of [-9.15, 9.15]) out.lights.push(form(s, pose, 0, 0.012, z, width * 2 - 0.48, 0.10, 0.14, accent))
  for (let z = -6; z <= 6; z += 3) {
    out.structure.push(form(s, pose, 0, -0.063, z, width * 1.85, 0.022, 0.045, NAVY, 0, true))
  }

  const post = 3.8
  for (const lane of [-post, post]) {
    bar(out.structure,s,pose,[lane,0,-5.5],[lane,5.8,-5.5],.24,STEEL)
    bar(out.structure,s,pose,[lane,5.8,-5.5],[lane,5.8,1.2],.26,STEEL)
    out.lights.push(form(s,pose,lane,5.68,.9,1.42,.15,.56,0xffe1bb))
    out.beams.push(form(s,pose,lane,2.83,.9,2.85,5.65,2.85,0xffe1bb))
  }
  const radius = 4.95
  out.circular.push(form(s, pose, 0, -0.052, 0, radius * 2, 0.105, radius * 2, NAVY))
  out.circular.push(form(s, pose, 0, -0.092, 0, (radius + 0.52) * 2, 0.106, (radius + 0.52) * 2, 0x486180))
  out.rims.push(form(s, pose, 0, 0.019, 0, radius * 2 + 0.21, 1, radius * 2 + 0.21, accent))
  out.rims.push(form(s, pose, 0, 0.023, 0, radius * 2 + 0.79, 0.7, radius * 2 + 0.79, SIGNAL))
  for (let n = 0; n < 14; n++) {
    const angle = n / 14 * Math.PI * 2
    out.lights.push(form(s, pose, Math.cos(angle) * (radius + 0.49), 0.03,
      Math.sin(angle) * (radius + 0.49), 0.64, 0.07, 0.12, accent, -angle))
  }
  const depth = -7.85
  for (let i = 0; i < 12; i++) {
    const angle = i / 12 * Math.PI
    const next = (i + 1) / 12 * Math.PI
    const x0 = Math.cos(angle) * 7.4
    const x1 = Math.cos(next) * 7.4
    const y0 = Math.sin(angle) * 4.8
    const y1 = Math.sin(next) * 4.8
    bar(out.structure, s, pose, [x0, y0, depth], [x1, y1, depth], 0.57, STEEL)
    bar(out.lights, s, pose, [x0, y0, depth + 0.31], [x1, y1, depth + 0.31], 0.11, accent)
  }
  out.signs.push({ s, pose, x: 0, y: 4.05, z: depth + 0.39, width: 5.85, height: 1.55, face: 10, reverse: true })
  for (const x of [-7.1, 7.1]) {
    out.structure.push(form(s, pose, x, 1.31, depth - 0.15, 1.36, 2.62, 1.57, NAVY))
    out.lights.push(form(s, pose, x, 1.31, depth + 0.65, 0.23, 1.99, 0.11, SIGNAL))
  }
  out.structure.push(form(s, pose, 0, 0.41, 8.24, 16.2, 0.82, 0.44, NAVY))
  out.lights.push(form(s, pose, 0, 0.82, 7.99, 16.15, 0.10, 0.09, SIGNAL))
}

// Joined shoreline terraces give the inverted view a distant land horizon across the open bay.
function bayHeadlands(): Mesh {
  const geometry = new BufferGeometry()
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  const terraces = [[1.04,-.12],[.97,.018],[.91,.085],[.82,.17],[.78,.42],[.64,.56],[.55,.72],[.36,.77],[.19,.85],[.037,.88]]
  const sectors = 56
  for (const [a, f, width, depth, height, seed] of [
    [176,207,112,42,49,.8], [-55,192,104,39,34,2.6], [-370,-154,200,49,40,4.1], [-530,160,120,43,44,5.4],
    [91,-244,47,32,38,2.3], [-89,-226,49,32,45,4.7], [208,-58,61,34,51,3.2],
  ]) {
    const base = positions.length / 3
    for (const [row, [radius, elevation]] of terraces.entries()) {
      for (let col = 0; col < sectors; col++) {
        const angle = col * 2*Math.PI / sectors, wave = angle + seed
        const serration = 1 + .10*Math.sin(wave*3) + .06*Math.cos(angle*7+seed) + .035*Math.cos(angle*15+row*.55)
        // Rock strata follow the same ridgeline across each ring, including the summit.
        const x = radius*serration*Math.cos(angle), z = radius*serration*Math.sin(angle)
        const ridge = .76 + .18*Math.sin(7*x+4*z+seed) + .1*Math.cos(13*z-11*x+seed)
          + .057*Math.sin(27*x-14*z) + .035*Math.cos(44*z+21*x+seed)
        const p = coasterLandmark(a + width*(x+.15*elevation),
          SEA_LEVEL + height*elevation*ridge, f + depth*z)
        positions.push(p.x,p.y,p.z)
        const rock = new Color(row < 2 ? 0x353941 : row < 4 ? 0x95806a : row < 7 ? 0x746965 : 0x4d5647)
        rock.multiplyScalar(.83+.19*Math.sin(angle*7+row*.4+seed)+.11*Math.cos(angle*19+row))
        colors.push(rock.r,rock.g,rock.b)
        if (!row) continue
        const previous = base+(row-1)*sectors, current = previous+sectors, next = (col+1)%sectors
        indices.push(previous+col,previous+next,current+col, previous+next,current+next,current+col)
      }
    }
    const top = base+(terraces.length-1)*sectors
    for (let col=1; col<sectors-1; col++) indices.push(top,top+col,top+col+1)
  }
  geometry.setAttribute('position', new Float32BufferAttribute(positions,3))
  geometry.setAttribute('color', new Float32BufferAttribute(colors,3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const rock = new MeshStandardMaterial({vertexColors:true,roughness:.88})
  rock.onBeforeCompile = shader => {
    shader.fragmentShader = noise + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      if (uLookStep >= 3.0) {
        vec2 stone = vec2(dot(vLookWorld.xz,vec2(.73,.52)),vLookWorld.y);
        float fold=smNoise(vLookWorld.xz*.18+vLookWorld.y*.043);
        float fault=smNoise(stone*vec2(.61,.13)+fold*.84);
        float strata=smNoise(vec2(stone.x*.13,stone.y*.68+fold*1.8+fault));
        float scrub=smoothstep(.32,.71,fold*.6+fault*.4)*smoothstep(3.,10.,stone.y);
        diffuseColor.rgb *= mix(vec3(1.),vec3(.29,.62,.45),scrub);
        diffuseColor.rgb *= .32+.52*strata+.66*fault;
        diffuseColor.rgb += vec3(.32,.31,.26)*(1.-smoothstep(.1,.72,stone.y))*(.25+.75*fault);
      }`)
  }
  const mesh = new Mesh(geometry,stageMaterial(rock))
  mesh.name = '海蚀层崖'
  mesh.layers.set(0)
  return mesh
}

export class Scenery {
  private readonly headlands = bayHeadlands()
  private readonly forms = artwork()
  private readonly stages = artwork()
  private readonly approachPiers: Form[] = []
  private readonly signMaterial = makeSignMaterial()
  private readonly curtains: ShapeBatch
  private readonly cones: ShapeBatch
  private readonly lampVolume = makeVolumeMaterial()
  private readonly tubes: ShapeBatch
  private readonly boxes: ShapeBatch
  private readonly towers: ShapeBatch
  private readonly lights: ShapeBatch
  private readonly disks: ShapeBatch
  private readonly rims: ShapeBatch
  private readonly stageSteel: ShapeBatch
  private readonly stageLights: ShapeBatch
  private readonly gridSign: ReturnType<typeof buildSigns>
  private readonly finishSign: ReturnType<typeof buildSigns>
  private readonly propBatches = new Map<typeof props[number], ShapeBatch>()
  private lastBucket = Infinity
  private lastQuality: Quality | null = null
  private lastGarage = false
  private lastStep = 0

  constructor(parent: Group, loaded: ReadonlyMap<string, Object3D>, kitMaterial: MeshStandardMaterial, maps: SharedTextures) {
    const box = makeBox()
    const structure = makeStructureMaterial(maps)
    parent.add(this.headlands)
    const glow = new MeshStandardMaterial({ roughness:.5, metalness:.22 })
    glow.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
        'totalEmissiveRadiance += diffuseColor.rgb * 1.65;')
    }
    stageMaterial(glow)
    stageMaterial(this.signMaterial)
    sectorSupports(this.forms,this.approachPiers)
    for (let s = 35; s < COASTER.entry; s += 43) coastalCity(this.forms, s)
    for (let s = 2500; s < 3900; s += yardSpacing) industrialYard(this.forms, s)
    stuntArchitecture(this.forms)
    expressways(this.forms)
    marineForms(this.forms)
    bridgeForms(this.forms)
    hazardStationForms(this.forms)
    startup(this.forms)
    makeGarage(this.stages)
    for (const s of [2571, 2771, 2940, 3170, 3462, 3630, 3771]) {
      const pose = trackAt(s)
      const outside = -Math.sign(pose.curvature || 1) * (half + 1.7)
      this.forms.props.tyre_wall.push(form(s, pose, outside, .02, 0, 1.24, 1.15, 1, 0xffffff, -Math.sign(outside)*Math.PI/2))
    }
    for (const [i, s] of intervals.entries()) {
      if (i === 0 || i === 5) continue
      const pose = trackAt(s + 12)
      this.forms.signs.push({ s, pose, x: -half - 1.8, y: 2.25, z: 0,
        width: 3.6, height: 1.4, face: [1, 2, 3, 5, 6][i] })
    }
    this.tubes = new ShapeBatch(parent, new CylinderGeometry(.5,.5,1,12,1,false).rotateX(Math.PI*.5), structure, 320, 1)
    this.curtains = new ShapeBatch(parent,new PlaneGeometry(1,1),new ShaderMaterial({
      uniforms:lookdev, transparent:true,depthWrite:false,side:DoubleSide,forceSinglePass:true,
      vertexShader:`varying vec2 vUv; varying vec3 vTint;
        void main(){ vUv=uv; vTint=instanceColor; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.); }`,
      fragmentShader:`uniform float uLookTime; varying vec2 vUv; varying vec3 vTint;
        void main(){
          float bar=abs(fract(vUv.y*3.4+abs(vUv.x-.5)*1.6-uLookTime*.85)-.5);
          float ink=1.-smoothstep(.095,.14+fwidth(bar),bar);
          float edge=smoothstep(0.,.16,min(vUv.y,1.-vUv.y))*smoothstep(0.,.12,min(vUv.x,1.-vUv.x));
          gl_FragColor=vec4(vTint*1.26,edge*(.04+.38*ink));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),32,4)
    this.cones = new ShapeBatch(parent, makeVolumeCone(), this.lampVolume, 64, 5)
    this.cones.mesh.layers.enable(6)
    this.boxes = new ShapeBatch(parent, box, structure, 880, 1)
    this.towers = new ShapeBatch(parent, box, makeFacadeMaterial(), 420, 1)
    this.lights = new ShapeBatch(parent, box, glow, 520, 2)
    const stageFloor = stageMaterial(new MeshStandardMaterial({roughness:.23,metalness:.58}))
    this.disks = new ShapeBatch(parent, new CylinderGeometry(0.5, 0.5, 1, 42), makeTurntableMaterial(), 12, 6)
    this.disks.mesh.receiveShadow = true
    const torus = new TorusGeometry(0.5, 0.0075, 4, 48).rotateX(Math.PI * 0.5)
    this.rims = new ShapeBatch(parent, torus, glow, 12, 6)
    this.stageSteel = new ShapeBatch(parent, box, stageFloor, 126, 6)
    this.stageSteel.mesh.receiveShadow = true
    this.stageLights = new ShapeBatch(parent, box, glow, 96, 6)
    this.gridSign = buildSigns(this.forms.signs.filter((sign) => sign.s === startGate), this.signMaterial, 2)
    this.finishSign = buildSigns(this.forms.signs.filter((sign) => sign.s === finishGate), this.signMaterial, 2)
    parent.add(this.gridSign, this.finishSign,
      buildSigns(this.forms.signs.filter((sign) => sign.s !== startGate && sign.s !== finishGate), this.signMaterial, 2),
      buildSigns(this.stages.signs, this.signMaterial, 6))
    for (const prop of props) {
      const root = loaded.get(prop)
      if (!root) throw new Error('缺少场景套件 · ' + prop)
      const batch = new ShapeBatch(parent, mergeKitPbr(root,prop), kitMaterial, 128, 1)
      batch.mesh.receiveShadow = true
      this.propBatches.set(prop, batch)
    }
  }

  update(focusS: number, quality: Quality, garage = false): void {
    const bucket = Math.floor(focusS / 12) * 12
    const step = lookdev.uLookStep.value
    if (bucket === this.lastBucket && quality === this.lastQuality && step === this.lastStep && garage===this.lastGarage) return
    this.lastGarage=garage
    this.lastStep = step
    this.lastBucket = bucket
    this.lastQuality = quality
    const high = quality === 'high'
    const coasterView = bucket >= COASTER.entry-135 && bucket < COASTER.end+40
    this.headlands.visible = bucket >= COASTER.entry-145 && bucket < 2480+130
    this.gridSign.visible = nearby(startGate, bucket, 120, 326) && bucket < 5000
    this.finishSign.visible = bucket >= 5000
    const lamps = this.forms.gateLamps.filter(lamp => Math.abs(lamp.s-bucket) <= 82)
      .sort((a,b) => Math.abs(a.s-bucket) - Math.abs(b.s-bucket))
    lookdev.uGateCount.value = Math.min(4,lamps.length)
    for (let i=0; i<lookdev.uGateCount.value; i++) {
      const lamp = lamps[i]
      lookdev.uGates.value[i].set(lamp.position.x,lamp.position.y,lamp.position.z,lamp.falloff)
      lookdev.uGateColors.value[i].copy(lamp.color)
    }
    this.stream(this.tubes, this.forms.pipes, bucket, high, 45, high ? 345 : 245, coasterView ? this.forms.towerBraces : undefined)
    this.stream(this.curtains,this.forms.curtains,bucket,high,25,high ? 180 : 116)
    this.curtains.mesh.visible &&= step>=5
    this.cones.begin()
    this.lampVolume.uniforms.uShaftDissolve.value = Math.max(0,Math.min(1,(bucket-2350)/130))
    if (step >= 6) {
      for (const beam of this.forms.beams) {
        if (beam.s===finishGate && bucket<5000 || beam.s===startGate && bucket>=5000 || garage && beam.s<800) continue
        if (nearby(beam.s,bucket,high ? 34 : 22,high ? 216 : 124)) this.cones.add(beam.matrix,beam.color)
      }
    }
    this.cones.end()
    const launchView=bucket>=Math.floor(COASTER.takeoff/12)*12 && bucket<COASTER.landing
    this.stream(this.boxes, this.forms.structure, bucket, high, 126, high ? 358 : 255,
      launchView ? this.approachPiers : undefined)
    this.stream(this.towers, this.forms.towers, bucket, high, 190, high ? 465 : 325)
    this.stream(this.lights, this.forms.lights, bucket, high)
    this.stream(this.disks, this.stages.circular, bucket, true, 95, 215)
    this.stream(this.rims, this.stages.rims, bucket, true, 95, 215)
    this.stream(this.stageSteel, this.stages.structure, bucket, true, 95, 215)
    this.stream(this.stageLights, this.stages.lights, bucket, true, 95, 215)
    for (const [prop, batch] of this.propBatches) {
      batch.mesh.castShadow = prop === 'street_lamp' && high && step >= 5
      const mechanism = prop === 'flame_emitter' || prop === 'laser_turret'
      if (prop === 'coaster_tower') {
        batch.begin()
        if (coasterView) for (const item of this.forms.props.coaster_tower) batch.add(item.matrix,item.color)
        batch.end()
        continue
      }
      if (prop==='lantern_mast' && coasterView) {
        batch.begin()
        for (const item of this.forms.props.lantern_mast) {
          if (item.s<COASTER.end+30 || nearby(item.s,bucket,55,high ? 265 : 189)) batch.add(item.matrix,item.color)
        }
        batch.end()
        continue
      }
      const range = prop === 'guardrail_module' ? (high ? 222 : 106) :
        prop === 'lantern_mast' || prop === 'monolith_beacon' ? (high ? 290 : 238) :
        prop === 'hammer_gantry' ? (high ? 176 : 108) :
        prop === 'building_module' ? (high ? 169 : 91) :
        prop === 'tyre_wall' ? (high ? 134 : 76) :
        prop === 'bridge_pylon' ? (high ? 395 : 284) : (high ? 180 : mechanism ? 106 : 102)
      this.stream(batch, this.forms.props[prop], bucket, high, mechanism ? 48 : high ? 34 : 22, range)
    }
  }

  captureSubjects(camera: PerspectiveCamera) {
    const local = new Vector3()
    const landmarks = [
      ['street_lamp',fixtures.lamp.inset,fixtures.lamp.height],['guardrail_module',0,.9],
      ['building_module',0,17],['flame_emitter',-fixtures.flame.inset,fixtures.flame.height],
      ['laser_turret',-fixtures.laser.inset,fixtures.laser.height],['tyre_wall',0,.40],
      ['hammer_gantry',0,7.5],['coaster_tower',0,28],['pickup_arch',0,1.7],['monolith_beacon',0,28],['lantern_mast',2.12,5.18],
    ] as const
    return Object.fromEntries(landmarks.map(([name,x,y])=>{
      const points = projectedInstances(this.propBatches.get(name)!.mesh,camera,local.set(x,y,0))
      return [name,points.slice(0,4)]
    }))
  }

  private stream(batch: ShapeBatch, forms: readonly Form[], bucket: number, detail: boolean,
    back = 120, forward = 326, alwaysVisible: readonly Form[] = []): void {
    batch.begin()
    for (const item of alwaysVisible) batch.add(item.matrix,item.color)
    for (const item of forms) {
      if (item.s === finishGate && bucket < 5000 || item.s === startGate && bucket >= 5000) continue
      if ((!item.detail || detail) && nearby(item.s, bucket, back, forward)) batch.add(item.matrix, item.color)
    }
    batch.end()
  }

  dispose(): void {
    this.signMaterial.map?.dispose()
  }
}
