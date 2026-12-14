import {
  AdditiveBlending, Box3, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Euler, Float32BufferAttribute,
  Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PerspectiveCamera, PlaneGeometry, Quaternion, ShaderMaterial, Vector3,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { SEA_LEVEL, type TrackSample } from '../sim/track.ts'
import { RACERS, type Quality, type RacerId, type RacerState } from '../sim/types.ts'

import { lookdev, stageMaterial, bindOcclusion } from './world/lookdev'
import type { SharedTextures } from './AssetManager'
import { plumeGeometry, plumeMaterial } from './world/effectsMaterials'
import { makeVolumeCone, makeVolumeMaterial, place, trackRotation } from './world/geometry'

const WHEELS = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR']
const TWO_PI = 2 * Math.PI

// Lens centres measured on the five exported Car_Body surfaces, in model metres.
// The mirrored yaw follows the bumper bevel. Exhaust and gameplay sockets stay independent.
const finishes = {
  linyu:   { pigment: 0xe2ebf5, accent: 0x17acdc, glass: .82, metal: .42,
    rear: [.64,.703,-2.166,-.36,.43], front: [.655,.526,1.99,.59] },
  susa:    { pigment: 0xc92c40, accent: 0xb5bac0, glass: .91, metal: .40,
    rear: [.61,.85,-2.072,-.45,.52], front: [.64,.589,1.96,.61] },
  luchen:  { pigment: 0x404958, accent: 0xe6af56, glass: .99, metal: .53,
    rear: [.605,.835,-2.256,-.04,.42], front: [.595,.652,2.19,.15] },
  aye:     { pigment: 0xf97722, accent: 0xb5bac0, glass: 1.20, metal: .28,
    rear: [.59,1.043,-2.132,-.045,.47], front: [.634,.852,2.13,.47] },
  xiaoman: { pigment: 0xdad9d7, accent: 0x57e7b9, glass: 1.02, metal: .16,
    rear: [.609,.88,-1.976,-.235,.47], front: [.654,.666,1.81,.55] },
} as const

function attachment(model: Object3D, name: string) {
  const object = model.getObjectByName(name)
  if (!object) throw new Error('战车模型缺少挂点 · ' + name)
  return object
}

// Decode the original albedo as soft material masks. The same program serves all five atlases.
function finishBody(material: MeshStandardMaterial, id: RacerId) {
  const spec = finishes[id]
  const warm = id === 'susa' || id === 'aye'
  material.normalScale.multiplyScalar(.46)
  material.onBeforeCompile = shader => {
    shader.uniforms.uPigment = { value: new Color(spec.pigment) }
    shader.uniforms.uAccent = { value: new Color(spec.accent) }
    shader.uniforms.uFinish = { value: new Vector3(spec.glass,spec.metal,warm ? 1 : id === 'luchen' ? 2 : 0) }
    shader.vertexShader = 'varying vec3 vBody;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBody = position;')
    shader.fragmentShader = `
      varying vec3 vBody;
      uniform vec3 uPigment, uAccent, uFinish;
      ${shader.fragmentShader}`
      .replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        vec3 atlas = diffuseColor.rgb;
        vec3 key = sqrt(max(atlas,vec3(0.0)));
        float value = dot(key,vec3(.2126,.7152,.0722));
        float cabin = smoothstep(uFinish.x-.07,uFinish.x+.05,vBody.y)
                    * (1.-smoothstep(.86,1.53,abs(vBody.z)));
        float panel, accent;
        float detail = step(3.,uLookStep);
        float bareMetal = 0.;
        if (uFinish.z < .5) {
          // Neutral panels with cyan or mint stripes.
          accent = smoothstep(.135,.29,max(key.g,key.b)-key.r);
          panel = smoothstep(.25,.49,value);
        } else if (uFinish.z < 1.5) {
          // The warm atlases include neutral aluminium panels alongside dark glass.
          float atlasLum = dot(atlas,vec3(.2126,.7152,.0722));
          float chroma = max3(atlas)-min(atlas.r,min(atlas.g,atlas.b));
          float pigment = smoothstep(.023,.095,atlas.r-max(atlas.g,atlas.b))*smoothstep(.05,.18,atlas.r);
          float shaded = smoothstep(.026,.13,key.r-.5*(key.g+key.b))*smoothstep(.095,.27,key.r);
          panel = mix(pigment,shaded,detail);
          bareMetal = smoothstep(.22,.50,atlasLum)*(1.-smoothstep(.04,.18,chroma))*(1.-panel);
          accent = 0.;
        } else {
          // Graphite and gold, including the bright silver in the source reflections.
          panel = smoothstep(.055,.24,value);
          accent = smoothstep(.055,.25,key.r-key.b)*smoothstep(.015,.11,key.g-key.b);
        }
        float glass = cabin*(1.-smoothstep(.39,.63,value))*(1.-accent);
        if (uFinish.z < 1.5) glass *= 1.-panel;
        float tyre = smoothstep(.69,.84,abs(vBody.x))*(1.-smoothstep(.45,.77,vBody.y))
                   * (1.-smoothstep(.23,.37,abs(abs(vBody.z)-1.35)))*(1.-smoothstep(.20,.40,value));
        float enamel = max(panel,accent)*(1.-glass)*(1.-tyre);
        vec3 base = mix(uPigment,uAccent,accent);
        vec3 trim = mix(vec3(.012,.016,.023),vec3(.11,.125,.145),smoothstep(.11,.57,value));
        if (uFinish.z == 1.) {
          trim = mix(vec3(.008,.011,.016),vec3(.026,.036,.052),smoothstep(.155,.30,value));
        }
        // Retain seams and decals, with less baked-in contrast under the moving light rig.
        vec3 coat = mix(base,base*(.82+.22*value)+atlas*.12,detail);
        vec3 swatch = mix(mix(trim,atlas,.35*detail),coat,enamel);
        swatch = mix(swatch,uAccent,bareMetal);
        swatch = mix(swatch,vec3(.008,.016,.029)+atlas*(.085*detail),glass);
        diffuseColor.rgb = mix(swatch,vec3(.016,.019,.025)+atlas*(.14*detail),tyre);
      `)
      .replace('#include <metalnessmap_fragment>', /* glsl */ `
        #include <metalnessmap_fragment>
        float wet = uLookStep >= 7. ? uRain : 0.;
        float panelRoughness = .30-.085*wet;
        #ifndef USE_CLEARCOAT
          panelRoughness -= .048;
        #endif
        roughnessFactor = mix(.43+.31*roughnessFactor,panelRoughness+.085*roughnessFactor,enamel);
        roughnessFactor = mix(roughnessFactor,.32-.065*wet,bareMetal);
        roughnessFactor = mix(roughnessFactor,.155-.045*wet,glass);
        roughnessFactor = mix(roughnessFactor,.85-.30*wet,tyre);
        metalnessFactor = mix(.055+.56*metalnessFactor,uFinish.y+.09*(metalnessFactor-.5),enamel);
        metalnessFactor = mix(metalnessFactor,.75,bareMetal);
        metalnessFactor *= (1.-glass)*(1.-tyre);
      `)
      .replace('#include <lights_physical_fragment>', /* glsl */ `
        #include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= enamel*(.81+.19*wet);
          material.clearcoatRoughness = min(1.,.17-.075*wet+geometryRoughness);
        #endif
      `)
      .replace('#include <opaque_fragment>', /* glsl */ `
        if (uLookStep >= 5.) {
          // Resolve the horizon in the reflection direction even on the low tier.
          vec3 ray = inverseTransformDirection(reflect(-geometryViewDir,geometryNormal),viewMatrix);
          float rim = pow(1.-saturate(dot(geometryNormal,geometryViewDir)),3.);
          float band = 1.-smoothstep(.025,.21,abs(ray.y-.095));
          float night = 1.-smoothstep(.08,.46,uSkyline.g);
          vec3 sky = mix(uSkyline,vec3(.13,.60,.95),night*.75);
          vec3 edge = mix(sky,uSunTint,smoothstep(-.1,.86,dot(ray,uSolar)));
          outgoingLight += edge*(.025+.20*rim)*(.33+band+.28*wet)*(enamel+.92*glass);
          outgoingLight += diffuseColor.rgb*(.075*night+.018)*(1.-tyre);
        }
        #include <opaque_fragment>
      `)
  }
  material.customProgramCacheKey = () => 'bay-vehicle-finish'
  return stageMaterial(material)
}

function createTrimMaterial(spokeVisibility: { value: number }) {
  const material = new MeshStandardMaterial({ vertexColors: true })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSpokeVisibility = spokeVisibility
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `
        #include <common>
        attribute vec2 trimSurface;
        attribute vec3 trimEmission;
        varying vec2 vTrimSurface;
        varying vec3 vTrimLocal;
        varying vec3 vTrimEmission;
      `)
      .replace('#include <color_vertex>', `
        #include <color_vertex>
        vTrimLocal = position;
        vTrimSurface = trimSurface;
        vTrimEmission = trimEmission;
      `)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `
        #include <common>
        uniform float uSpokeVisibility;
        varying vec2 vTrimSurface;
        varying vec3 vTrimLocal;
        varying vec3 vTrimEmission;
      `)
      .replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        float rubber = step(.75,vTrimSurface.x);
        float groove = 0.;
        if (uLookStep >= 3.) {
          // Axial tyre grooves and machined hub rings stay stable at high wheel speed.
          float radius = length(vTrimLocal.yz);
          vec2 coord = vec2(vTrimLocal.x*19.,radius*32.);
          vec2 span = max(fwidth(coord),vec2(.001));
          vec2 ring = (1.-smoothstep(vec2(.055),.055+span,abs(fract(coord+.5)-.5)))
                     * (1.-smoothstep(vec2(.22),vec2(.7),span));
          float shoulder = smoothstep(.10,.12,abs(vTrimLocal.x));
          groove = mix(ring.x,ring.y*.62,shoulder)*rubber;
          float bead = shoulder*(1.-smoothstep(.235,.32,radius));
          diffuseColor.rgb *= 1.-rubber*(.43+.10*uRain-.23*bead)-.31*groove;
          if (vTrimSurface.y > .88) {
            // Six machined spokes fade into the rolling mean before they alias in motion.
            float axis = vTrimLocal.y/max(radius,.001);
            float web = abs(axis*(4.*axis*axis-3.));
            float spokes = mix(.25,smoothstep(.78,.97,web),uSpokeVisibility);
            float boss = 1.-smoothstep(.047,.061,radius);
            diffuseColor.rgb *= .54+.35*ring.y+mix(1.75*spokes,1.4,boss);
          }
        }
      `)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = vTrimSurface.x - rubber*.32*uRain + groove*.08;
      `)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vTrimSurface.y;')
      .replace('#include <emissivemap_fragment>', `
        totalEmissiveRadiance = vTrimEmission*(vTrimSurface.y > .7 ? .54 : 1.);
      `)
  }
  return stageMaterial(material)
}

// Each wheel/foil keeps its authored surface values and pivot while rendering as one draw.
function mergeTrim(part: Object3D, material: MeshStandardMaterial) {
  const fragments: BufferGeometry[] = []
  const inversePivot = new Matrix4().copy(part.matrixWorld).invert()
  const local = new Matrix4()
  part.traverse((node) => {
    if (node === part || !(node instanceof Mesh) || !(node.material instanceof MeshStandardMaterial)) return
    const source = node.material
    const geometry = node.geometry.clone().applyMatrix4(local.multiplyMatrices(inversePivot, node.matrixWorld))
    const count = geometry.getAttribute('position').count
    const colors = new Float32BufferAttribute(count * 3, 3)
    const surface = new Float32BufferAttribute(count * 2, 2)
    const emission = new Float32BufferAttribute(count * 3, 3)
    const glow = source.emissive.clone().multiplyScalar(source.emissiveIntensity)
    for (let vertex = 0; vertex < count; vertex++) {
      colors.setXYZ(vertex, source.color.r, source.color.g, source.color.b)
      surface.setXY(vertex, source.roughness, source.metalness)
      emission.setXYZ(vertex, glow.r, glow.g, glow.b)
    }
    geometry.setAttribute('color', colors)
    geometry.setAttribute('trimSurface', surface)
    geometry.setAttribute('trimEmission', emission)
    fragments.push(geometry)
  })
  if (fragments.length < 2) {
    for (const fragment of fragments) fragment.dispose()
    return null
  }
  const merged = mergeGeometries(fragments)
  for (const fragment of fragments) fragment.dispose()
  if (!merged) return null
  part.clear()
  part.add(new Mesh(merged, material))
  return merged
}

export class VehicleActor {
  readonly root = new Group()
  readonly finish: typeof finishes[RacerId]
  readonly ground = new Quaternion()
  grounded = false
  readonly color: Color
  readonly energyMount: Object3D
  readonly exhaust: readonly Object3D[]
  readonly headlights: readonly Object3D[]
  private readonly body: Mesh
  private readonly paint: MeshStandardMaterial
  private readonly clearPaint: MeshPhysicalMaterial
  private readonly wheels: readonly Object3D[]
  private readonly foils: readonly Object3D[]
  private readonly spokeVisibility = { value: 1 }
  private readonly trim = createTrimMaterial(this.spokeVisibility)
  private readonly mergedTrim: BufferGeometry[] = []
  private readonly roofHeight: number
  private readonly footprint: Vector3[]
  private readonly localTurn = new Quaternion()
  private readonly localAngles = new Euler(0,0,0,'YXZ')
  readonly forward = new Vector3(0,0,1)
  readonly surfaceUp = new Vector3(0,1,0)
  state: RacerState | null = null

  constructor(model: Object3D, id: RacerId) {
    this.root.add(model)
    this.root.rotation.order = 'YXZ'
    this.root.visible = false
    const body = attachment(model, 'Car_Body')
    if (!(body instanceof Mesh) || !(body.material instanceof MeshStandardMaterial)) throw new Error('战车主漆材质缺失 · ' + id)
    this.body = body
    this.color = new Color(RACERS[id].color)
    this.paint = body.material.clone()
    this.finish = finishes[id]
    bindOcclusion(this.paint)
    this.clearPaint = new MeshPhysicalMaterial()
    MeshStandardMaterial.prototype.copy.call(this.clearPaint,this.paint)
    this.clearPaint.defines = { STANDARD: '', PHYSICAL: '' }
    this.clearPaint.clearcoat = .86
    for (const finish of [this.paint,this.clearPaint]) finishBody(finish,id)
    body.material = this.paint
    this.wheels = WHEELS.map((name) => attachment(model, name))
    this.foils = ['Hydrofoil_L', 'Hydrofoil_R'].map((name) => attachment(model, name))
    this.exhaust = ['Exhaust_L', 'Exhaust_R'].map((name) => attachment(model, name))
    this.headlights = ['Headlight_L', 'Headlight_R'].map((name) => attachment(model, name))
    this.energyMount = attachment(model, 'HullBar_Mount')
    model.updateMatrixWorld(true)
    const bounds = new Box3().setFromObject(body,true)
    for (const wheel of this.wheels) bounds.expandByObject(wheel,true)
    this.roofHeight = bounds.max.y
    this.footprint = [[bounds.min.x,bounds.min.z],[bounds.max.x,bounds.min.z],
      [bounds.max.x,bounds.max.z],[bounds.min.x,bounds.max.z]].map(([x,z])=>new Vector3(x,0,z))
    for (const part of [...this.wheels, ...this.foils]) {
      const merged = mergeTrim(part, this.trim)
      if (merged) this.mergedTrim.push(merged)
    }
    model.traverse((node) => {
      node.layers.set(3)
      if (node instanceof Mesh) node.receiveShadow = true
    })
    // Only the chassis, wheel pivots and foils move. Their matrices are shared by
    // the attachment pass and the renderer, including the shadow pass.
    this.root.traverse(node => {
      node.updateMatrix()
      node.matrixAutoUpdate = false
    })
  }

  updatePoseMatrices() {
    this.root.updateMatrix()
    for (const wheel of this.wheels) wheel.updateMatrix()
    for (const foil of this.foils) foil.updateMatrix()
    this.root.updateMatrixWorld()
  }

  drive(road: TrackSample, lane: number, y: number, yaw: number, roll: number, foil: number,
        state: RacerState, high: boolean) {
    this.root.visible = true
    place(road,lane,0,0,this.root.position)
    if (state.jumpType === 'marine' || road.surface === 'water') this.root.position.y += y-road.y
    const pitch = state.jumpType === 'marine' ? state.pitch+Math.atan(road.grade) : 0
    trackRotation(road,this.root.quaternion).multiply(this.localTurn.setFromEuler(this.localAngles.set(pitch,yaw,roll)))
    // Keep the shadow on the deck as the suspended body leans, including upside-down loops.
    this.grounded = !state.airborne && !road.gap && road.surface === 'land' && state.surface === 'land'
    trackRotation(road,this.ground).multiply(this.localTurn.setFromEuler(this.localAngles.set(0,yaw,0)))
    this.forward.set(0,0,1).applyQuaternion(this.root.quaternion)
    this.surfaceUp.set(road.nx,road.ny,road.nz)
    this.state = state
    this.spokeVisibility.value = Math.max(0,1-Math.abs(state.speed)/12)
    const spin = (state.s / .34) % TWO_PI
    for (let i = 0; i < this.wheels.length; i++) {
      this.wheels[i].rotation.set(spin, i < 2 ? yaw * 1.8 : 0, 0, 'YXZ')
    }
    this.setFoils(foil)
    this.body.material = high ? this.clearPaint : this.paint
    this.body.castShadow = high && lookdev.uLookStep.value >= 5
  }

  display(x: number, y: number, z: number, yaw: number, roll: number, high: boolean) {
    this.root.visible = true
    this.root.position.set(x, y, z)
    this.root.rotation.set(0, yaw, roll)
    this.grounded = true
    this.ground.setFromEuler(this.localAngles.set(0,yaw,0))
    this.forward.set(0,0,1).applyQuaternion(this.root.quaternion)
    this.surfaceUp.set(0,1,0)
    this.state = null
    this.spokeVisibility.value = 1
    for (const wheel of this.wheels) wheel.rotation.set(0, 0, 0)
    this.setFoils(0)
    this.body.material = high ? this.clearPaint : this.paint
    this.body.castShadow = high && lookdev.uLookStep.value >= 5
  }

  capturePose(camera?: PerspectiveCamera) {
    const outline = camera ? this.footprint.flatMap(corner=>[0,this.roofHeight].map(height=>{
      const p=corner.clone().setY(height).applyMatrix4(this.root.matrixWorld).project(camera)
      return [.5+.5*p.x,.5-.5*p.y]
    })) : []
    return {
      outline,
      matrix:this.root.matrixWorld.toArray(),
      wheels:this.wheels.map(wheel=>wheel.quaternion.toArray()),
      foils:this.foils.map(foil=>[foil.visible,...foil.scale.toArray()]),
      footprint:this.footprint.map(corner=>{
        const p = corner.clone().applyMatrix4(this.root.matrixWorld)
        return [p.x,p.z]
      }),
      boost:this.state?.boostTime ?? 0, lock:this.state?.lock ?? 0,
    }
  }

  rearWheel(side: number, target: Vector3) {
    // VehicleEffects updates the complete car once, before reading any attachment.
    return target.setFromMatrixPosition(this.wheels[side<0 ? 2 : 3].matrixWorld)
  }

  private setFoils(amount: number) {
    for (let i = 0; i < this.foils.length; i++) {
      const foil = this.foils[i]
      foil.visible = amount > .03
      foil.scale.set(Math.max(.05, amount), 1, 1)
      foil.rotation.z = (i === 0 ? -1 : 1) * (1 - amount) * 1.15
    }
  }

  dispose() {
    for (const geometry of this.mergedTrim) geometry.dispose()
    this.trim.dispose()
    this.paint.dispose()
    this.clearPaint.dispose()
    this.root.removeFromParent()
  }
}

const PROJECTED_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  void main() {
    vUv = uv;
    vTint = instanceColor;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`

const PARTICLE_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  void main() {
    vUv = uv;
    vTint = instanceColor;
    vec4 center = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    center.xy += position.xy * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
    gl_Position = projectionMatrix * center;
  }
`

const GLOW_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float halo = pow(max(0.0, 1.0 - length(p)), 2.8);
    float core = (1.0 - smoothstep(0.035, 0.27, abs(p.y))) * (1.0 - smoothstep(0.42, 1.0, abs(p.x)));
    gl_FragColor = vec4(vTint, max(halo * .7, core));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const POOL_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float alpha = pow(max(0.0,1.0-dot(p,p)),1.65)*.47;
    if (vTint.b < .01) {
      // A soft chassis footprint with denser, smaller contact patches at the four tyres.
      vec2 edge = max(abs(p)-vec2(.32,.40),vec2(0.));
      float body = 1.-smoothstep(.08,.56,length(edge));
      vec2 tyre = (abs(p)-vec2(.565,.455))*vec2(7.,5.8);
      float contact = 1.-smoothstep(.15,1.25,length(tyre));
      alpha = min(.91,.73*body+.45*contact);
    }
    gl_FragColor = vec4(vTint, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const TRAIL_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float falloff = 1.0 - smoothstep(.1, .99, r);
    float fiber = .86 + .14 * sin(p.x * 19.0 + p.y * 7.0);
    gl_FragColor = vec4(vTint, falloff * falloff * fiber * .55);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const WAKE_FRAGMENT = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vTint;
  void main() {
    float age = vUv.y;
    float arm = .15 + age * (.27 + age * .016);
    float edge = abs(vUv.x - .5) - arm;
    float width = mix(.014, .051, age);
    float foam = 1.0 - smoothstep(.16 * width, width, abs(edge));
    float crest = 1.0 - smoothstep(.08 * width, .34 * width, abs(edge - .18 * width));
    float fineRipples = .79 + .21 * sin(age * 118.0 - abs(edge) * 212.0 - uTime * 14.0);
    float fade = smoothstep(.0, .08, age) * (1.0 - smoothstep(.39, .98, age));
    gl_FragColor = vec4(vTint, (.47 * foam + .23 * crest) * fineRipples * fade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

function tireMist() {
  return new ShaderMaterial({
    uniforms:{uFlow:{value:null as SharedTextures['turbulence'] | null},uClock:lookdev.uLookTime},
    transparent:true,depthWrite:false,side:DoubleSide,forceSinglePass:true,
    vertexShader:`
      varying vec2 vUv; varying vec3 vTint; varying float vSeed;
      void main(){
        mat4 frame=modelViewMatrix*instanceMatrix;
        vec4 eye=frame[3];
        // Project the rearward stream into the image. End-on spray stays narrow.
        vec3 trail=-frame[2].xyz;
        vec2 side=vec2(-trail.y,trail.x);
        side=length(side)>.025 ? normalize(side) : vec2(1.,0.);
        eye.xyz+=trail*position.y;
        eye.xy+=side*position.x*length(frame[0].xyz)+vec2(0.,position.y*length(frame[1].xyz));
        vUv=uv; vSeed=float(gl_InstanceID)*.618; vTint=instanceColor;
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      uniform sampler2D uFlow; uniform float uClock;
      varying vec2 vUv; varying vec3 vTint; varying float vSeed;
      void main(){
        vec2 p=vUv*2.-1.;
        float eddy=texture2D(uFlow,vec2(vUv.x*.8+vSeed,vUv.y*.37-uClock*.55)).g;
        float strand=exp(-8.*pow(abs(p.x+(eddy-.5)*.69),2.));
        float veil=strand*(1.-smoothstep(.10,1.,abs(p.y)))*smoothstep(.25,.81,eddy);
        gl_FragColor=vec4(vTint,veil*.27);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}

function effect(vertexShader: string, fragmentShader: string, additive: boolean) {
  return new ShaderMaterial({
    vertexShader, fragmentShader, side: DoubleSide, depthWrite: false, transparent: true, forceSinglePass: true,
    ...(additive ? { blending: AdditiveBlending } : {}),
  })
}

export class VehicleEffects {
  readonly root = new Group()
  private readonly plane = new PlaneGeometry(1, 1)
  private readonly jet = plumeGeometry(true)
  private readonly headCone = makeVolumeCone().rotateX(-Math.PI*.5).translate(0,0,.5)
  private readonly beams = new InstancedMesh(this.headCone,makeVolumeMaterial(),8)
  private readonly bars = new InstancedMesh(this.plane, new MeshBasicMaterial({ side: DoubleSide }), 8)
  private readonly lights = new InstancedMesh(this.plane, effect(PROJECTED_VERTEX, GLOW_FRAGMENT, true), 24)
  private readonly pools = new InstancedMesh(this.plane, effect(PROJECTED_VERTEX, POOL_FRAGMENT, false), 16)
  private readonly wakeMaterial = effect(PROJECTED_VERTEX, WAKE_FRAGMENT, false)
  private readonly wakes = new InstancedMesh(this.plane, this.wakeMaterial, 4)
  private readonly particles = new InstancedMesh(this.plane, effect(PARTICLE_VERTEX, TRAIL_FRAGMENT, false), 64)
  private readonly wetSpray = new InstancedMesh(this.plane,tireMist(),80)
  private readonly flames = new InstancedMesh(this.jet, plumeMaterial(null,true), 8)
  private readonly offset = new Vector3()
  private readonly stampScale = new Vector3()
  private readonly stampRotation = new Quaternion()
  private readonly stampMatrix = new Matrix4()
  private readonly position = new Vector3()
  private readonly color = new Color()
  private readonly tmpAngles = new Euler(0, 0, 0, 'YXZ')
  private readonly batches = [this.beams, this.bars, this.lights, this.pools, this.wakes, this.particles, this.wetSpray, this.flames]
  private readonly dark = new Color(0x101d29)
  private readonly shadow = new Color(0x02050b)
  private readonly spray = new Color(0xcef1ff)
  private readonly smoke = new Color(0x798999)
  private readonly tail = new Color(0xff2b4a).multiplyScalar(1.7)
  private readonly head = new Color(0xc8edff).multiplyScalar(1.65)
  private readonly beam = new Color(0x8fb9ce)
  private readonly flameBlue = new Color(0x19cfff).multiplyScalar(1.8)
  private readonly flameOrange = new Color(0xff5a1f).multiplyScalar(2.1)

  constructor() {
    this.wakeMaterial.uniforms.uTime = { value: 0 }
    this.root.add(...this.batches)
    this.root.matrixAutoUpdate = false
    for (const batch of this.batches) {
      batch.matrixAutoUpdate = false
      batch.count = 0
      batch.frustumCulled = false
      batch.instanceMatrix.setUsage(DynamicDrawUsage)
      // Declare the instanced colour attribute before shader preparation, even for dormant effects.
      batch.setColorAt(0, this.color)
      batch.instanceColor!.setUsage(DynamicDrawUsage)
      batch.layers.set(5)
    }
    this.bars.layers.set(3)
    this.lights.layers.set(3)
    this.pools.renderOrder = 1
    this.wakes.renderOrder = 2
    this.particles.renderOrder = 3
    this.lights.renderOrder = 4
    this.flames.renderOrder = 5
  }

  bindTextures(textures: SharedTextures) {
    this.wetSpray.material.uniforms.uFlow.value=textures.turbulence
    this.flames.material.uniforms.uFlow.value=textures.turbulence
  }

  private stamp(
    batch: InstancedMesh, position: Vector3, pitch: number, yaw: number, roll: number,
    width: number, height: number, depth: number, color: Color, orientation?: Quaternion,
  ) {
    if (batch.count >= batch.instanceMatrix.count) return

    // Most stamps (spray, smoke and HUD bars) already have their final orientation.
    const rotation = this.stampRotation
    if (pitch || yaw || roll) {
      rotation.setFromEuler(this.tmpAngles.set(pitch, yaw, roll))
      if (orientation) rotation.premultiply(orientation)
    } else if (orientation) rotation.copy(orientation)
    else rotation.identity()
    this.stampMatrix.compose(position, rotation, this.stampScale.set(width, height, depth))
    const slot = batch.count++
    batch.setMatrixAt(slot, this.stampMatrix)
    batch.setColorAt(slot, color)
  }

  update(actors: Iterable<VehicleActor>, time: number, quality: Quality, showEnergy: boolean, night: boolean) {
    for (const batch of this.batches) batch.count = 0
    this.wakeMaterial.uniforms.uTime.value = time
    lookdev.uHeadCount.value = 0
    lookdev.uRearCount.value = 0

    for (const actor of actors) {
      if (!actor.root.visible) continue
      actor.updatePoseMatrices()
      const slot = lookdev.uHeadCount.value
      if (slot < 4 && !actor.state?.airborne) {
        const heading = actor.forward
        const { front } = actor.finish
        this.position.set(0,front[1],front[2]).applyMatrix4(actor.root.matrixWorld)
        lookdev.uHeadAxes.value[slot].set(this.position.x,this.position.z,heading.x,heading.z)
        lookdev.uHeadCount.value++
      }
      if (lookdev.uLookStep.value >= 5) this.drawCar(actor, time, quality, showEnergy, night)
    }

    for (const batch of this.batches) {
      batch.visible = batch.count > 0
      batch.instanceMatrix.needsUpdate = true
      if (batch.instanceColor) batch.instanceColor.needsUpdate = true
    }
  }

  private drawCar(actor: VehicleActor, time: number, quality: Quality, showEnergy: boolean, night: boolean) {
    const { state, root } = actor
    const orientation=root.quaternion
    const forward=actor.forward, up=actor.surfaceUp
    const yaw=Math.atan2(forward.x,forward.z)
    if (actor.grounded) {
      this.position.copy(root.position).addScaledVector(up,.055)
      this.stamp(this.pools,this.position,-Math.PI/2,0,0,3.24,6.05,1,this.shadow,actor.ground)
    }
    if (showEnergy && state) {
      this.position.setFromMatrixPosition(actor.energyMount.matrixWorld).addScaledVector(forward,-.12).addScaledVector(up,.13)
      this.stamp(this.bars,this.position,0,0,0,1.51,.12,1,this.dark,orientation)
      const bursting=state.boostTime>0 && (state.boostKind==='nitro' || state.boostKind==='air')
      const fraction=bursting ? 1 : Math.min(1,(state.nitro+state.nitroCharge)/2)
      this.offset.set(.7*(1-fraction),0,-.008).applyQuaternion(orientation)
      this.position.add(this.offset)
      this.color.copy(bursting ? this.flameOrange : this.flameBlue).multiplyScalar(.75+fraction*.65)
      if (fraction>0) this.stamp(this.bars,this.position,0,0,0,1.4*fraction,.064,1,this.color,orientation)
    }
    const { rear, front } = actor.finish
    for (const side of [-1,1]) {
      const index=side<0 ? 0 : 1
      this.position.set(side*rear[0],rear[1],rear[2]).applyMatrix4(root.matrixWorld)
      this.stamp(this.lights,this.position,0,side*rear[3],0,rear[4],.165,1,this.tail,orientation)
      if (state && (actor.grounded || (state.surface === 'water' && !state.airborne)) &&
          lookdev.uRearCount.value < lookdev.uRearLights.value.length) {
        const { x, y, z } = this.position
        lookdev.uRearLights.value[lookdev.uRearCount.value++].set(x,y,z,1)
      }
      this.position.set(side*front[0],front[1],front[2]).applyMatrix4(root.matrixWorld)
      this.stamp(this.lights,this.position,0,side*front[3],0,.385,.16,1,this.head,orientation)
      if (night && lookdev.uLookStep.value>=6) {
        this.stamp(this.beams,this.position,.034,0,0,1.04,.45,10.2,this.head,orientation)
      }
      if (!state) {
        this.position.addScaledVector(forward,5.9)
        this.position.y=root.position.y+.14
        this.stamp(this.pools,this.position,-Math.PI/2,0,0,2.1,10.6,1,this.beam,orientation)
      }
      if (state && state.boostTime>0) {
        this.position.setFromMatrixPosition(actor.exhaust[index].matrixWorld)
        const jet=1+.09*Math.sin(time*42+index)
        const nitro=state.boostKind==='nitro' || state.boostKind==='air'
        const length=jet*(nitro ? 3.15 : 2.05)
        this.position.addScaledVector(forward,-length*.5)
        this.stamp(this.flames,this.position,0,Math.PI,0,.47,.38,length,
          nitro ? this.flameOrange : this.flameBlue,orientation)
      }
    }
    if (!state) return
    if (state.shield > 0) {
      this.position.copy(root.position)
      this.position.y += 1.13
      this.stamp(this.lights, this.position, -Math.PI / 2, yaw, 0, 3.7, 5.8, 1, actor.color)
    }
    this.drawTrail(actor, state, time, quality)
  }

  private drawTrail(actor: VehicleActor, state: RacerState, time: number, quality: Quality) {
    const water = state.surface === 'water' && !state.airborne && state.speed > 4
    const impact = state.damageFlash > 0
    const smoke = impact || state.drift > .62
    if (lookdev.uLookStep.value>=7 && state.speed>4 && !state.airborne && (water || lookdev.uRain.value>.25)) {
      const count=quality==='high' ? 20 : 14
      const spray=this.wetSpray
      const basis=actor.root.matrixWorld.elements
      const instances=spray.instanceMatrix.array
      for (let i=0;i<count && spray.count<spray.instanceMatrix.count;i++) {
        const side=i%2 ? -1 : 1, age=(Math.floor(i/2)/(count/2)+time*1.24+side*.21+1)%1
        actor.rearWheel(side,this.position)
        this.offset.set(.10*age*Math.sin(time*4.+i),-.13+age*(1.35-.65*age),-.56-age*state.speed*.21)
          .applyQuaternion(actor.root.quaternion)
        this.position.add(this.offset)
        this.color.copy(this.spray).multiplyScalar(.25+.21*(1-age))
        // All droplets share the car's unit basis. Scale its columns directly in the
        // instance buffer, keeping the affine last row initialized by InstancedMesh.
        const slot=spray.count++, k=slot*16
        const w=.25+age*(water ? .72 : .44), h=.24+age*.50, d=1.12+age*1.35
        for (let row=0;row<3;row++) {
          instances[k+row]=basis[row]*w
          instances[k+row+4]=basis[row+4]*h
          instances[k+row+8]=basis[row+8]*d
        }
        this.position.toArray(instances,k+12)
        spray.setColorAt(slot,this.color)
      }
    }
    if (!water && !smoke) return

    const yaw = Math.atan2(actor.forward.x,actor.forward.z)
    const sin = Math.sin(yaw)
    const cos = Math.cos(yaw)
    if (water) {
      const strength = Math.min(state.speed / 28, 1)
      const length = 7.5 + 7.8 * strength
      const distance = .75 + length * .5
      this.position.set(actor.root.position.x - sin * distance, SEA_LEVEL + .018, actor.root.position.z - cos * distance)
      this.stamp(this.wakes, this.position, -Math.PI / 2, yaw, 0, 7.3 + 1.15 * strength, length, 1, this.spray)
      if (!impact) return
    }

    const count = quality === 'high' ? 16 : 7
    for (let i = 0; i < count; i++) {
      const side = i % 2 ? 1 : -1
      const age = (i / count + time * 1.1 + state.s * .002) % 1
      const distance = 1.6 + age * 4.9
      const lateral = side * (.85 + age * 1.6)
      const height = .56 + age * 1.65
      const size = .31 + age * .63
      this.position.set(
        actor.root.position.x - sin * distance + cos * lateral,
        actor.root.position.y + height,
        actor.root.position.z - cos * distance - sin * lateral,
      )
      const spark = state.damageFlash > .24 && i % 3 === 0
      const tint = spark ? this.flameOrange : impact ? this.spray : this.smoke
      this.stamp(this.particles, this.position, 0, 0, 0, spark ? .10 : size, spark ? .32 : size, 1, tint)
    }
  }

  dispose() {
    for (const batch of this.batches) {
      batch.dispose()
      batch.material.dispose()
    }
    this.plane.dispose()
    this.jet.dispose()
    this.headCone.dispose()
    this.root.removeFromParent()
  }
}
