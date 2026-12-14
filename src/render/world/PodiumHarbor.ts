import {
  Box3, Group, HalfFloatType, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial,
  PlaneGeometry, ShaderMaterial, UnsignedByteType, Vector3, type Object3D, type PerspectiveCamera,
} from 'three'
import { Reflector } from 'three/addons/objects/Reflector.js'
import { PODIUM, type PodiumRank } from '../../sim/podium'
import type { Quality } from '../../sim/types'
import type { SharedTextures } from '../AssetManager'
import { ShapeBatch, mergeKitPbr, type TrackPose } from './geometry'
import { atlasParticle, sparkMaterial } from './effectsMaterials'
import { lookdev } from './lookdev'

const waterHeight = .04
const waterShader = {
  name: 'Harbor shallow mirror',
  uniforms: { color: {value: null}, tDiffuse: {value: null}, textureMatrix: {value: null}, clock: {value: 0} },
  vertexShader: `
    uniform mat4 textureMatrix;
    varying vec4 vMirror;
    varying vec2 vDock;
    varying vec3 vWorld;
    void main() {
      vDock = vec2(position.x,10.-position.y);
      vWorld = (modelMatrix * vec4(position,1.)).xyz;
      vMirror = textureMatrix * vec4(position,1.);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
    }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float clock;
    varying vec4 vMirror;
    varying vec2 vDock;
    varying vec3 vWorld;
    void main() {
      vec2 uv = vMirror.xy / vMirror.w;
      float swell = sin(vDock.y*3.7 + sin(vDock.x*1.26) + clock*1.4);
      float ripple = sin(dot(vDock,vec2(4.4,8.2)) - clock*2.25);
      vec2 waviness = vec2(.7*ripple + .3*swell, swell + .26*ripple);
      vec3 mirror = texture2D(tDiffuse,clamp(uv + waviness*vec2(.00083,.0023),.001,.999)).rgb;
      float grazing = 1. - clamp(normalize(cameraPosition-vWorld).y,0.,1.);
      vec3 water = mirror*vec3(.92,.97,1.) + vec3(.004,.012,.014);
      float edge=(1.-smoothstep(10.,14.,abs(vDock.x)))*smoothstep(-10.,-8.,vDock.y)*
        (1.-smoothstep(20.,28.,vDock.y+swell*.20));
      gl_FragColor = vec4(water,(.38+.51*grazing*grazing)*edge);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}

// Read the horizontal cap of each medal material in decoded glTF Y-up space.
// The gold front emblem also uses PodiumGold, so the complete material bounds are asymmetric.
function capCenter(stage: Object3D, name: string): Vector3 {
  const vertices: Vector3[] = []
  stage.traverse(node => {
    if (!(node instanceof Mesh) || node.material.name !== name) return
    const positions = node.geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      vertices.push(new Vector3().fromBufferAttribute(positions, i).applyMatrix4(node.matrixWorld))
    }
  })
  if (!vertices.length) throw new Error('领奖台缺少顶面 · ' + name)
  const top = Math.max(...vertices.map(v => v.y))
  const cap = new Box3().setFromPoints(vertices.filter(v => top - v.y < .0001))
  return cap.getCenter(new Vector3()).setY(top)
}

export class PodiumHarbor {
  readonly root = new Group()
  readonly tiers: Readonly<Record<PodiumRank, Vector3>>
  private readonly water = new Reflector(new PlaneGeometry(28, 40), {
    shader: waterShader, textureWidth: 256, textureHeight: 256, multisample: 0, clipBias: .0004,
  })
  private readonly waterMaterial = this.water.material as ShaderMaterial
  private readonly smoke: ShapeBatch
  private readonly sparks: ShapeBatch
  private readonly beacons: InstancedMesh
  private quality: Quality = 'low'
  private reflectionPasses = 0

  constructor(parent: Group, anchor: TrackPose, props: ReadonlyMap<string, Object3D>,
    material: MeshStandardMaterial, maps: SharedTextures) {
    const stage = props.get('podium_stage'), beacon = props.get('monolith_beacon')
    if (!stage || !beacon) throw new Error('海港颁奖场景套件不完整')
    stage.updateWorldMatrix(true, true)
    this.tiers = { 1: capCenter(stage, 'PodiumGold'), 2: capCenter(stage, 'PodiumSilver'),
      3: capCenter(stage, 'PodiumBronze') }

    this.root.name = '海港颁奖码头'
    this.root.position.set(anchor.x, anchor.y, anchor.z)
    this.root.rotation.y = anchor.yaw
    this.root.visible = false
    parent.add(this.root)
    const podium = new Mesh(mergeKitPbr(stage,'podium_stage'), material)
    podium.name = 'podium_stage'
    this.beacons = new InstancedMesh(mergeKitPbr(beacon), material, 2)
    this.beacons.name = 'podium_monoliths'
    for (const [i, side] of [-1, 1].entries()) {
      this.beacons.setMatrixAt(i, new Matrix4().makeScale(.48,.34,.48).setPosition(side*10.7,-.35,-10.7))
    }
    this.beacons.computeBoundingSphere()
    for (const mesh of [podium, this.beacons]) {
      mesh.layers.set(6)
      mesh.castShadow = mesh.receiveShadow = true
      this.root.add(mesh)
    }

    this.water.name = '颁奖浅水镜面'
    this.water.position.set(0, waterHeight, 10)
    this.water.rotation.x = -Math.PI / 2
    this.water.layers.set(6)
    this.water.camera.layers.set(0) // Sky
    this.water.camera.layers.enable(3) // Actual staged drivers, cars, contacts and headlights
    this.water.camera.layers.enable(6) // Dock, arch, beacons and airborne celebration
    this.waterMaterial.transparent = true
    this.waterMaterial.depthWrite = false
    this.water.renderOrder = -2
    this.root.add(this.water)
    const drawMirror = this.water.onBeforeRender.bind(this.water)
    this.water.onBeforeRender = (...args) => {
      const renderer = args[0], target = this.water.getRenderTarget()
      const {width, height} = renderer.domElement
      const scale = Math.min(1, (this.quality === 'high' ? 896 : 448) / Math.max(1, width, height))
      const type = this.quality === 'high' ? HalfFloatType : UnsignedByteType
      if (target.texture.type !== type) {
        target.texture.type = type
        target.dispose()
      }
      target.setSize(Math.max(1, Math.round(width*scale)), Math.max(1, Math.round(height*scale)))
      const calls = renderer.info.render.calls
      drawMirror(...args)
      if (renderer.info.render.calls > calls) this.reflectionPasses++
    }

    const quad = new PlaneGeometry(1,1)
    this.smoke = new ShapeBatch(this.root, quad, atlasParticle(maps.spray,1,0,.42,false,maps.turbulence), 48, 6)
    this.sparks = new ShapeBatch(this.root, quad, sparkMaterial(), 640, 6)
    this.smoke.mesh.name = '侧翼青蓝薄雾'
    this.sparks.mesh.name = '拱门金色礼花'
    this.smoke.mesh.renderOrder = 2
    this.sparks.mesh.renderOrder = 3
  }

  update(active: boolean, time: number, quality: Quality) {
    this.root.visible = active
    this.reflectionPasses = 0
    if (!active) return
    this.quality = quality
    this.water.visible = lookdev.uLookStep.value >= 4
    this.waterMaterial.uniforms.clock.value = time
    this.smoke.begin()
    this.sparks.begin()
    if (lookdev.uLookStep.value >= 5) {
      const high = quality === 'high'
      const sinceChampion = time - PODIUM.rank1At
      const surge = sinceChampion >= 0 ? Math.exp(-sinceChampion*.8) : 0
      const count = high ? 24 : 11
      for (const side of [-1,1]) {
        for (let i=0; i<count; i++) {
          const age = (time*.41+i/count)%1
          const drift = Math.sin(i*4.7 + age*3.8 + side*.7)
          const x = side*(5.25+age*1.62) + drift*(.15+.65*age)
          const y = .2+age*(2.85+surge*1.68)
          const z = -4.7+Math.cos(i*2.6)*.85+age*1.05
          const size = (.66+2.62*age)*(1+.33*surge)*Math.min(1,(1-age)*6)
          this.smoke.pose(x,y,z,size*1.31,size,1,0,0x4cbbff,.63+.45*(1-age))
        }
      }
      for (let shell=0; shell<4; shell++) {
        const side = shell%2 ? 1 : -1
        const age = (time+shell*1.04)%3.35
        const x = side*(12.2+Math.floor(shell/2)*3.1), z = -13.6-shell*.48
        this.firework(x,z,5.9+Math.floor(shell/2)*2.55,age,high ? 26 : 14,shell*2.3)
      }
      if (sinceChampion >= 0 && sinceChampion < 2.2) {
        for (const side of [-1,1]) {
          this.firework(side*11.5,-13.8,7.25,sinceChampion+.75, high ? 45 : 24,side*.88)
        }
      }
    }
    this.smoke.end()
    this.sparks.end()
  }

  private firework(x: number, z: number, height: number, age: number, rays: number, seed: number) {
    const lift = .75
    if (age < lift) {
      for (let i=0; i<6; i++) {
        const y = Math.max(.08,(age/lift - i*.024)*height)
        const width = .23 - i*.025
        this.sparks.pose(x,y,z,width,width*1.9,1,0,0xffcf6c,2.1-i*.18)
      }
      return
    }
    const burst = age-lift
    const radius = (1-Math.exp(-burst*1.7))*2.8
    const fade = Math.max(0,1-burst/2.57)
    for (let i=0; i<rays; i++) {
      const azimuth = i*2.399963 + seed
      const up = 1-2*(i+.5)/rays
      const horizontal = Math.sqrt(1-up*up)
      const dx = Math.cos(azimuth)*horizontal, dz = Math.sin(azimuth)*horizontal
      const spread = radius*(.83+.25*Math.cos(i*7.15))
      const size = (.17+.13*Math.cos(i*4.4+burst*12)**2)*Math.sqrt(fade)
      const shade = i%3 ? 0xffca63 : 0xff8c35
      const px = x+dx*spread, py = height+up*spread-.65*burst*burst
      const pz = z+dz*spread
      this.sparks.pose(px,py,pz,size,size*1.4,1,0,shade,2.7)
      this.sparks.pose(px-.13*dx,py-.13*up+.055*burst,pz-.13*dz,size*.55,size,1,0,shade,1.2)
    }
  }

  captureState(camera: PerspectiveCamera) {
    const active = this.root.visible
    const screen=(x:number,y:number,z:number)=>{
      const p=this.root.localToWorld(new Vector3(x,y,z)).project(camera)
      return [.5+.5*p.x,.5-.5*p.y]
    }
    return { active, waterY: this.root.position.y + waterHeight, reflectionPasses: this.reflectionPasses,
      origin:this.root.position.toArray(), yaw:this.root.rotation.y,
      roof:active ? [-9.8,9.8].map(x=>screen(x,10.675,-5.825)) : [],
      steps:active ? ([1,2,3] as const).map((rank)=>{
        const tier=this.tiers[rank]
        return screen(tier.x,.06,tier.z+1.13)
      }) : [],
      caps:active ? ([1,2,3] as const).map(rank=>{
        const tier=this.tiers[rank], half=rank===1 ? 1.24 : 1.19
        return [-half,half].map(dx=>screen(tier.x+dx,tier.y,tier.z+(rank===1 ? 1.14 : 1.09)))
      }) : [],
      beaconCount: active ? this.beacons.count : 0,
      smokeCount: active ? this.smoke.mesh.count : 0, sparkCount: active ? this.sparks.mesh.count : 0 }
  }

  dispose() {
    this.water.getRenderTarget().dispose()
  }
}
