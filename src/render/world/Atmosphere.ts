import {
  AdditiveBlending, BackSide, Color, DoubleSide, DataTexture, DataUtils, DirectionalLight,
  EquirectangularReflectionMapping, HalfFloatType, HemisphereLight, InstancedBufferAttribute,
  InstancedBufferGeometry, InstancedMesh, LinearFilter, LinearSRGBColorSpace, Matrix4, Mesh,
  Object3D, PerspectiveCamera, PlaneGeometry, PMREMGenerator, PointLight, RedFormat, RepeatWrapping,
  RGBAFormat, Scene, ShaderMaterial, SphereGeometry, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget,
} from 'three'
import type { SharedTextures } from '../AssetManager'
import { FIRE_RAMP, SEA_LEVEL, WATER_END, WATER_START, sampleTrack, stormPhase, trackAt } from '../../sim/track'
import type { Quality } from '../../sim/types'
import { fixtures, place, type TrackPose } from './geometry'
import { heightFog, lookdev } from './lookdev'
import { asphaltWater, noise } from './materials'

const looks = [
  { zenith: 0x426489, horizon: 0xffad74, cloud: 0x866282, sun: 0xffcf90,
    ambient: 0xc3dbff, ground: 0x625c80, key: 3.48, fill: 1.10, density: .0030, reflection: .88 },
  { zenith: 0x465468, horizon: 0x9aa4ac, cloud: 0x405066, sun: 0xc1d6e5,
    ambient: 0xc3d9e5, ground: 0x56647a, key: 1.82, fill: 1.27, density: .0043, reflection: .82 },
  { zenith: 0x102331, horizon: 0x41616b, cloud: 0x213443, sun: 0x85b9cb,
    ambient: 0x91c6db, ground: 0x415774, key: 1.19, fill: .46, density: .0080, reflection: .99 },
  { zenith: 0x050b1a, horizon: 0x15223e, cloud: 0x111a30, sun: 0xa5bdf7,
    ambient: 0xb1c7f6, ground: 0x4a537b, key: 1.05, fill: .39, density: .0068, reflection: 1.10 },
  { zenith: 0xe1e6ed, horizon: 0xeaeef2, cloud: 0xcad1d8, sun: 0xfff5e5,
    ambient: 0xffffff, ground: 0xe4e6e9, key: 1.25, fill: 2.12, density: 0, reflection: .73 },
  { zenith: 0x24264f, horizon: 0xe79854, cloud: 0x51405f, sun: 0xffbf71,
    ambient: 0xb6c8e5, ground: 0x40384d, key: 2.54, fill: .88, density: .00165, reflection: .72 },
] as const
// Keep the sunset over open water, with the key, water glints and HDR probes on the same bearing.
const directions = [
  [.54,.134,.842], [-.31,.39,.942], [-.31,.54,.942], [-.31,.43,.942], [-.31,.84,.942], [.36,.072,.933],
].map(([x,y,z]) => new Vector3(x,y,z).normalize())

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

function cloudDensity(): DataTexture {
  const width = 256
  const height = 128
  const density = new Float32Array(width * height)
  // Bake periodic fBm once. Adjacent cells share samples, including across the longitude seam.
  for (const [cols, rows, weight] of [[12, 5, .58], [24, 9, .28], [48, 18, .14]]) {
    const lattice = Float32Array.from({ length: cols * (rows + 1) }, (_, i) => {
      const hash = Math.imul(i + cols * 97 + 17, 0x45d9f3b)
      const mixed = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
      return ((mixed ^ (mixed >>> 16)) >>> 0) / 0xffffffff
    })
    for (let y = 0; y < height; y++) {
      const vertical = (y + .5) * rows / height
      const row = Math.floor(vertical)
      const ty = smooth(0, 1, vertical - row)
      for (let x = 0; x < width; x++) {
        const horizontal = (x + .5) * cols / width
        const col = Math.floor(horizontal)
        const next = (col + 1) % cols
        const tx = smooth(0, 1, horizontal - col)
        const low = mix(lattice[row * cols + col], lattice[row * cols + next], tx)
        const high = mix(lattice[(row + 1) * cols + col], lattice[(row + 1) * cols + next], tx)
        density[y * width + x] += mix(low, high, ty) * weight
      }
    }
  }
  const data = Uint8Array.from(density, (value) => Math.round(value * 255))
  const texture = new DataTexture(data, width, height, RedFormat)
  texture.wrapS = RepeatWrapping
  texture.magFilter = texture.minFilter = LinearFilter
  texture.needsUpdate = true
  return texture
}

const skyVertex = /* glsl */ `
  varying vec3 vWorldDirection;
  void main() {
    vWorldDirection = position;
    vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
    gl_Position = clip.xyww;
  }
`

const skyGradient = /* glsl */ `
  vec3 baySky(float altitude, float solar, float sunset) {
    float h = max(0.,altitude);
    float thickness = exp(-h * (3.3+2.8*sunset));
    vec3 radiance = mix(uZenith, uHorizon, thickness);
    float forwardGlow = pow(solar,8.);
    radiance += sunset*thickness*(1.-thickness)*vec3(.44,.052,.24);
    radiance += sunset*uSun*(.28*forwardGlow+.51*pow(solar,92.));
    return radiance;
  }
`

const skyFragment = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uCloud;
  uniform vec3 uSun;
  uniform vec3 uSunDirection;
  uniform sampler2D uCloudDensity, uTurbulence;
  uniform float uRain;
  uniform float uWeather, uRingDusk;
  uniform float uLookStep;
  uniform float uTime;
  uniform float uFlash;
  uniform vec3 uStrikeDirection;
  varying vec3 vWorldDirection;
  ${skyGradient}
  void main() {
    vec3 ray = normalize(vWorldDirection);
    float height = clamp(ray.y + 0.032, 0.0, 1.0);
    vec3 color = mix(uHorizon, uZenith, pow(height, 0.49));
    if (uLookStep < 5.0) {
      gl_FragColor = vec4(color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      return;
    }
    float sundot = clamp(dot(ray,uSunDirection),0.,1.);
    float sunset = (1.-smoothstep(0.,.38,uWeather))*(1.-uRingDusk);
    color = baySky(ray.y,sundot,sunset);
    float lon = atan(ray.z,ray.x)/6.283185307+.5;
    // Compress the cloud layers towards the horizon, with slower drift for the distant bank.
    float altitude = log2(1.+max(0.,ray.y)*4.);
    float bank = texture2D(uCloudDensity,vec2(lon+uTime*.00038,.05+altitude*.53)).r;
    vec2 wind = uTime*vec2(.004,-.0012);
    vec2 cell = vec2(lon*6.,altitude*1.39)+wind+bank*.13;
    vec2 billow = texture2D(uTurbulence,cell).rg;
    float wisps = texture2D(uTurbulence,vec2(lon*19.,altitude*4.6)+wind*2.6+billow*.14).g;
    float mass = .39*bank+.37*billow.g+.24*wisps+.105*uWeather;
    float band = smoothstep(.002,.077,ray.y)*(1.-smoothstep(.55,.97,ray.y));
    float cover = smoothstep(.404,.55,mass)*band;
    float rim = (1.-smoothstep(.44,.545,mass))*(.45+billow.r);
    vec3 cloud = uCloud*(.55+.6*wisps+.45*rim);
    cloud += uHorizon*(.11+.34*rim)*(1.-uWeather);
    cloud += sunset*vec3(1.,.36,.109)*rim*(.28+1.45*pow(sundot,9.));
    cloud += vec3(.044,.083,.144)*(uWeather+.63*uRingDusk)*rim;
    color = mix(color,cloud,cover*.91);
    float sun = smoothstep(.99923,.99949,sundot);
    color += uSun * sunset*(3.8*sun+1.05*pow(sundot,380.))*(1.-.88*cover);
    if (uLookStep >= 6.0) {
      // Two low, hazy headlands, behind the modelled coast. Integer repeats close the longitude seam.
      float coast = texture2D(uCloudDensity,vec2(lon*2.,.36)).r;
      vec2 crag = texture2D(uTurbulence,vec2(lon*11.,.37)).rg;
      float farBank = .011+coast*coast*.147+.033*(crag.g-.4);
      float nearBank = .005+(.14+.86*(1.-coast))*crag.r*.079;
      float distant = 1.-smoothstep(farBank-.004,farBank+.004,ray.y);
      float close = 1.-smoothstep(nearBank-.003,nearBank+.003,ray.y);
      vec3 haze = uHorizon+uSun*(sunset*.22*pow(sundot,24.));
      float night = smoothstep(.66,1.,uWeather);
      color += vec3(.018,.039,.093)*night*exp(-abs(ray.y-.088)*5.)*(.96-.62*cover);
      color = mix(color,haze,(1.-smoothstep(0.,.12,abs(ray.y)))*.29);
      color = mix(color,mix(uCloud,haze,.53),distant*.82);
      color = mix(color,mix(uZenith,haze,.28),close*.76);
      color = mix(color,haze,.28*exp(-abs(ray.y)*48.));
      // Distant harbor lights vary with the shoreline and fade as their spacing becomes sub-pixel.
      float quay = .5+.5*cos(lon*6.283185307*283.);
      float lamps = pow(quay,6.)*smoothstep(.43,.68,crag.r)*(1.-smoothstep(.18,.48,fwidth(lon)*283.));
      vec3 lights = mix(vec3(.21,.074,.024),vec3(.025,.16,.24),smoothstep(.32,.49,crag.g));
      color += night*lights*lamps*exp(-abs(ray.y-.012-.009*crag.g)*249.);
      float shafts = smoothstep(.36,.63,.52*billow.r+.48*wisps)*exp(-abs(ray.y-.07)*4.);
      color = mix(color,uCloud*.61+uHorizon*.39,shafts*uRain*.48);
    }
    float afterglow = exp(-abs(ray.y-.014)*46.) * uRingDusk;
    color += vec3(.31,.071,.009)*afterglow*(.26+1.35*wisps);
    float backlight = pow(max(dot(ray,uStrikeDirection),0.0),34.0) * (.16+.84*cover);
    if (uLookStep >= 7.) color += vec3(.40,.35,.72)*uFlash*backlight*(.40+1.9*bank*wisps);
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const waterVertex = /* glsl */ `
  varying vec3 vWater;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWater = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const waterFragment = /* glsl */ `
  uniform vec3 uZenith, uHorizon, uSun, uSunDirection, uClay;
  uniform float uWeather, uTime, uLookStep, uRain, uFlash, uRingBay, uRingDusk;
  uniform sampler2D uTurbulence;
  uniform vec2 uRingAxis;
  uniform vec3 uSignalPosition[6], uSignalColor[6];
  uniform vec4 uRearLights[8];
  uniform int uRearCount;
  uniform float uChannel;
  varying vec3 vWater;
  ${noise}
  ${heightFog}
  ${skyGradient}
  vec2 wave(vec2 p, vec2 dir, float freq, float speed, float strength, float detail) {
    return dir * cos(dot(p,dir)*freq + uTime*speed) * strength * detail;
  }
  void main() {
    vec2 p = vWater.xz;
    vec3 sight = normalize(cameraPosition - vWater);
    float dist = distance(cameraPosition,vWater);
    float footprint = max(length(dFdx(p)),length(dFdy(p)));
    float fine = 1.0 - smoothstep(.30,2.8,footprint);
    vec2 drift = vec2(uTime*.041,-uTime*.026);
    vec2 warp = p + 9.*vec2(smNoise(p*.037+drift),smNoise(p*.056-drift+8.));
    float swellDetail = (1.-smoothstep(1.1,8.,footprint))*(1.-.78*smoothstep(60.,320.,dist));
    vec2 slope = wave(warp,vec2(.84,.54),.22,1.1,.075,swellDetail)
               + wave(warp,vec2(-.59,.81),.47,-1.47,.059,fine*swellDetail)
               + wave(warp,vec2(.39,.92),1.13,2.01,.032,fine)
               + wave(p,vec2(.96,-.28),2.26,-2.6,.017,fine*fine);
    // Wind chop and cross-ripples stay in world space when the sea mesh follows the car.
    mat2 current = mat2(.64,.77,.77,-.64);
    vec2 chop = texture2D(uTurbulence,warp*vec2(.038,.095)+drift*.32).rg-vec2(.45,.41);
    vec2 ripple = texture2D(uTurbulence,(current*p)*vec2(.107,.65)-drift+chop*.17).rg-vec2(.45,.41);
    float detail = 1.-smoothstep(.065,.56,footprint);
    slope += (.19+.04*uRain)*(chop*swellDetail + (current*ripple.yx)*detail);
    vec3 n = normalize(vec3(-slope.x,1.0,-slope.y));
    vec3 ray = reflect(-sight,n);
    float fresnel = .02 + .98 * pow(1.0-clamp(dot(sight,n),0.0,1.0),5.0);
    float rough = mix(.045,.42,smoothstep(24.0,390.0,dist));
    float sunset = (1.-smoothstep(0.,.38,uWeather))*(1.-uRingDusk);
    float solar = clamp(dot(ray,uSunDirection),0.,1.);
    vec3 sky = baySky(abs(ray.y),solar,sunset);
    vec3 deep = mix(vec3(.005,.037,.062),vec3(.002,.009,.022),max(uRingDusk,uWeather));
    vec3 color = mix(deep,sky,fresnel*mix(.74,.39,uRingDusk));
    vec3 reflectedFire = vec3(0.);
    float sheen = pow(solar,mix(270.,48.,rough));
    color += uSun*sunset*(.54*sheen+1.72*pow(solar,880.));
    if (uLookStep < 2.0) color = uClay;
    else if (uLookStep < 4.0) color = vec3(.025,.145,.18) * (uLookStep >= 3.0 ? .88 + slope.x*1.8 : 1.0);
    else if (uLookStep >= 5.0) {
      vec2 viewXZ=sight.xz/max(length(sight.xz),.001);
      vec2 sideXZ=vec2(-viewXZ.y,viewXZ.x);
      float facet = dot(slope,viewXZ);
      float crest = smoothstep(-.069,.225,ripple.x+.56*ripple.y);
      float glint = smoothstep(.004,.137,facet+.046*chop.y*swellDetail)*(.13+.87*crest);
      color += vec3(.024,.075,.144)*glint*(.37+.54*uWeather+.29*uRain);
      if (uChannel>0. && dist<36.) {
        vec2 mirror = ray.xz/max(.085,ray.y);
        float tail = 0.;
        for (int i=0; i<8; ++i) {
          if (i>=uRearCount) break;
          vec3 lamp = uRearLights[i].xyz-vWater;
          if (lamp.y<.05 || lamp.y>1.75 || dot(lamp,lamp)>36.) continue;
          vec2 delta = lamp.xz-mirror*lamp.y;
          vec2 miss = vec2(dot(delta,sideXZ)*4.7,dot(delta,viewXZ)*.94);
          tail += uRearLights[i].w*(1.-smoothstep(12.,36.,dot(lamp,lamp)))/(1.+dot(miss,miss));
        }
        color += vec3(.245,.011,.008)*uChannel*tail*(.21+.79*crest)*(1.-smoothstep(21.,36.,dist));
      }
      if (uRingBay>.5) {
        float facets=mix(.50,smNoise(warp*vec2(.49,.36)+drift),swellDetail);
        vec2 capillary=vec2(dot(warp,vec2(uRingAxis.y,-uRingAxis.x))*.83,dot(warp,uRingAxis)*1.85);
        facets=mix(facets,smNoise(capillary+drift),.52*(1.-smoothstep(.20,1.1,footprint)));
        glint=smoothstep(.34,.79,facets+dot(slope,viewXZ)*1.9);
      }
      for (int i=0; i<6; ++i) {
        vec3 source = uSignalPosition[i];
        vec2 delta = p + ray.xz * (source.y-vWater.y) / max(.06,ray.y) - source.xz;
        float spread=mix(.35-.28*rough,.022,uRingBay);
        float pulse=1.+uRingBay*.18*sin(uTime*8.+float(i)*2.7+slope.x*14.);
        vec3 signal = uSignalColor[i]*pulse*(.18+.82*fresnel)/(1.0+dot(delta,delta)*spread);
        if (uRingBay<.5) {
          // A reflected beacon breaks across small wave faces along its own line of sight.
          vec2 offset = p-source.xz;
          float along = dot(offset,viewXZ);
          float across = dot(offset,sideXZ)+dot(slope,sideXZ)*min(7.,abs(along)+2.);
          float track = 1./(1.+across*across*4.+along*along*.084);
          float wake = smoothstep(-2.,.4,along)*track*(.032+1.42*glint);
          color += signal*(.28+.56*glint)+uSignalColor[i]*wake;
        }
        reflectedFire += signal * uRingBay;
        if (uRingBay>.5 && i<5) {
          // Trace the reflected ray into the actual plane of each elevated hoop.
          float denom=dot(ray.xz,uRingAxis);
          float travel=dot(source.xz-p,uRingAxis)/(abs(denom)>.015 ? denom : .015);
          vec3 hit=vWater+ray*travel-source;
          float arc=abs(length(vec2(dot(hit.xz,vec2(uRingAxis.y,-uRingAxis.x)),hit.y))-7.6);
          float fire=exp(-arc*.55)*smoothstep(0.,3.,travel);
          // Rough-water glints spread towards the viewer underneath each actual hoop.
          vec2 under=p-source.xz+slope*16.;
          float along=dot(under,viewXZ), across=dot(under,vec2(-viewXZ.y,viewXZ.x));
          float width=7.6+.10*clamp(along,0.,77.);
          float footprintGlow=exp(-across*across/(width*width)-abs(along)*mix(.10,.028,smoothstep(0.,8.,along)));
          reflectedFire+=vec3(2.65,.54,.041)*pulse*(fire*(.34+.62*fresnel)+footprintGlow*(.06+.40*glint));
          // The elevated hoops light off-axis facets on both sides of the approach deck.
          vec2 bayOffset=vec2(max(0.,abs(dot(under,vec2(uRingAxis.y,-uRingAxis.x)))-7.6),dot(under,uRingAxis));
          bayOffset/=max(1.,source.y-vWater.y)*vec2(.93,.83);
          float scatter=exp(-dot(bayOffset,bayOffset))*(.004+.22*glint*glint*glint*glint);
          reflectedFire+=vec3(1.95,.42,.032)*scatter*pulse;
        }
      }
      color += vec3(.026,.054,.091)*uRain*smoothstep(.153,.255,length(slope))*fine*crest;
      color+=vec3(.21,.30,.58)*uFlash*(.12+2.2*pow(max(0.,dot(ray,uStrikeDirection)),22.));
    }
    if (uLookStep >= 6.0) {
      color = bayFog(color,vWater);
      // Blend the open sea into the remote headlands before the camera far plane.
      color = mix(color,mix(uZenith,uHorizon,.64),smoothstep(520.,1080.,dist));
    }
    color += reflectedFire;
    gl_FragColor = vec4(color,1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const rainVertex = /* glsl */ `
  attribute vec4 aDrop;
  uniform float uTime, uAngle, uViewportHeight, uLowRain, uMarineRain, uRainLamp;
  uniform vec3 uRainOrigin;
  uniform vec2 uRainTrack;
  varying float vAlpha, vLight, vHalfLength, vSigma;
  varying vec2 vRainPixel;
  void main() {
    float phase = fract(aDrop.y - uTime * (.91 + aDrop.w * .35));
    float band=mod(float(gl_InstanceID),3.);
    float height = phase*(13.+band*5.);
    float streakLength=(.27+.33*aDrop.w+.086*band)*(1.+.09*uMarineRain);
    vec3 local = vec3(aDrop.x + height*.48, height-(5.+band*2.5), aDrop.z+height*.22);
    vec2 station = uRainTrack + local.xz;
    float lamp = floor(station.y / ${fixtures.lamp.spacing.toFixed(1)} + .5);
    vec2 lampDelta = station - vec2((mod(lamp,2.0)*2.0-1.0)*${(fixtures.lamp.base-fixtures.lamp.inset).toFixed(2)},
      lamp * ${fixtures.lamp.spacing.toFixed(1)});
    mat2 wind = mat2(cos(uAngle),-sin(uAngle),sin(uAngle),cos(uAngle));
    local.xz = wind * local.xz;
    vec4 eye = viewMatrix * vec4(uRainOrigin + local,1.0);
    vec2 drift=wind*vec2(.48,.22);
    vec3 axis=mat3(viewMatrix)*vec3(drift.x,1.,drift.y);
    float metresPerPixel=2.*max(1.,-eye.z)/(projectionMatrix[1][1]*uViewportHeight);
    vec2 projected=(axis.xy+eye.xy*axis.z/max(1.,-eye.z))*streakLength/metresPerPixel;
    float pixels=max(.001,length(projected));
    vec2 tangent=projected/pixels, crossAxis=vec2(tangent.y,-tangent.x);
    vHalfLength=.5*pixels;
    vSigma=clamp(.010/metresPerPixel,.48,.84)+.06*uLowRain+.065*aDrop.w;
    // A padded capsule covers adjacent pixel centres even on a shallow screen diagonal.
    vRainPixel=vec2(position.x*6.*vSigma,position.y*(pixels+6.*vSigma));
    eye.xy+=(crossAxis*vRainPixel.x+tangent*vRainPixel.y)*metresPerPixel;
    gl_Position = projectionMatrix * eye;
    vAlpha = smoothstep(4.2,8.4,-eye.z) * smoothstep(.01,.11,phase) * (1.0-smoothstep(.87,.99,phase)) * (1.0-smoothstep(52.,86.,-eye.z));
    vAlpha *= smoothstep(1.8,4.1,pixels)*(1.+.23*uLowRain)*(1.-.37*uMarineRain)*(.58+.42*aDrop.w);
    vLight = uRainLamp * (.56 + .44*aDrop.w) * exp(-lampDelta.x*lampDelta.x*.028-lampDelta.y*lampDelta.y*.010);
  }
`

const rainFragment = /* glsl */ `
  uniform float uRain, uFlash;
  varying float vAlpha, vLight, vHalfLength, vSigma;
  varying vec2 vRainPixel;
  void main() {
    float end=max(0.,abs(vRainPixel.y)-vHalfLength);
    float d2=(vRainPixel.x*vRainPixel.x+end*end)/(vSigma*vSigma);
    float fade=exp(-.5*d2)*(1.-smoothstep(6.25,9.,d2))*
      mix(.58,1.,1.-smoothstep(0.,max(1.,vHalfLength),abs(vRainPixel.y)));
    vec3 tint = mix(vec3(.24,.39,.60),vec3(.89,.56,.28),vLight);
    gl_FragColor = vec4(tint+vec3(.19,.24,.37)*uFlash, min(.21,fade*vAlpha*uRain*(.17+.10*vLight)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

function rainGeometry(): InstancedBufferGeometry {
  const quad = new PlaneGeometry(1,1)
  const g = new InstancedBufferGeometry()
  g.index = quad.index
  g.attributes = { position: quad.attributes.position, uv: quad.attributes.uv }
  const seeds = new Float32Array(1400*4)
  let seed=0x621bbfa3
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  for (let i=0;i<1400;i++) {
    const band=i%3, reach=[17,37,76][band], start=[1,12,30][band]
    seeds.set([(random()-.5)*reach*1.35,random(),start+random()*(reach-start),random()],i*4)
  }
  g.setAttribute('aDrop',new InstancedBufferAttribute(seeds,4))
  g.instanceCount = 1400
  return g
}

function splashMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: lookdev, transparent: true, depthWrite: false,
    vertexShader: `
      attribute vec2 aWetStation;
      uniform float uLookTime, uRain;
      varying vec2 vMistUv; varying float vAge, vSeed, vOpacity;
      ${noise}
      ${asphaltWater}
      void main() {
        float id = float(gl_InstanceID);
        vSeed=fract(id*.371);
        vAge = fract(uLookTime*(1.8+vSeed) + id*.618);
        vec4 centre = viewMatrix * instanceMatrix[3];
        float diameter=.12+.18*vAge;
        centre.xy += vec2(position.x*diameter,(position.y+.5)*(.07+.11*sin(vAge*3.14159)));
        gl_Position = projectionMatrix*centre;
        vMistUv = uv;
        vOpacity = .47*uRain*sin(vAge*3.14159)*smoothstep(.30,.72,wetAsphalt(aWetStation,1.).x)*
          (1.-smoothstep(15.,39.,-centre.z));
      }
    `,
    fragmentShader: `
      varying vec2 vMistUv; varying float vAge, vSeed, vOpacity;
      void main() {
        float x=vMistUv.x*2.-1., y=vMistUv.y;
        float h=.13+.53*x*x+.09*sin(8.*x+vSeed*6.);
        float filament=exp(-pow(abs(y-h)/.075,2.))*smoothstep(.12,.60,abs(x));
        float lip=.29+.43*y+.10*vSeed;
        float jet=exp(-pow(abs(abs(x)-lip)/.085,2.))*(1.-smoothstep(.39,.82,y));
        vec2 droplet=(vec2(x,y)-vec2(.59-vSeed*1.2,.76+.1*vSeed))*vec2(14.,11.);
        float coverage=(.58*filament+.85*jet+exp(-dot(droplet,droplet)))*
          smoothstep(0.,.09,y)*(1.-smoothstep(.79,.99,abs(x)));
        gl_FragColor=vec4(mix(vec3(.30,.43,.51),vec3(.68,.75,.75),vSeed),vOpacity*coverage);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })
}

// A world-space segment projects to one camera-facing ribbon containing both core and penumbra.
function lightningMesh() {
  const material = new ShaderMaterial({
    uniforms: lookdev, transparent: true, depthWrite: false, blending: AdditiveBlending,
    side: DoubleSide, forceSinglePass: true,
    vertexShader: `
      varying float vAcross;
      void main() {
        vec4 centre = modelViewMatrix * instanceMatrix[3];
        vec3 axis = mat3(modelViewMatrix)*instanceMatrix[1].xyz;
        vec2 perpendicular = normalize(vec2(-axis.y,axis.x));
        centre.xyz += axis*position.y*1.055;
        centre.xy += perpendicular * position.x * length(instanceMatrix[0].xyz) * 6.0;
        vAcross = position.x*6.0;
        gl_Position = projectionMatrix*centre;
      }
    `,
    fragmentShader: `
      uniform float uAerialFlash;
      varying float vAcross;
      void main() {
        float d = abs(vAcross), aa = max(.025,fwidth(vAcross)*.48);
        float core = 1.0-smoothstep(max(0.0,.52-aa),.52+aa,d);
        float glow = exp(-1.25*d*d)*(1.0-smoothstep(2.0,3.0,d));
        vec3 energy = vec3(3.9,4.7,6.1)*core + vec3(.35,.22,1.25)*glow;
        gl_FragColor = vec4(energy,smoothstep(.003,.33,uAerialFlash));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })
  const mesh = new InstancedMesh(new PlaneGeometry(1,1),material,40)
  const up = new Vector3(0,1,0), dummy = new Object3D(), delta = new Vector3()
  const channels: Float32Array[]=[]
  for (let variant=0;variant<4;variant++) {
    const start = new Vector3(0,73+variant*3,0), end = new Vector3(), forks: Vector3[] = []
    mesh.count = 0
    for (const [branch,n] of [15,10,8,7].entries()) {
      if (branch) start.copy(forks[branch-1])
      for (let i=0; i<n; i++) {
        if (!branch && (i===3 || i===6 || i===9)) forks.push(start.clone())
        end.copy(start)
        end.x += (branch ? (branch===2 ? -1 : 1)*(2.3+.32*branch) : .95*Math.sin(variant*2.2+i*.31)) + 2.8*Math.sin(i*(2.47-.13*variant)+branch*9.3+variant*2.9)
        end.y -= branch ? 2.65 : 70/n
        end.z += 2.6*Math.cos(i*2.17+branch*3.81+variant*1.76)
        delta.subVectors(end,start)
        dummy.position.addVectors(start,end).multiplyScalar(.5)
        const width = branch ? .42-.16*i/n : .82-.20*i/n
        dummy.scale.set(width,delta.length(),1)
        dummy.quaternion.setFromUnitVectors(up,delta.normalize())
        dummy.updateMatrix()
        mesh.setMatrixAt(mesh.count++,dummy.matrix)
        start.copy(end)
      }
    }
    channels.push(new Float32Array(mesh.instanceMatrix.array))
  }
  mesh.frustumCulled = false
  mesh.layers.set(5)
  return {mesh,channels}
}

export class Atmosphere {
  private readonly sun = new DirectionalLight()
  private readonly ambient = new HemisphereLight()
  private readonly point = new PointLight(0xff8529, 0, 28)
  private readonly cloudTexture = cloudDensity()
  private readonly temp = new Color()
  private readonly uniforms = {
    ...lookdev, uZenith: lookdev.uUpperSky, uHorizon: lookdev.uSkyline, uCloud: { value: new Color() },
    uSun: lookdev.uSunTint, uSunDirection: lookdev.uSolar, uWeather: lookdev.uClimate,
    uRingBay:{value:0}, uRingDusk:{value:0}, uRingAxis:{value:new Vector2(trackAt(FIRE_RAMP.takeoff).tx,trackAt(FIRE_RAMP.takeoff).tz).normalize()},
    uChannel:{value:0}, uLowRain:{value:0}, uMarineRain:{value:0}, uRainLamp:{value:1}, uTurbulence:{value:null as SharedTextures['turbulence']|null},
    uCloudDensity: { value: this.cloudTexture }, uTime: lookdev.uLookTime, uFlash: lookdev.uAerialFlash,
    uSignalPosition: { value: Array.from({ length: 6 }, () => new Vector3()) },
    uSignalColor: { value: Array.from({ length: 6 }, () => new Color(0)) },
    uRainOrigin: { value: new Vector3() }, uAngle: { value: 0 }, uRainTrack: { value: new Vector2() },
  }
  private readonly sky = new Mesh(new SphereGeometry(500,20,12),new ShaderMaterial({
    uniforms: this.uniforms, vertexShader: skyVertex, fragmentShader: skyFragment, side: BackSide, depthWrite: false,
  }))
  private readonly water = new Mesh(new PlaneGeometry(2600,2600),new ShaderMaterial({
    uniforms: this.uniforms, vertexShader: waterVertex, fragmentShader: waterFragment,
  }))
  private readonly rain = new Mesh(rainGeometry(),new ShaderMaterial({
    uniforms: this.uniforms, vertexShader: rainVertex, fragmentShader: rainFragment,
    transparent: true, depthWrite: false, blending: AdditiveBlending,
  }))
  private readonly splashes: InstancedMesh<PlaneGeometry,ShaderMaterial>
  private readonly lightning = lightningMesh()
  private readonly bolt = this.lightning.mesh
  private lastStation = -Infinity
  private readonly reflections: WebGLRenderTarget[] = []
  private readonly right = new Vector3()
  private readonly up = new Vector3()
  private readonly pointOnRoad = new Vector3()
  private readonly strikeCentre = new Vector3()
  private readonly splashMatrix = new Matrix4()
  private readonly sample = trackAt(0)
  private splashBucket = Infinity
  private strikeKey = -1

  constructor(private readonly scene: Scene, parent: Object3D, maps: SharedTextures, renderer?: WebGLRenderer) {
    this.uniforms.uTurbulence.value=maps.turbulence
    const splashQuad=new PlaneGeometry(1,1)
    splashQuad.setAttribute('aWetStation',new InstancedBufferAttribute(new Float32Array(180*2),2))
    this.splashes=new InstancedMesh(splashQuad,splashMaterial(),180)
    for (const light of [this.sun,this.ambient,this.point]) light.layers.enableAll()
    Object.assign(this.sun.shadow.camera, { left:-24, right:24, bottom:-24, top:24, near:.5, far:138 })
    this.sun.shadow.camera.updateProjectionMatrix()
    this.sun.shadow.mapSize.set(1024,1024)
    this.sun.shadow.normalBias = .033
    this.sun.shadow.bias = -.00035
    parent.add(this.sun,this.sun.target,this.ambient,this.point,this.sky,this.water,this.rain,this.splashes,this.bolt)
    for (const obj of [this.sky,this.water,this.rain,this.splashes]) obj.frustumCulled = false
    // Fill only exposed depth after opaque vehicles, deck and scenery. Transparent rain follows these.
    this.water.renderOrder = 90
    this.sky.renderOrder = 100
    this.water.rotation.x = -Math.PI*.5
    this.water.position.y = SEA_LEVEL
    this.rain.layers.set(5)
    this.splashes.layers.set(5)
    this.rain.renderOrder = 6
    if (renderer && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'))) {
      const generator = new PMREMGenerator(renderer)
      for (let i=0;i<looks.length;i++) {
        const texture = this.makeProbe(i)
        this.reflections.push(generator.fromEquirectangular(texture))
        texture.dispose()
      }
      generator.dispose()
    }
  }

  private makeProbe(index: number): DataTexture {
    const look = looks[index]
    const width = 256, height = 128
    const data = new Uint16Array(width*height*4)
    const zenith = new Color(look.zenith), horizon = new Color(look.horizon), warm = new Color(look.sun)
    const cloud = new Color(look.cloud)
    const sunset = index === 0 || index === 5
    const blue = new Color(0x67dfff), pink = new Color(0xff4ab2), amber = new Color(0xffc179)
    const color = new Color(), addition = new Color(), dir = directions[index]
    for (let row=0;row<height;row++) {
      const lat = ((row+.5)/height-.5)*Math.PI
      const y = Math.sin(lat), radius = Math.cos(lat)
      for (let col=0;col<width;col++) {
        const u = (col+.5)/width, az = (u-.5)*Math.PI*2
        const dot = radius*Math.cos(az)*dir.x + y*dir.y + radius*Math.sin(az)*dir.z
        const haze = Math.exp(-Math.max(0,y)*(sunset ? 6.1 : 3.3))
        color.copy(zenith).lerp(horizon,haze).multiplyScalar(y<-.04 ? .14 : .81)
        if (index !== 4 && y>0) {
          const mass = .5+.22*Math.sin(az*7+y*12)+.14*Math.sin(az*17-y*36)
          color.lerp(cloud,smooth(.39,.76,mass)*smooth(.02,.25,y)*.5)
        }
        color.add(addition.copy(warm).multiplyScalar(4.5*smooth(.9981,.9997,dot) + .34*Math.pow(Math.max(0,dot),24)))
        if (index !== 4 && y>-.075 && y<.48) {
          // Uneven waterfront rooflines and thin practicals read as broken ribbons on the bodywork.
          const block = Math.floor(u*29)
          const roof = .17+.10*Math.sin(block*3.1)+.083*Math.cos(block*1.4)
          const across = (u*29)%1
          if (across<.79 && y<roof && dot<.967) {
            color.multiplyScalar(.36)
            const light = index === 5 ? amber : block%3 === 1 ? blue : block%3 === 2 ? pink : amber
            if (y>0 && (roof-y<.031 || across<.15)) color.add(addition.copy(light).multiplyScalar(2.95))
            else if (y>0 && row%3===0 && col%3!==0) color.add(addition.copy(amber).multiplyScalar(.74))
            else if (y<0) color.add(addition.copy(light).multiplyScalar(.25))
          }
        }
        const offset = (row*width+col)*4
        data[offset] = DataUtils.toHalfFloat(color.r)
        data[offset+1] = DataUtils.toHalfFloat(color.g)
        data[offset+2] = DataUtils.toHalfFloat(color.b)
        data[offset+3] = 0x3c00
      }
    }
    const texture = new DataTexture(data,width,height,RGBAFormat,HalfFloatType)
    texture.mapping = EquirectangularReflectionMapping
    texture.magFilter = texture.minFilter = LinearFilter
    texture.colorSpace = LinearSRGBColorSpace
    texture.needsUpdate = true
    return texture
  }

  ringReflections(enabled: boolean): void { this.uniforms.uRingBay.value=enabled ? 1 : 0 }

  reflect(slot: number, source: Vector3, color: number, intensity: number): void {
    this.uniforms.uSignalPosition.value[slot].copy(source)
    this.uniforms.uSignalColor.value[slot].set(color).multiplyScalar(intensity)
  }

  accent(at: Vector3, color: number, intensity: number): void {
    this.point.position.copy(at)
    this.point.color.set(color)
    this.point.visible = lookdev.uLookStep.value >= 5
    this.point.intensity = intensity
  }

  get raining() {
    return this.rain.visible
  }

  get drops() { return this.rain.visible ? this.rain.geometry.instanceCount : 0 }
  get impacts() { return this.splashes.visible ? this.splashes.count : 0 }
  get lightningSegments() { return this.bolt.visible ? this.bolt.count : 0 }

  lightningProjection(camera: PerspectiveCamera) {
    if (!this.bolt.visible) return []
    const matrix = new Matrix4(), point = new Vector3()
    return Array.from({length:this.bolt.count},(_,i)=>{
      this.bolt.getMatrixAt(i,matrix)
      const at = (end: number) => {
        point.set(0,end,0).applyMatrix4(matrix).applyMatrix4(this.bolt.matrixWorld).project(camera)
        return [.5+.5*point.x,.5-.5*point.y]
      }
      return [...at(-.5),...at(.5)]
    })
  }

  private updateSplashes(s: number): void {
    const bucket = Math.floor(s/3)*3
    if (this.splashBucket === bucket) return
    this.splashBucket = bucket
    const stations=this.splashes.geometry.getAttribute('aWetStation')
    let count = 0
    for (let i=0;i<this.splashes.instanceMatrix.count;i++) {
      const station = bucket - 7 + (i*83%181)/181*49
      const pose = sampleTrack(station,this.sample)
      if (pose.surface !== 'land' || pose.gap) continue
      const lane = ((i*59%191)/191-.5)*12
      place(pose,lane,.026,0,this.pointOnRoad)
      stations.setXY(count,lane,station)
      this.splashMatrix.makeTranslation(this.pointOnRoad.x,this.pointOnRoad.y,this.pointOnRoad.z)
      this.splashes.setMatrixAt(count++,this.splashMatrix)
    }
    this.splashes.count = count
    this.splashes.instanceMatrix.needsUpdate = true
    stations.needsUpdate = true
  }

  update(pose: TrackPose, s: number, time: number, quality: Quality, flash: number, sheltered: boolean,
    eye: Vector3, environmentScale = 1, raceTime = 0): void {
    const step = lookdev.uLookStep.value
    // End the bay -> overcast dissolve before beginning overcast -> storm, including the second probe.
    const climate = smooth(2075,2360,s) + smooth(2360,2480,s) + smooth(3820,4040,s)
    const bay = s>670 && s<2360 && step>=5
    const index = step < 5 ? 4 : bay ? (s<800 ? 0 : 5) : Math.floor(climate)
    const next = step < 5 ? 4 : bay ? (s<800 ? 5 : 1) : Math.min(3,index+1)
    const t = step < 5 ? 0 : bay ? (s<800 ? smooth(670,800,s) : climate) : climate-index
    const a = looks[index], b = looks[next]
    lookdev.uLookTime.value = time
    lookdev.uClimate.value = climate/3
    lookdev.uExposure.value = 1.04 + .16*climate/3
    lookdev.uRain.value = step >= 7 && !sheltered ? smooth(2420,2480,s) : 0
    flash = step>=7 && !sheltered ? flash : 0
    this.uniforms.uFlash.value = flash
    this.interpolate(this.uniforms.uZenith.value,a.zenith,b.zenith,t)
    this.interpolate(lookdev.uSkyline.value,a.horizon,b.horizon,t)
    this.interpolate(this.uniforms.uCloud.value,a.cloud,b.cloud,t)
    const ringDusk = step>=5 && !sheltered ? smooth(FIRE_RAMP.start-160,FIRE_RAMP.start,s) *
      (1-smooth(FIRE_RAMP.landing+18,FIRE_RAMP.landing+190,s)) : 0
    this.uniforms.uRingDusk.value = ringDusk
    this.uniforms.uZenith.value.lerp(this.temp.set(0x151a37),ringDusk)
    lookdev.uSkyline.value.lerp(this.temp.set(0x414260),ringDusk)
    this.uniforms.uCloud.value.lerp(this.temp.set(0x313149),ringDusk)
    this.interpolate(lookdev.uSunTint.value,a.sun,b.sun,t)
    lookdev.uSolar.value.copy(directions[index]).lerp(directions[next],t).normalize()
    lookdev.uMist.value = step >= 6 ? mix(a.density,b.density,t)*(1-.78*ringDusk) : 0
    this.sun.color.copy(lookdev.uSunTint.value).lerp(this.temp.set(0xd8e5ff),flash)
    this.sun.intensity = mix(a.key,b.key,t) + flash*.60
    this.interpolate(this.ambient.color,a.ambient,b.ambient,t)
    this.interpolate(this.ambient.groundColor,a.ground,b.ground,t)
    this.ambient.intensity = mix(a.fill,b.fill,t) + flash*.13
    // Quantize in the two shadow-camera axes. Snapping world X/Z alone would crawl on a sloping deck.
    const target = this.sun.target.position, direction = lookdev.uSolar.value
    place(pose,0,1.2,sheltered ? 0 : 9,target)
    this.right.set(direction.z,0,-direction.x).normalize()
    this.up.crossVectors(direction,this.right)
    const texel = 48/1024
    for (const axis of [this.right,this.up]) {
      const p = target.dot(axis)
      target.addScaledVector(axis,Math.round(p/texel)*texel-p)
    }
    this.sun.position.copy(target).addScaledVector(direction,65)
    this.sun.castShadow = quality === 'high' && step >= 5
    this.water.position.x = pose.x
    this.water.position.z = pose.z
    this.rain.visible = lookdev.uRain.value > 0
    this.rain.geometry.instanceCount = quality === 'high' ? 1400 : 360
    this.uniforms.uLowRain.value = quality === 'low' ? 1 : 0
    this.uniforms.uChannel.value = smooth(WATER_START-10,WATER_START,s)*(1-smooth(WATER_END-12,WATER_END,s))
    this.uniforms.uMarineRain.value = smooth(3830,4010,s)
    this.uniforms.uRainOrigin.value.copy(eye)
    this.uniforms.uAngle.value = pose.yaw
    const dx = eye.x-pose.x, dz = eye.z-pose.z, sin = Math.sin(pose.yaw), cos = Math.cos(pose.yaw)
    this.uniforms.uRainTrack.value.set(dx*cos-dz*sin, s+dx*sin+dz*cos)
    const underCar = sampleTrack(s,this.sample)
    this.uniforms.uRainLamp.value = underCar.surface === 'land' ? 1 : 0
    this.splashes.visible = this.rain.visible && quality === 'high' && underCar.surface === 'land' && !underCar.gap
    if (this.splashes.visible) this.updateSplashes(s)
    this.bolt.visible = step >= 7 && !sheltered && s>=2480 && flash>0
    if (Math.abs(s-this.lastStation)>35) this.strikeKey=-1
    this.lastStation=s
    if (this.bolt.visible) {
      // Both pulses of a thunder cue illuminate the same world-space channel.
      const strike = Math.round((raceTime-stormPhase(s,raceTime))*100)
      if (strike !== this.strikeKey) {
        this.strikeKey = strike
        const variant=Math.floor((raceTime+1.13)/9.54)%4
        this.bolt.instanceMatrix.array.set(this.lightning.channels[variant])
        this.bolt.instanceMatrix.needsUpdate=true
        const side = Math.sin(strike*.47) > 0 ? -1 : 1
        place(pose,side*(38+4*Math.abs(Math.sin(strike*.13))),0,131+9*Math.cos(strike*.11),this.bolt.position)
        this.bolt.position.y = 0
        this.bolt.rotation.y = pose.yaw + side*.12
      }
      this.strikeCentre.copy(this.bolt.position)
      this.strikeCentre.y = 53
      lookdev.uStrikeDirection.value.subVectors(this.strikeCentre,eye).normalize()
    } else if (s < 2480 || sheltered || step < 7) this.strikeKey = -1
    if (this.reflections.length) {
      this.scene.environment = step >= 4 ? this.reflections[index].texture : null
      lookdev.uNextProbe.value = this.reflections[next].texture
      lookdev.uProbeMix.value = t
      this.scene.environmentIntensity = mix(a.reflection,b.reflection,t)*environmentScale
    }
  }

  private interpolate(target: Color, from: number, to: number, amount: number): Color {
    return target.set(from).lerp(this.temp.set(to), amount)
  }

  dispose(): void {
    lookdev.uNextProbe.value = null
    this.cloudTexture.dispose()
    if (this.reflections.length) this.scene.environment = null
    for (const target of this.reflections) target.dispose()
    this.sun.shadow.dispose()
  }
}
