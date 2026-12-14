import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DynamicDrawUsage,
  Group, IcosahedronGeometry, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  Object3D, PerspectiveCamera, PlaneGeometry, RingGeometry, Texture, TorusGeometry, Vector3,
} from 'three'
import type { SharedTextures } from '../AssetManager'
import { atlasParticle, coronaMaterial, launchTrailMaterial, plumeGeometry, plumeMaterial, sparkMaterial } from './effectsMaterials'
import type { RaceSim } from '../../sim/raceSim'
import { PODIUM } from '../../sim/podium'
import { COASTER, FIRE_RAMP, RING_STATIONS, HAZARDS, TRACK_HALF_WIDTH, lightningAt, sampleHazard, sampleTrack, trackAt } from '../../sim/track'
import type { HazardDef, HazardSample, TrackSample } from '../../sim/track'
import type { Quality } from '../../sim/types'
import { nearby } from './Deck'
import { fixtures, fixtureMouth, projectedInstances, mergeKitPbr, ShapeBatch, makeBox, place } from './geometry'
import { lookdev, stageMaterial } from './lookdev'
import { AMBER, RED, SIGNAL, stagePose } from './Scenery'

export type WorldView = 'garage' | 'race' | 'victory' | 'results'

const STEEL = 0x435060
const HOT = 0xff6a28
const WHITE_HOT = 0xfff0bd
const GREEN = 0x45ffae
const half = TRACK_HALF_WIDTH
const halfSecond = 0.50
const nozzles = [-3.3, 0, 3.3]
const garage = stagePose('garage')
const maxStreaks = 64

// Shared cross-sections give each car two uninterrupted surfaces, smoke outside the fire.
const trailSteps=18, trailSides=12, ringStride=trailSides+1
const shellVertices=(trailSteps+1)*ringStride
const trailCircle=Array.from({length:ringStride},(_,i)=>[Math.cos(i*2*Math.PI/trailSides),Math.sin(i*2*Math.PI/trailSides)])

class CoasterTrail {
  private readonly positions = new BufferAttribute(new Float32Array(4*2*shellVertices*3),3).setUsage(DynamicDrawUsage)
  private readonly normals = new BufferAttribute(new Float32Array(this.positions.array.length),3).setUsage(DynamicDrawUsage)
  private readonly pose = trackAt(0)
  private readonly centre = new Vector3()
  private count=0
  readonly mesh: Mesh

  constructor(parent: Group, turbulence: Texture) {
    const geometry=new BufferGeometry(), indices:number[]=[], uvs:number[]=[]
    for (let car=0;car<4;car++) for (let shell=0;shell<2;shell++) {
      const first=(car*2+shell)*shellVertices
      for (let row=0;row<=trailSteps;row++) for (let i=0;i<=trailSides;i++) {
        uvs.push((shell===0 ? 2 : 0)+i/trailSides,row/trailSteps)
        if (row===trailSteps || i===trailSides) continue
        const a=first+row*ringStride+i, b=a+ringStride
        indices.push(a,b,a+1,a+1,b,b+1)
      }
    }
    geometry.setIndex(indices)
    geometry.setAttribute('position',this.positions)
    geometry.setAttribute('normal',this.normals)
    geometry.setAttribute('uv',new BufferAttribute(new Float32Array(uvs),2))
    this.mesh=new Mesh(geometry,launchTrailMaterial(turbulence))
    this.mesh.frustumCulled=false
    this.mesh.visible=false
    this.mesh.layers.set(4)
    parent.add(this.mesh)
  }

  begin() { this.count=0 }

  add(station:number,lane:number,time:number) {
    const length=Math.min(42,station-2.1-COASTER.flare)
    if (length<=0 || this.count>=4) return
    for (let row=0;row<=trailSteps;row++) {
      const age=row/trailSteps
      const pose=sampleTrack(station-2.1-age*length,this.pose)
      for (let shell=0;shell<2;shell++) {
        const smoke=shell===0
        const curl=Math.sin(16*age-time*3)
        const lift=.57+age*age*(smoke ? 3.7 : 1.1)+age*curl*(smoke ? .78 : .37)
        const radius=smoke ? .31+(1.87+.37*curl)*Math.sqrt(age) : .23+.86*Math.sin(age*Math.PI*.84)
        place(pose,lane+.22*age*Math.sin(7*age-time*2),lift,0,this.centre)
        const first=(this.count*2+shell)*shellVertices+row*ringStride
        for (let i=0;i<=trailSides;i++) {
          const [x,y]=trailCircle[i]
          const nx=pose.bx*x+pose.nx*y, ny=pose.by*x+pose.ny*y, nz=pose.bz*x+pose.nz*y
          const r=radius*(1+(.08+.23*age)*Math.sin(age*19+x*3+y*2-time*5)+
            .15*Math.sqrt(age)*Math.cos(age*32-x*2+y*4+time*3))
          this.positions.setXYZ(first+i,this.centre.x+nx*r,this.centre.y+ny*r,this.centre.z+nz*r)
          this.normals.setXYZ(first+i,nx,ny,nz)
        }
      }
    }
    this.count++
  }

  end() {
    this.mesh.visible=this.count>0
    if (!this.mesh.visible) return
    this.mesh.geometry.setDrawRange(0,this.count*2*trailSteps*trailSides*6)
    this.positions.needsUpdate=this.normals.needsUpdate=true
  }
}

function makeFireballShell(clock: { value: number }, turbulence: Texture): MeshBasicMaterial {
  const material = new MeshBasicMaterial({
    transparent: true, opacity: 0.57, depthWrite: false, blending: AdditiveBlending,
  })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uEmberTime = clock
    shader.uniforms.uFlow = {value:turbulence}
    shader.vertexShader = `varying vec3 vEmber; uniform float uEmberTime;\n${shader.vertexShader}`
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vEmber = position * 2.0;
        transformed *= 1.0 + 0.09 * sin(dot(vEmber, vec3(7.0, 12.0, -4.4)) - uEmberTime * 21.0);
      `)
    shader.fragmentShader = `varying vec3 vEmber; uniform sampler2D uFlow; uniform float uEmberTime;\n${shader.fragmentShader}`
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        float flow = sin(dot(vEmber, vec3(9.0, 17.0, -11.0)) - uEmberTime * 16.0);
        float cells = sin(dot(vEmber, vec3(-14.0, 5.0, 9.0)) + uEmberTime * 11.0);
        vec3 n=texture2D(uFlow,vEmber.xy*.7+vec2(vEmber.z*.3,-uEmberTime*.73)).rgb;
        float flame=smoothstep(.18,.75,n.r+.52*n.b+.12*flow*cells);
        diffuseColor.a *= 0.32 + 0.68 * flame;
        diffuseColor.rgb *= vec3(1.0, 0.76 + 1.30 * flame, 0.62 + 0.68 * flame);
      `)
  }
  material.customProgramCacheKey = () => 'incandescent-fireball-shell'
  return material
}

export class Mechanisms {
  readonly key = new Vector3()
  keyColor = SIGNAL
  intensity = 0
  flash = 0
  private readonly time = { value: 0 }
  private readonly steel: ShapeBatch
  private readonly hammerHeads: ShapeBatch
  private readonly energy: ShapeBatch
  private readonly rings: ShapeBatch
  private readonly embers: ShapeBatch
  private readonly fireCores: ShapeBatch
  private readonly fireShells: ShapeBatch
  private readonly flames: ShapeBatch
  private readonly launchTrail: CoasterTrail
  private readonly ringFrames: ShapeBatch
  private readonly coronas: ShapeBatch
  private readonly smoke: ShapeBatch
  private readonly sparks: ShapeBatch
  private readonly lensHalos: ShapeBatch
  private readonly ringCentres = RING_STATIONS.map(s => {
    const p=trackAt(s)
    return new Vector3(p.x,p.y+1.05,p.z)
  })
  private readonly batches: readonly ShapeBatch[]
  private readonly streakPositions = new BufferAttribute(new Float32Array(maxStreaks * 2 * 3), 3).setUsage(DynamicDrawUsage)
  private readonly streakColors = new BufferAttribute(new Float32Array(maxStreaks * 2 * 4), 4).setUsage(DynamicDrawUsage)
  private readonly streaks: LineSegments
  private readonly streakTail = new Color(0xff6b25).multiplyScalar(1.5)
  private readonly streakTip = new Color(WHITE_HOT).multiplyScalar(2.3)
  private streakVertices = 0
  private readonly hazardPose = HAZARDS.map((hazard) => trackAt(hazard.s))
  private readonly state: HazardSample = { phase: 'idle', progress: 0, lane: 0 }
  private readonly pose = trackAt(0)
  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private readonly c = new Vector3()
  private readonly laserOrigin = new Vector3()
  private laserAim = false
  private laserWasOn = false
  private parryAt = -Infinity
  private impactAt = -Infinity
  private previousSim: RaceSim | null = null
  private lastTick = -1
  private lastParryNotice = -1
  private nearEffect = Infinity
  private readonly fireDistances = new Float32Array(4)

  constructor(parent: Group, assets: ReadonlyMap<string, Object3D>, kitMaterial: MeshStandardMaterial, maps: SharedTextures) {
    const box = makeBox()
    const power = new MeshStandardMaterial({roughness:.78,metalness:.06})
    power.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
        totalEmissiveRadiance = diffuseColor.rgb*.74;
        diffuseColor.rgb = min(diffuseColor.rgb,vec3(.82));
      `)
    }
    stageMaterial(power)
    const orb = new IcosahedronGeometry(0.50, 1)
    const steel = new MeshStandardMaterial({
      color: 0xffffff, metalness: .78, roughness: .34,
    })
    this.steel = new ShapeBatch(parent, new CylinderGeometry(.5,.5,1,10,1).rotateX(Math.PI*.5), stageMaterial(steel), 96, 4)
    this.hammerHeads = new ShapeBatch(parent, mergeKitPbr(assets.get('hammer_head')!), kitMaterial, 12, 4)
    this.hammerHeads.mesh.receiveShadow = true
    this.fireCores = new ShapeBatch(parent, mergeKitPbr(assets.get('fireball_core')!), kitMaterial, 10, 4)
    this.energy = new ShapeBatch(parent, box, power, 154, 4)
    this.rings = new ShapeBatch(parent, new RingGeometry(0.83, 1, 40).rotateX(-Math.PI * 0.5),
      power, 64, 4)
    this.embers = new ShapeBatch(parent, orb, power, 60, 4)
    this.fireShells = new ShapeBatch(parent, orb, makeFireballShell(this.time,maps.turbulence), 12, 4)
    this.flames = new ShapeBatch(parent,plumeGeometry(),plumeMaterial(maps.turbulence),64,4)
    this.launchTrail = new CoasterTrail(parent,maps.turbulence)
    this.ringFrames = new ShapeBatch(parent,mergeKitPbr(assets.get('fire_ring')!),kitMaterial,5,4)
    this.coronas = new ShapeBatch(parent,new TorusGeometry(7.6,.8,8,64),coronaMaterial(maps.turbulence),10,4)
    const quad = new PlaneGeometry(1,1)
    this.smoke = new ShapeBatch(parent,quad,atlasParticle(maps.spray,1,0,.66,false,maps.turbulence),104,5)
    this.sparks = new ShapeBatch(parent,quad,sparkMaterial(),260,5)
    this.lensHalos = new ShapeBatch(parent,quad,atlasParticle(maps.spray,1,1,.91,true),16,4)
    this.batches = [this.steel, this.hammerHeads, this.fireCores, this.energy, this.rings, this.embers, this.fireShells,
      this.flames, this.ringFrames, this.coronas, this.smoke, this.sparks, this.lensHalos]
    const trails = new BufferGeometry()
    trails.setAttribute('position', this.streakPositions)
    trails.setAttribute('color', this.streakColors)
    this.streaks = new LineSegments(trails, new LineBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending,
    }))
    this.streaks.layers.set(5)
    this.streaks.frustumCulled = false
    this.streaks.visible = false
    parent.add(this.streaks)
  }

  update(sim: RaceSim | null, focusS: number, time: number, quality: Quality, view: WorldView, hazardElapsed: number): void {
    this.time.value = time
    this.keyColor = SIGNAL
    this.intensity = 0
    this.nearEffect = Infinity
    this.flash = 0
    this.streakVertices = 0
    this.launchTrail.begin()
    this.fireDistances.fill(Infinity)
    lookdev.uFireCount.value = 0
    this.hammerHeads.mesh.castShadow = quality === 'high' && lookdev.uLookStep.value >= 5
    for (const batch of this.batches) batch.begin()
    if (sim && (view === 'race' || view === 'victory' && sim.phaseTime < PODIUM.rank3At)) {
      this.updateHazards(sim, focusS, time, quality, hazardElapsed)
      this.stuntEffects(sim, focusS, time, quality)
      this.updateGrid(sim)
    }
    if (view === 'garage') {
      place(garage, -2.9, 3.2, 1.2, this.key)
      this.intensity = 31
    }
    for (const batch of this.batches) batch.end()
    this.launchTrail.end()
    if (lookdev.uLookStep.value < 5) {
      for (const batch of [this.fireShells, this.flames, this.coronas, this.smoke, this.sparks, this.lensHalos]) {
        batch.mesh.visible = false
      }
    }
    this.streaks.visible = lookdev.uLookStep.value >= 5 && this.streakVertices > 0
    if (this.streaks.visible) {
      this.streaks.geometry.setDrawRange(0, this.streakVertices)
      this.streakPositions.needsUpdate = true
      this.streakColors.needsUpdate = true
    }
  }

  captureSubjects(camera: PerspectiveCamera) {
    const origin = new Vector3()
    return {
      fire_ring: projectedInstances(this.ringFrames.mesh,camera,origin),
      hammer_head: projectedInstances(this.hammerHeads.mesh,camera,origin),
      fireball_core: projectedInstances(this.fireCores.mesh,camera,origin),
    }
  }

  capturePose() {
    return [this.hammerHeads,this.fireCores,this.steel,this.energy,this.rings].map(({mesh})=>{
      const words = new Uint32Array(mesh.instanceMatrix.array.buffer,
        mesh.instanceMatrix.array.byteOffset,mesh.count*16)
      let signature = 2166136261
      for (const word of words) signature = Math.imul(signature^word,16777619)
      return [mesh.visible,mesh.count,signature>>>0]
    })
  }

  private stuntEffects(sim: RaceSim, focusS: number, time: number, quality: Quality): void {
    const lit = lookdev.uLookStep.value>=5, high=quality==='high'
    if (focusS>COASTER.takeoff-140 && focusS<COASTER.landing+120 && lit) {
      for (const car of sim.racers) {
        if (car.jumpType!=='coaster') continue
        this.launchTrail.add(car.s,car.lane,time)
        const count=high ? 12 : 6
        for (let j=0;j<count;j++) {
          const age=(j/count+time*.72)%1
          const lag=3.3+age*(high ? 40 : 34)
          if (car.s-lag<COASTER.flare) continue
          const trail=sampleTrack(car.s-lag,this.pose)
          const side=Math.sin(j*5.7+time*2.1)*age*1.5
          place(trail,car.lane+side,.74+age*(1.1+age*1.5),0,this.c)
          this.sparks.pose(this.c.x+side,this.c.y+.27,this.c.z,.33+age,.34,1,0,HOT,2.4-age)
        }
      }
    }
    if (focusS<FIRE_RAMP.start-170 || focusS>FIRE_RAMP.landing+60) return
    const yaw=trackAt(FIRE_RAMP.takeoff).yaw, cos=Math.cos(yaw), sin=Math.sin(yaw)
    for (let i=0; i<this.ringCentres.length; i++) {
      const c=this.ringCentres[i]
      this.ringFrames.pose(c.x,c.y,c.z,1,1,1,yaw,0xffffff)
      if (!lit) continue
      this.coronas.pose(c.x,c.y,c.z,1,1,1,yaw,0x000000)
      this.coronas.pose(c.x,c.y,c.z,1,1,1,yaw,0xff0000)
      const count=high ? 13 : 6
      for (let j=0; j<count; j++) {
        const age=(j*.619+time*.53+i*.23)%1, angle=j*2.39996+i*1.7+time*.09
        const lateral=(7.9+age*1.25)*Math.cos(angle)
        const y=c.y+7.9*Math.sin(angle)+age*(2.2+2*age)
        this.sparks.pose(c.x+cos*lateral,y,c.z-sin*lateral,.42*(1-age)+.12,.70*(1-age)+.12,1,0,AMBER,2.2-age)
      }
      for (const car of sim.racers) {
        if (car.ringIndex!==i+1 || car.ringBurstTime<=0) continue
        const age=1-car.ringBurstTime/.40
        for (let j=0;j<(high ? 19 : 10);j++) {
          const angle=j*2.39996+i
          const r=6.7+age*(2.8+(j%3)), lateral=r*Math.cos(angle), forward=age*4
          this.sparks.pose(c.x+cos*lateral+sin*forward,c.y+r*Math.sin(angle)+age*1.8-age*age*.8,
            c.z-sin*lateral+cos*forward,.9*(1-age)+.12,.67*(1-age)+.12,1,0,WHITE_HOT,2.7-age*1.8)
        }
      }
    }
  }

  private streak(from: Vector3, to: Vector3, intensity: number): void {
    if (this.streakVertices >= this.streakPositions.count) return
    const i = this.streakVertices
    const tail = this.streakTail
    const tip = this.streakTip
    this.streakPositions.setXYZ(i, from.x, from.y, from.z)
    this.streakPositions.setXYZ(i + 1, to.x, to.y, to.z)
    this.streakColors.setXYZW(i, tail.r, tail.g, tail.b, 0)
    this.streakColors.setXYZW(i + 1, tip.r, tip.g, tip.b, intensity)
    this.streakVertices += 2
  }

  private updateHazards(sim: RaceSim, focusS: number, time: number, quality: Quality, hazardElapsed: number): void {
    const sample = this.state
    if (sim !== this.previousSim || sim.tick < this.lastTick) {
      this.previousSim = sim
      this.lastTick = -1
      this.parryAt = -Infinity
      this.impactAt = -Infinity
      this.laserWasOn = false
      this.lastParryNotice = -1
    }
    if (sim.tick !== this.lastTick) {
      for (const event of sim.events) {
        if (event.racer === sim.player.id && event.kind === 'parry') this.parryAt = time
        if (event.racer === sim.player.id && event.kind === 'hit' && event.hazard === 'laser') this.impactAt = time
      }
      if (sim.notice.text.startsWith('偏转格挡') && sim.notice.until !== this.lastParryNotice) {
        this.parryAt = time
        this.lastParryNotice = sim.notice.until
      }
      this.lastTick = sim.tick
    }
    for (const hazard of HAZARDS) {
      if (!nearby(hazard.s, focusS, quality === 'high' ? 35 : 18, quality === 'high' ? 152 : 99)) continue
      const pose = this.hazardPose[hazard.id]
      sampleHazard(hazard, hazardElapsed, sample)
      const distance = Math.abs(focusS - hazard.s)
      if (hazard.type === 'fireball' && sample.phase !== 'idle') {
        this.fireball(hazard, pose, sample, time, distance, quality)
      } else if (hazard.type === 'hammer') {
        this.hammer(hazard, pose, sample, time)
      } else if (hazard.type === 'flame') {
        this.flame(hazard, pose, sample, time, distance)
      } else if (hazard.type === 'laser' && sample.phase !== 'idle') {
        const charge=sample.phase==='warn' ? .45+sample.progress*.8 : 1.16
        for (const barrel of [-.34,.34]) {
          fixtureMouth(pose,Math.sign(hazard.lane),fixtures.laser,0,barrel,this.a)
          this.lensHalos.pose(this.a.x,this.a.y,this.a.z,1.9*charge,1.9*charge,1,0,0xff214e,1.68+.32*Math.sin(time*17))
        }
        fixtureMouth(pose,Math.sign(hazard.lane),fixtures.laser,0,0,this.a)
        this.embers.pose(this.a.x, this.a.y, this.a.z, .41, .34, .41, pose.yaw, RED,
          sample.phase === 'warn' ? 1.3 + Math.sin(time * 18) * 0.55 : 1.8)
      }
    }
    this.lockBeam(sim, time)
    if (time - this.impactAt < .25) {
      const target = sampleTrack(sim.player.s,this.pose)
      place(target,sim.player.lane,0,0,this.c)
      this.c.y = sim.player.y+.88
      this.impactSparks(this.c,time,1-(time-this.impactAt)/.25)
    }
    this.flash = lookdev.uLookStep.value >= 7 ? lightningAt(focusS, sim.elapsed) : 0
  }

  private ignite(at: Vector3, color: number, intensity: number, distance: number): void {
    const pools = lookdev.uFirePools.value
    let slot = pools.length - 1
    if (distance < this.fireDistances[slot]) {
      while (slot > 0 && distance < this.fireDistances[slot - 1]) {
        pools[slot].copy(pools[slot - 1])
        this.fireDistances[slot] = this.fireDistances[slot - 1]
        slot--
      }
      this.fireDistances[slot] = distance
      pools[slot].set(at.x, at.y, at.z, intensity * .34)
      lookdev.uFireCount.value = Math.min(pools.length, lookdev.uFireCount.value + 1)
    }
    if (distance >= this.nearEffect || distance > 48) return
    this.nearEffect = distance
    this.key.copy(at)
    this.keyColor = color
    this.intensity = intensity
  }

  private groundRing(pose: TrackSample, lane: number, width: number, depth: number,
    radius: number, color: number, strength: number, offset = 0): void {
    place(pose, lane, 0.066, offset, this.a)
    this.rings.pose(this.a.x, this.a.y, this.a.z, width * radius, 1, depth * radius,
      pose.yaw, color, strength, -Math.atan(pose.grade))
  }

  private fireball(hazard: HazardDef, pose: TrackSample, sample: HazardSample, time: number,
    distance: number, quality: Quality): void {
    const p = sample.progress
    const warning = sample.phase === 'warn'
    const pulse = 0.91 + 0.30 * Math.sin(time * 14 + hazard.id)
    this.groundRing(pose, sample.lane, hazard.width, hazard.length, 1.03, RED, 1.6 * pulse)
    this.groundRing(pose, sample.lane, hazard.width, hazard.length, warning ? .69 + .21 * p : .46 + .86 * p,
      warning ? RED : HOT, warning ? 1.9 * pulse : 2.2 - p)
    if (warning) {
      const y = 23.5 - 21.9 * p * p
      place(pose, sample.lane, y, -0.14, this.a)
      this.fireCores.pose(this.a.x, this.a.y, this.a.z, 1, 1, 1, time*8.4, 0xffffff, 1, time*4.8)
      for (let i = 0; i < (quality === 'high' ? 7 : 3); i++) {
        const age = (time * 2.8 + i * .173) % 1
        place(pose, sample.lane + Math.sin(i*9.4 + time)*.43*age, y + .5 + age*3.2, age*.8, this.c)
        this.b.copy(this.c)
        this.b.y += .18 + age*.46
        this.streak(this.c,this.b,1-age*.8)
      }
      for (let j=0;j<(quality==='high' ? 9 : 5);j++) {
        const age=(time*.88+j*.233)%1, swell=1.1+2.9*age
        place(pose,sample.lane-.34*age+Math.sin(j+time)*age*.57,y+1.3+age*6.1,age*(1.6+age),this.c)
        this.smoke.pose(this.c.x,this.c.y,this.c.z,swell,swell*.87,1,0,age<.3 ? 0xc36337 : 0x634549)
        this.sparks.pose(this.c.x,this.c.y-.2,this.c.z,.39,.68,1,0,HOT,2.1-age)
      }
      place(pose, sample.lane - .36, y + 5.8, 1.65, this.b)
      this.fireShells.pose(this.a.x, this.a.y + .1, this.a.z, 1.58, 2.17, 1.63, time * 2.5, HOT, 2.6)
      this.flames.beam(this.a, this.b, 1.93, HOT, 2.4)
      this.flames.beam(this.a, this.b, .94, 0xffbb57, 2.6)
      this.ignite(this.a, HOT, 46, distance)
      return
    }
    place(pose, sample.lane, .74 + .92 * p, 0, this.a)
    this.fireCores.pose(this.a.x,this.a.y-.13,this.a.z,1.05,.96-p*.44,1.05,time*8.4,0xffffff,1,time*4.8)
    this.fireShells.pose(this.a.x, this.a.y, this.a.z, 2.60 + p, 2.36 - 0.51 * p, 2.92 + 1.27 * p,
      time * 3, HOT, 3.4 * (1 - p))
    this.ignite(this.a, HOT, 170 * (1 - p), distance)
    for (let i = 0; i < (quality === 'high' ? 10 : 3); i++) {
      const angle = i * 2.39996 + hazard.id
      const radius = 1.10 + p * (2.6 + i * 0.3)
      place(pose, sample.lane + Math.cos(angle) * radius, 0.4 + 1.7 * Math.sin(p * Math.PI), Math.sin(angle) * radius, this.a)
      this.b.copy(this.a)
      this.b.x += Math.cos(angle) * (.37 + p * .42)
      this.b.z += Math.sin(angle) * (.37 + p * .42)
      this.b.y += .29 + p * .31
      this.streak(this.a, this.b, 1 - p * .88)
      this.sparks.pose(this.a.x,this.a.y,this.a.z,.58+.46*(1-p),.44,1,0,HOT,2.5*(1-p))
    }
  }

  private hammer(hazard: HazardDef, pose: TrackSample, sample: HazardSample, time: number): void {
    const warning = sample.phase === 'warn'
    const active = sample.phase === 'active'
    const p = sample.progress
    const lane = sample.lane
    const height = active ? 1.34 + Math.max(0, p - 0.56) * 11.6 : warning ? 6.7 - p * p * 3.9 : 6.36 + p * .42
    const shift = active ? (p - .5) * -.9 : .45
    place(pose, hazard.lane * .27, 8.39, 0, this.a)
    place(pose, lane, height, shift, this.b)
    this.hammerHeads.pose(this.b.x, this.b.y-.33, this.b.z, 1,1,1,pose.yaw,0xffffff)
    for (const longitudinal of [-.48,.48]) {
      place(pose, hazard.lane*.27,8.39,longitudinal,this.a)
      place(pose, lane,height+.11,shift+longitudinal,this.b)
      this.steel.beam(this.a,this.b,.26,STEEL)
      this.c.copy(this.a).lerp(this.b,.57)
      this.steel.beam(this.a,this.c,.43,0x344355)
      this.steel.beam(this.c,this.b,.20,0xafbac4)
      place(pose,lane,height+.11,shift-longitudinal,this.a)
      this.steel.beam(this.c,this.a,.13,STEEL)
    }
    if (active && p>.18 && p<.66) {
      place(pose,lane,.09,shift,this.c)
      this.impactSparks(this.c,time,Math.sin((p-.18)/.48*Math.PI))
    }
    const pulse = active ? 2.35 : warning ? 1.65 + Math.sin(time * 12) * .53 : 1.08
    if (!warning && !active) return
    this.groundRing(pose, lane, hazard.width, hazard.length, .86, AMBER, pulse * 1.30)
    const sweep = -hazard.length + .8 + p * hazard.length * (active ? 1.56 : .76)
    place(pose, lane, .077, sweep, this.a)
    this.energy.pose(this.a.x, this.a.y, this.a.z, hazard.width * 1.9, .028, .16,
      pose.yaw, active ? HOT : AMBER, pulse * 1.4, -Math.atan(pose.grade))
    for (let i = -3; i <= 3; i++) {
      const z = -hazard.length + .9 - Math.abs(i) * .16
      place(pose, lane + i * .62, .069, z, this.a)
      this.energy.pose(this.a.x, this.a.y, this.a.z, .31, .026, .96,
        pose.yaw + Math.sign(i) * .48, AMBER, pulse)
    }
  }

  private flame(hazard: HazardDef, pose: TrackSample, sample: HazardSample, time: number, distance: number): void {
    const side = Math.sign(hazard.lane)
    const warning = sample.phase === 'warn'
    const active = sample.phase === 'active'
    if (!warning && !active) return
    const pulse = warning ? 1.70 + Math.sin(13 * time) * .58 : 2.05
    for (const z of nozzles) {
      const mouth = side * (fixtures.flame.base - fixtures.flame.inset)
      fixtureMouth(pose,side,fixtures.flame,z,0,this.a)
      this.embers.pose(this.a.x, this.a.y, this.a.z, .61, .73, .91, pose.yaw, RED, pulse)
      const end = sample.lane - side * (active ? hazard.width * 0.94 : hazard.width * 0.33)
      place(pose, end, .40, z, this.b)
      this.flames.beam(this.a, this.b, active ? 1.56 : .54, HOT, active ? 3.0 : .79)
      if (active) {
        this.flames.beam(this.a, this.b, .64, 0xffce78, 2.3)
        for (const barrel of [-.27,.27]) {
          fixtureMouth(pose,side,fixtures.flame,z,barrel,this.c)
          this.flames.beam(this.c, this.b, .24, WHITE_HOT, 2.6)
        }
      } else {
        for (let i=0; i<3; i++) {
          const t = (time*3.3+ i*.37) % 1
          place(pose,mouth-side*t*.75,fixtures.flame.height + Math.sin(t*Math.PI)*.35,z+.16*Math.sin(i*7.1+t*6),this.b)
          this.streak(this.a,this.b,1-t*.8)
        }
      }
      place(pose, (sample.lane + mouth) * .49, .066, z - 1.1, this.a)
      this.energy.pose(this.a.x, this.a.y, this.a.z, Math.abs(mouth - end) + 0.55, .025, .19,
        pose.yaw, warning ? RED : HOT, pulse)
    }
    if (active) {
      place(pose, sample.lane, 1.8, 0, this.a)
      this.ignite(this.a, HOT, 100, distance)
    }
  }

  private lockBeam(sim: RaceSim, time: number): void {
    const player = sim.player
    this.laserAim = player.lock > 0
    if (!this.laserAim && (!this.laserWasOn || time - this.parryAt > halfSecond)) return
    const target = sampleTrack(player.s, this.pose)
    place(target, player.lane, 0, 0, this.b)
    this.b.y = player.y + 0.90
    if (this.laserAim) {
      const def = HAZARDS[player.lockHazard]
      if (def) {
        const turret = this.hazardPose[def.id]
        fixtureMouth(turret,Math.sign(def.lane),fixtures.laser,0,0,this.laserOrigin)
      } else {
        const rival = sim.racers.find((racer) => racer.id === player.lockSource)
        if (rival) {
          const pose = sampleTrack(rival.s, this.pose)
          place(pose, rival.lane, 0, 1.12, this.laserOrigin)
          this.laserOrigin.y = rival.y + 0.98
        } else {
          place(target, half, 4.3, 24, this.laserOrigin)
        }
      }
      this.laserWasOn = true
    } else {
      this.b.x += Math.cos(target.yaw) * (1.1 + (time - this.parryAt) * 12.0)
      this.b.z -= Math.sin(target.yaw) * (1.1 + (time - this.parryAt) * 12.0)
      this.b.y += (time - this.parryAt) * 4.0
    }
    const color = this.laserAim ? RED : GREEN
    if (!this.laserAim || player.lock < .25) this.impactSparks(this.b,time,.62)
    this.energy.beam(this.laserOrigin, this.b, .077, color, 2.45)
    this.flames.beam(this.laserOrigin, this.b, .32, color, 1.35)
    this.rings.pose(this.b.x, player.y + .085, this.b.z, 1.28, 1, 1.63, player.yaw, color, 1.28)
  }

  private impactSparks(centre: Vector3, time: number, strength: number): void {
    for (let i = 0; i < 6; i++) {
      const angle = i * 2.4 + time * 13
      const reach = .33 + .32 * (1 - strength)
      this.a.copy(centre)
      this.a.x += Math.cos(angle) * reach
      this.a.z += Math.sin(angle) * reach
      this.a.y += .20 + .18 * Math.sin(angle * 2)
      this.streak(centre, this.a, strength)
      this.sparks.pose(this.a.x,this.a.y,this.a.z,.58*strength,.39*strength,1,0,0xffcf8a,2.6)
    }
  }

  private updateGrid(sim: RaceSim): void {
    if (sim.phase !== 'countdown' && (sim.elapsed < 0 || sim.elapsed > 2.0)) return
    const pose = sampleTrack(10.5, this.pose)
    for (let i = 0; i < 5; i++) {
      place(pose, (i - 2) * .78, 5.58, -1.25, this.c)
      const green = sim.phase !== 'countdown'
      this.energy.pose(this.c.x, this.c.y, this.c.z, .60, .26, .10, pose.yaw, green ? GREEN : RED,
        green || i <= sim.phaseTime ? 2.15 : .38)
    }
  }

}
