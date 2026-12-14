import {
  ACESFilmicToneMapping, HalfFloatType, LinearFilter, NoToneMapping, PCFSoftShadowMap,
  Scene, ShaderMaterial, SRGBColorSpace, Vector2, WebGLRenderer, WebGLRenderTarget,
  type PerspectiveCamera, type Texture,
} from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'
import { lookdev } from './world/lookdev'
import type { Quality } from '../sim/types'
import type { RenderStats } from './framePace'

export const RENDER_LAYERS = [
  '天空与海岸', '城市与钢架', '赛道与导视', '车手与战车',
  '机关与战术道具', '雨幕与粒子', '车库与过场',
] as const

const FULL_SCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`

function screenMaterial(fragmentShader: string, uniforms: ShaderMaterial['uniforms']) {
  return new ShaderMaterial({ uniforms, vertexShader: FULL_SCREEN_VERTEX, fragmentShader,
    depthTest: false, depthWrite: false, toneMapped: false })
}

const tent = /* glsl */ `
  vec3 tentSample(sampler2D image, vec2 p, vec2 dx) {
    return texture2D(image,p).rgb * .25 +
      (texture2D(image,p+dx*vec2(1.,1.)).rgb + texture2D(image,p+dx*vec2(-1.,1.)).rgb +
       texture2D(image,p+dx*vec2(1.,-1.)).rgb + texture2D(image,p-dx).rgb)*.1875;
  }`

function bloomTarget() {
  return new WebGLRenderTarget(1,1,{ type: HalfFloatType, samples: 0, depthBuffer: false,
    minFilter: LinearFilter, magFilter: LinearFilter })
}

class NeonBloom extends Pass {
  private readonly half = bloomTarget()
  private readonly quarter = bloomTarget()
  private readonly halo = bloomTarget()
  private readonly down = screenMaterial(`
    uniform sampler2D source; uniform vec2 texel; uniform float extract;
    varying vec2 vUv;
    vec4 karis(vec2 offset) {
      vec3 c = texture2D(source,vUv + offset*texel).rgb;
      float weight = 1.0/(1.0 + dot(c,vec3(.2126,.7152,.0722)));
      return vec4(c*weight,weight);
    }
    void main() {
      vec4 sum = karis(vec2(-.8,-.8)) + karis(vec2(.8,-.8)) + karis(vec2(-.8,.8)) + karis(vec2(.8,.8));
      vec3 c = sum.rgb / max(.0001,sum.a);
      float peak = max(c.r,max(c.g,c.b));
      gl_FragColor = vec4(c*mix(1.0,smoothstep(.78,1.63,peak),extract),1.0);
    }`, { source:{value:null}, texel:{value:new Vector2()}, extract:{value:1} })
  private readonly up = screenMaterial(`
    uniform sampler2D fine, coarse; uniform vec2 texel; uniform float weight;
    varying vec2 vUv;
    ${tent}
    void main() {
      gl_FragColor=vec4(texture2D(fine,vUv).rgb + weight*tentSample(coarse,vUv,texel),1.0);
    }`, { fine:{value:null}, coarse:{value:null}, texel:{value:new Vector2()}, weight:{value:1} })
  private readonly quad = new FullScreenQuad(this.down)

  override setSize(w: number, h: number) {
    this.half.setSize(Math.max(1,Math.ceil(w/2)),Math.max(1,Math.ceil(h/2)))
    this.quarter.setSize(Math.max(1,Math.ceil(w/4)),Math.max(1,Math.ceil(h/4)))
    this.halo.setSize(this.half.width,this.half.height)
  }

  override render(renderer: WebGLRenderer, write: WebGLRenderTarget, read: WebGLRenderTarget) {
    const downsample = (src: WebGLRenderTarget, dst: WebGLRenderTarget, extract: number) => {
      this.down.uniforms.source.value = src.texture
      this.down.uniforms.texel.value.set(1/src.width,1/src.height)
      this.down.uniforms.extract.value = extract
      renderer.setRenderTarget(dst)
      this.quad.render(renderer)
    }
    const upsample = (fine: Texture, coarse: WebGLRenderTarget, dst: WebGLRenderTarget, weight: number) => {
      this.up.uniforms.fine.value = fine
      this.up.uniforms.coarse.value = coarse.texture
      this.up.uniforms.texel.value.set(1.75/coarse.width,1.75/coarse.height)
      this.up.uniforms.weight.value = weight
      renderer.setRenderTarget(dst)
      this.quad.render(renderer)
    }
    this.quad.material = this.down
    downsample(read,this.half,1)
    downsample(this.half,this.quarter,0)
    this.quad.material = this.up
    upsample(this.half.texture,this.quarter,this.halo,.87)
    upsample(read.texture,this.halo,write,.165)
  }

  override dispose() {
    for (const target of [this.half,this.quarter,this.halo]) target.dispose()
    this.down.dispose()
    this.up.dispose()
    this.quad.dispose()
  }
}

const noiseGLSL = /* glsl */ `
  float hashPixel(vec2 p) {
    vec3 v = fract(vec3(p.xyx)*.1031);
    v += dot(v,v.yzx+33.33);
    return fract((v.x+v.y)*v.z);
  }
  float ditherLSB(vec2 p) { return (hashPixel(p)-hashPixel(p+vec2(47.3,91.1)))/255.0; }
  // Both tiers finish in display space. Keep shadow detail and fade the tint out on bright chrome.
  uniform float climate;
  vec3 printCurve(vec3 c) {
    float l = dot(c,vec3(.2126,.7152,.0722));
    float mid = 4.*l*(1.-l);
    vec3 shadows = mix(vec3(-.026,.012,.036),vec3(-.014,.019,.022),climate);
    vec3 grade = mix(shadows,vec3(.034,.010,-.025),smoothstep(.13,.79,l));
    return c+mid*(grade+.066*(l-.36))+.035*(c-l);
  }`

// Composite after anti-aliasing in display space. The HTML HUD is composited separately by the browser.
const fireVignette = /* glsl */ `
  uniform float fireTunnelIntensity, fireClock;
  vec3 fireLines(vec3 color, vec2 uv) {
    if (fireTunnelIntensity<=0.) return color;
    vec2 p=uv*2.-1.;
    float r=length(p), a=atan(p.y,p.x);
    float spoke=sin(a*79.+.8*sin(a*17.))*.5+.5;
    float narrow=pow(spoke,10.)*(.55+.45*sin(r*13.-fireClock*17.+a*13.));
    float sparks=pow(.5+.5*cos(a*137.+sin(a*27.)),19.);
    float edge=smoothstep(.46,1.24,r)*fireTunnelIntensity;
    vec3 gold=mix(vec3(1.,.27,.047),vec3(1.,.78,.30),narrow);
    return mix(color,gold,clamp(edge*(.19+.62*narrow+.24*sparks),0.,.84));
  }`

// OutputPass has already applied the weather exposure, ACES and sRGB. Grain follows SMAA.
class FilmFinish extends Pass {
  private readonly material = screenMaterial(`
    uniform sampler2D source; uniform float clock;
    varying vec2 vUv;
    ${noiseGLSL}
    ${fireVignette}
    void main() {
      vec3 c = clamp(texture2D(source,vUv).rgb,0.0,1.0);
      float l = dot(c,vec3(.2126,.7152,.0722));
      c = printCurve(c);
      vec2 p = gl_FragCoord.xy + fract(clock*.73)*vec2(619.,397.);
      float grain = (hashPixel(p)-.5)*.012 * smoothstep(.025,.25,l)*(1.0-smoothstep(.73,1.0,l));
      gl_FragColor=vec4(fireLines(c+grain+ditherLSB(gl_FragCoord.xy),vUv),1.0);
    }`, { source:{value:null}, clock:lookdev.uLookTime, climate:lookdev.uClimate, fireClock:lookdev.uLookTime, fireTunnelIntensity:lookdev.fireTunnelIntensity })
  private readonly quad = new FullScreenQuad(this.material)
  override render(renderer: WebGLRenderer, write: WebGLRenderTarget, read: WebGLRenderTarget) {
    this.material.uniforms.source.value = read.texture
    renderer.setRenderTarget(this.renderToScreen ? null : write)
    this.quad.render(renderer)
  }
  override dispose() { this.material.dispose(); this.quad.dispose() }
}

function mobileFinish() {
  const material = screenMaterial(`
    uniform sampler2D source; uniform vec2 invSize;
    varying vec2 vUv;
    ${noiseGLSL}
    ${fireVignette}
    float luma(vec3 c) { return sqrt(max(0.,dot(c,vec3(.299,.587,.114)))); }
    void main() {
      vec3 c=texture2D(source,vUv).rgb;
      float nw=luma(texture2D(source,vUv-invSize).rgb), se=luma(texture2D(source,vUv+invSize).rgb);
      float ne=luma(texture2D(source,vUv+vec2(invSize.x,-invSize.y)).rgb);
      float sw=luma(texture2D(source,vUv+vec2(-invSize.x,invSize.y)).rgb);
      float lo=min(luma(c),min(min(nw,ne),min(sw,se))), hi=max(luma(c),max(max(nw,ne),max(sw,se)));
      if (hi-lo > max(.025,hi*.09)) {
        vec2 dir=vec2(sw+se-nw-ne,nw+sw-ne-se);
        dir=clamp(dir/(min(abs(dir.x),abs(dir.y))+max(.008,(nw+ne+sw+se)*.03125)),-6.0,6.0)*invSize;
        vec3 a=.5*(texture2D(source,vUv-dir/6.0).rgb+texture2D(source,vUv+dir/6.0).rgb);
        vec3 b=.5*a+.25*(texture2D(source,vUv-dir*.5).rgb+texture2D(source,vUv+dir*.5).rgb);
        c=luma(b)<lo || luma(b)>hi ? a : b;
      }
      gl_FragColor=vec4(c,1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb=fireLines(printCurve(gl_FragColor.rgb)+ditherLSB(gl_FragCoord.xy),vUv);
    }`,{source:{value:null},invSize:{value:new Vector2(1,1)},climate:lookdev.uClimate,fireClock:lookdev.uLookTime,fireTunnelIntensity:lookdev.fireTunnelIntensity})
  material.toneMapped = true
  return material
}

export class RenderPipeline {
  readonly renderer: WebGLRenderer
  readonly stats: RenderStats = { drawCalls: 0, triangles: 0, glError: 0 }
  readonly highSupported: boolean
  quality: Quality = 'low'
  debugLayer = 0
  private composer: EffectComposer | null = null
  private lowTarget: WebGLRenderTarget | null = null
  private readonly fxaa = mobileFinish()
  private readonly lowScreen = new FullScreenQuad(this.fxaa)
  private width = 1
  private height = 1
  private dpr = 1
  private frame = 0

  constructor(canvas: HTMLCanvasElement, private readonly scene: Scene, private readonly camera: PerspectiveCamera) {
    this.renderer = new WebGLRenderer({
      canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance',
    })
    this.highSupported = this.renderer.extensions.has('EXT_color_buffer_float')
      || this.renderer.extensions.has('EXT_color_buffer_half_float')
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.toneMapping = ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.1
    this.renderer.shadowMap.type = PCFSoftShadowMap
    this.renderer.info.autoReset = false
    this.camera.layers.enableAll()
  }

  setQuality(requested: Quality) {
    const quality = requested === 'high' && !this.highSupported ? 'low' : requested
    if (this.quality === quality) return

    this.quality = quality
    this.renderer.shadowMap.enabled = quality === 'high'
    if (quality === 'high') {
      this.lowTarget?.dispose()
      this.lowTarget = null
      const target = new WebGLRenderTarget(this.width, this.height, {
        type: HalfFloatType, samples: 0, stencilBuffer: false,
      })
      const composer = new EffectComposer(this.renderer, target)
      composer.addPass(new RenderPass(this.scene, this.camera))
      composer.addPass(new NeonBloom())
      // SMAA's edge detection and blend expect display-encoded color.
      composer.addPass(new OutputPass())
      const smaa = new SMAAPass(this.width, this.height)
      smaa.clear = true
      composer.addPass(smaa)
      composer.addPass(new FilmFinish())
      this.composer = composer
    } else {
      this.disposeComposer()
    }
    this.resize(this.width, this.height, this.dpr)
  }

  get postProcessing() {
    return this.composer !== null && lookdev.uLookStep.value === 8
  }

  resize(width: number, height: number, dpr: number) {
    const nextWidth = Math.max(1, width)
    const nextHeight = Math.max(1, height)
    const nextDpr = Math.min(this.quality === 'high' ? 2 : 1.5, dpr)
    const oldDpr = this.renderer.getPixelRatio()
    this.width = nextWidth
    this.height = nextHeight
    this.dpr = dpr

    if (oldDpr !== nextDpr) this.renderer.setPixelRatio(nextDpr)
    this.renderer.setSize(nextWidth, nextHeight, false)
    if (this.composer) {
      this.composer.setPixelRatio(nextDpr)
      this.composer.setSize(nextWidth, nextHeight)
    }
    if (this.lowTarget) this.sizeMobileTarget()
    this.camera.aspect = nextWidth / nextHeight
    this.camera.updateProjectionMatrix()
  }

  private sizeMobileTarget() {
    const { width,height } = this.renderer.domElement
    this.lowTarget!.setSize(width,height)
    this.fxaa.uniforms.invSize.value.set(1/width,1/height)
  }

  cycleLayer() {
    this.debugLayer = (this.debugLayer + 1) % (RENDER_LAYERS.length + 1)
    if (this.debugLayer) this.camera.layers.set(this.debugLayer - 1)
    else this.camera.layers.enableAll()
    return this.debugLayer ? RENDER_LAYERS[this.debugLayer - 1] : null
  }

  resetLayers() {
    this.debugLayer = 0
    this.camera.layers.enableAll()
  }

  private readonly prepared = new Set<Quality>()

  resetAfterRestore() {
    this.prepared.clear()
    this.stats.glError = 0
  }

  // Match the race pass's linear offscreen target and active lights. This also covers
  // initially hidden rain, spark, smoke and lightning materials before they first fire.
  private prepareRace(target: WebGLRenderTarget) {
    if (this.prepared.has(this.quality)) return
    const previous = this.renderer.getRenderTarget()
    this.renderer.setRenderTarget(target)
    try {
      this.renderer.compile(this.scene, this.camera)
      this.prepared.add(this.quality)
    } finally {
      this.renderer.setRenderTarget(previous)
    }
  }

  draw(dt: number, canPrepareRace: boolean) {
    // Poll after the previous frame has had a chance to finish. An immediate
    // readback after submitting the post passes can stall the whole GPU queue.
    if (this.frame > 0 && this.frame % 60 === 0) this.checkError()
    this.renderer.info.reset()
    const step = lookdev.uLookStep.value
    this.renderer.shadowMap.enabled = this.quality === 'high' && step >= 5
    this.renderer.toneMapping = step === 8 ? ACESFilmicToneMapping : NoToneMapping
    this.renderer.toneMappingExposure = step === 8 ? lookdev.uExposure.value : 1
    if (step < 8) {
      this.renderer.setRenderTarget(null)
      this.renderer.render(this.scene,this.camera)
    } else if (this.composer) {
      if (canPrepareRace) this.prepareRace(this.composer.readBuffer)
      this.composer.render(dt)
    } else {
      if (!this.lowTarget) {
        this.lowTarget = new WebGLRenderTarget(1,1,{ samples:0, stencilBuffer:false })
        this.lowTarget.texture.colorSpace = SRGBColorSpace
        this.sizeMobileTarget()
        this.fxaa.uniforms.source.value = this.lowTarget.texture
      }
      if (canPrepareRace) this.prepareRace(this.lowTarget)
      this.renderer.setRenderTarget(this.lowTarget)
      this.renderer.render(this.scene,this.camera)
      this.renderer.setRenderTarget(null)
      this.lowScreen.render(this.renderer)
    }

    this.stats.drawCalls = this.renderer.info.render.calls
    this.stats.triangles = this.renderer.info.render.triangles
    this.frame += 1
    if (this.frame <= 2) this.checkError()
  }

  checkError() {
    const error = this.renderer.getContext().getError()
    if (error !== 0) this.stats.glError = error
    return this.stats.glError
  }

  private disposeComposer() {
    if (!this.composer) return
    for (const pass of this.composer.passes) pass.dispose()
    this.composer.dispose()
    this.composer = null
  }

  dispose() {
    this.disposeComposer()
    this.lowTarget?.dispose()
    this.fxaa.dispose()
    this.lowScreen.dispose()
    this.renderer.dispose()
  }
}
