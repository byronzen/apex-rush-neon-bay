import { MeshStandardMaterial } from 'three'
import type { SharedTextures } from '../AssetManager'
import { COASTER, TRACK_HALF_WIDTH } from '../../sim/track'
import { fixtures } from './geometry'
import { heightNormal, lookdev, stageMaterial } from './lookdev'

export const noise = /* glsl */ `
  float lattice(ivec2 p) {
    uint bits = uint(p.x) * 1597334677u ^ uint(p.y) * 3812015801u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    return float((bits ^ (bits >> 13u)) >> 8u) / 16777216.0;
  }
  float smNoise(vec2 p) {
    ivec2 cell = ivec2(floor(p));
    vec2 f = fract(p);
    f = f*f*f*(f*(f*6.0-15.0)+10.0);
    return mix(mix(lattice(cell),lattice(cell+ivec2(1,0)),f.x),
               mix(lattice(cell+ivec2(0,1)),lattice(cell+ivec2(1,1)),f.x),f.y);
  }
`

// Shared by the road surface and by the drop impacts, in track metres.
export const asphaltWater = /* glsl */ `
  vec2 wetAsphalt(vec2 m, float grainFilter) {
    vec2 p = m * vec2(.34,.19);
    float wash = smNoise(p*.73);
    vec2 flow = p + vec2(wash, smNoise(p*.61+3.4))*.82;
    float rainfall = smoothstep(2170.,2480.,m.y);
    float bed = mix(.56,.49,rainfall)*smNoise(flow) + mix(.27,.24,rainfall)*smNoise(flow*2.31+4.2)
              + mix(.17,.27,rainfall)*smNoise(m*vec2(1.75,mix(1.16,.86,rainfall))+flow*(.63*rainfall));
    // Fine lateral fractures remain resolvable at grazing angles when longitudinal detail minifies.
    bed += grainFilter*(mix(.18,.21,rainfall)*(smNoise(m*mix(vec2(4.7),vec2(4.1,1.8),rainfall))-.5)+
                        mix(.095,.12,rainfall)*(smNoise(m*mix(vec2(12.6),vec2(9.3,4.8),rainfall)+7.3)-.5));
    float shore = mix(.72,.54,rainfall);
    // The elevated steel ride and its approach drain into the bay.
    float retention = 1.-smoothstep(684.,800.,m.y)*(1.-smoothstep(2130.,2290.,m.y));
    float damp = smoothstep(shore-.30,shore+.08,bed)*retention;
    float water = smoothstep(shore-mix(.075,.04,rainfall),shore+mix(.19,.16,rainfall),bed)*retention;
    return vec2(damp,water);
  }
`

export function makeRoadMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: .78, metalness: .04,
    polygonOffset: true, polygonOffsetFactor: .4 })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lookdev)
    shader.vertexShader = 'attribute vec3 aDeckAxis, aDeckSide; varying vec3 vDeckAxis, vDeckSide; varying vec2 vDeck;\n'
      + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvDeck = uv; vDeckAxis = aDeckAxis; vDeckSide = aDeckSide;')
    shader.fragmentShader = /* glsl */ `
      varying vec2 vDeck;
      varying vec3 vDeckAxis, vDeckSide;
      uniform vec3 uUpperSky, uGateColors[4];
      uniform vec4 uGates[4];
      uniform int uGateCount;
      uniform float uLookTime;
      uniform vec4 uHeadAxes[4], uFirePools[4];
      uniform int uHeadCount, uFireCount;
      uniform vec4 uRearLights[8];
      uniform int uRearCount;
      ${noise}
      ${asphaltWater}
      const mat2 grainA = mat2(.866,.5,-.5,.866);
      const mat2 grainB = mat2(.514,-.858,.858,.514);
      // Differentiate the aggregate analytically. Screen-space derivatives of the height
      // would quantize the highlight on wet asphalt into 2x2 blocks.
      vec2 stoneSlope(vec2 p) {
        ivec2 i = ivec2(floor(p));
        vec2 f = fract(p), t = f*f*(3.-2.*f);
        vec2 lo = vec2(lattice(i),lattice(i+ivec2(1,0)));
        vec2 hi = vec2(lattice(i+ivec2(0,1)),lattice(i+ivec2(1,1)));
        return 6.*f*(1.-f)*vec2(mix(lo.y-lo.x,hi.y-hi.x,t.y),mix(hi.x-lo.x,hi.y-lo.y,t.x));
      }
      float narrowLine(float coord, float width) {
        float footprint = max(fwidth(coord), .0001);
        float d = abs(fract(coord + .5) - .5);
        return (1.0 - smoothstep(width, width + footprint, d)) * (1.0 - smoothstep(.20, .55, footprint));
      }
      vec2 rainRing(vec2 p, vec2 offset, float time, float footprint) {
        vec2 cell = floor(p + offset);
        float seed = fract(sin(dot(mod(cell, 991.0), vec2(31.7, 79.1))) * 5693.7);
        vec2 local = fract(p + offset) - (.34 + .32 * vec2(seed, fract(seed * 19.47)));
        float radius = length(local);
        float age = fract(time + seed);
        float front = .055+.32*age;
        float width = sqrt(.017*.017+.18*footprint*footprint);
        vec2 d = (radius-front+vec2(0.,.079))/width;
        vec2 slopes = -d*exp(-d*d)*(.036/width);
        float wave = slopes.x+.64*slopes.y*smoothstep(.08,.19,front);
        return local/max(.001,radius)*wave*sin(age*3.14159)*(1.-smoothstep(.12,.32,footprint));
      }
      ${shader.fragmentShader}`
      .replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        float s = vDeck.y, lane = vDeck.x * ${TRACK_HALF_WIDTH};
        vec2 metres = vec2(lane, s);
        float shoulder = smoothstep(.78, 1.01, abs(vDeck.x));
        float sidewall = smoothstep(1.0, 1.12, abs(vDeck.x));
        float moisture = .28 + .27 * smoothstep(1690., 1920., s) + .40 * smoothstep(2190., 2480., s);
        float stormSurface = smoothstep(2170.,2480.,s);
        float grains = .5, wash = .5, puddle = 0.0, damp = 0.0;
        float dist = length(vViewPosition);
        vec2 detailSlope = vec2(0.0);
        vec2 rings = vec2(0.0);
        vec3 reflectedBay = vec3(0.0), localLight = vec3(0.0);
        vec3 asphalt = mix(vec3(.083,.092,.106),vec3(.028,.035,.048),
          uLookStep >= 5.0 ? smoothstep(.12,.63,moisture) : 0.0);
        bool coaster = s >= ${COASTER.first}. && s < ${COASTER.takeoff}.;
        if (coaster) asphalt = mix(vec3(.033,.046,.058),vec3(.072,.078,.084),shoulder);
        vec2 trackWear = abs(fract((lane + vec2(.73,-.73)) / 3.8 + .5) - .5);
        float rut = 1.0 - smoothstep(.025,.097,min(trackWear.x,trackWear.y));
        float panel = 0., seam = 0., ballast = 0.;
        if (uLookStep >= 3.0) {
          float footprint = max(fwidth(lane), fwidth(s));
          float filterNear = 1.-smoothstep(.012,.082,footprint);
          float filterMid = 1.-smoothstep(.04,.21,footprint);
          grains += (smNoise(grainA*metres*6.2)-.5)*filterMid;
          float fine = (smNoise(grainB*metres*19.)-.5)*filterNear;
          if (filterMid>0.) {
            detailSlope = transpose(grainA)*stoneSlope(grainA*metres*6.2)*(.055*filterMid)
                        + transpose(grainB)*stoneSlope(grainB*metres*19.)*(.081*filterNear);
          }
          wash = smNoise(metres * vec2(.54,.12));
          float joint = narrowLine(s / 16.0, .00095);
          float split = narrowLine((lane + 1.8 * smNoise(vec2(s*.38,2.7))) * .32, .003) * smoothstep(.47,.72,wash);
          rut *= .58+.42*smNoise(vec2(lane*8.,s*.28));
          asphalt *= max(.26,.54+.68*grains+.55*fine+.35*wash-.24*rut-.32*joint-.33*split);
          asphalt = mix(asphalt, vec3(.043,.052,.069)*(.72+wash),shoulder*.45);
          if (coaster) {
            // Track-space steel plates, expansion joints and anodized strips follow the roll.
            float u = abs(lane);
            float metalBand = 1.-smoothstep(.15,.24+fwidth(lane),abs(u-5.85));
            float gap = narrowLine(s/5.,.009);
            float tread = narrowLine((s+.75*u)/.52,.15);
            seam = max(gap,narrowLine(lane/2.95,.013));
            panel = smoothstep(4.9,5.2,u);
            ballast = metalBand*(1.-smoothstep(.19,.30,abs(fract(s/8.)-.5)));
            asphalt = mix(vec3(.059,.078,.105),vec3(.14,.21,.26),panel);
            asphalt *= (.74+.35*grains+.24*wash-.48*seam-.17*rut-.31*panel*tread);
            asphalt += vec3(.09,.16,.20)*metalBand;
            detailSlope *= .32;
          }
        }
        if (uLookStep >= 4.0) {
          float footprint = max(fwidth(lane),fwidth(s));
          float shoreFootprint=max(fwidth(lane),fwidth(s)*.40);
          float grainFilter=mix(1.-smoothstep(.025,.19,footprint),1.-smoothstep(.048,.31,shoreFootprint),stormSurface);
          vec2 coverage = wetAsphalt(metres,grainFilter)*(1.-sidewall);
          damp = coverage.x;
          puddle = coverage.y;
          asphalt *= mix(1.,mix(.74,.45,stormSurface),damp)*mix(1.,mix(.62,.72,stormSurface),puddle);
          float ringFootprint = footprint*.93;
          if (uLookStep >= 7.0 && uRain > 0.0 && puddle > .35 && dist < 48.0) {
            vec2 p = grainA*metres*.93;
            vec2 r0 = rainRing(p,vec2(.13,.71),uLookTime*1.58,ringFootprint);
            vec2 r1 = rainRing(grainB*p*.89,vec2(4.4,.32),uLookTime*1.37+.33,ringFootprint*.89);
            rings = transpose(grainA)*(r0+transpose(grainB)*r1) *
                    (.088*uRain*smoothstep(.35,.68,puddle)*(1.0-smoothstep(19.0,48.0,dist)));
          }
          bool lanternBridge = s >= ${COASTER.landing}. && s < 2460.;
          float practical = s >= ${COASTER.entry}. && s < ${COASTER.landing}. ? 0. : 1.;
          float spacing = lanternBridge ? 24. : ${fixtures.lamp.spacing.toFixed(1)};
          float origin = lanternBridge ? ${COASTER.landing+4}. : 0.;
          float lampLane = lanternBridge ? ${(TRACK_HALF_WIDTH+.75-2.12).toFixed(2)} : ${(fixtures.lamp.base-fixtures.lamp.inset).toFixed(2)};
          float station = floor((s-origin)/spacing+.5);
          float side = lanternBridge ? (lane<0. ? -1. : 1.) : mod(station,2.)*2.-1.;
          float lx = lane - side*lampLane, lz = s-origin-station*spacing;
          vec2 forward = vDeckAxis.xz/max(.001,length(vDeckAxis.xz)), right = vDeckSide.xz;
          vec3 waterNormal = normalize(cross(vDeckAxis,vDeckSide));
          vec2 wobble = (wash-.5)*vec2(.028,.019) - rings + detailSlope*mix(.24,.064,puddle);
          waterNormal.xz += right*wobble.x + forward*wobble.y;
          waterNormal = normalize(waterNormal);
          vec3 eye = normalize(cameraPosition - vLookWorld);
          vec3 ray = reflect(-eye,waterNormal);
          float grazing = .025 + .975 * pow(clamp(1.0-abs(dot(eye,waterNormal)),0.,1.),5.);
          vec2 reflectionSlope = ray.xz / max(.075, dot(ray,waterNormal));
          vec2 mirrorDeck = metres+vec2(dot(reflectionSlope,right),dot(reflectionSlope,forward))*(lanternBridge ? 5.18 : ${fixtures.lamp.height});
          float mirrorStation = floor((mirrorDeck.y-origin)/spacing+.5);
          float mirrorSide = lanternBridge ? (mirrorDeck.x<0. ? -1. : 1.) : mod(mirrorStation,2.)*2.-1.;
          vec2 lampDelta = mirrorDeck-vec2(mirrorSide*lampLane,origin+mirrorStation*spacing);
          float lightImage = practical*exp(-abs(lampDelta.x)*1.50 - abs(lampDelta.y)*.29);
          float edgeImage = smoothstep(4.9,7.15,abs(lane))*exp(-abs(abs(lane+clamp(dot(reflectionSlope,right),-1.5,1.5)*.48)-7.7)*2.2);
          vec3 skyImage = mix(uSkyline,uUpperSky,pow(max(ray.y,0.0),.52));
          float silhouette = smoothstep(-.018,.15,ray.y+.055*(wash-.5));
          vec3 skyMirror = skyImage * mix(.12,1.,silhouette);
          float film = clamp(.17*damp+.82*puddle+.13*stormSurface,0.,1.);
          if (uLookStep < 5.) {
            // Neutral overcast is a large light source. Its grazing reflection is lost on the rough dry road.
            float sideRay=dot(ray.xz,right);
            float flight=(16.5-sign(sideRay)*lane)/max(.001,abs(sideRay));
            float height=flight*dot(ray,waterNormal);
            float yard=abs(mod(s+flight*dot(ray.xz,forward)-2500.+28.5,57.)-28.5);
            float roof=(1.-smoothstep(9.,17.,yard))*(1.-smoothstep(8.,17.,height));
            reflectedBay = skyMirror*(1.-.74*roof)*(.045+1.28*grazing)*film;
          } else {
            reflectedBay = skyMirror*mix(vec3(.64),vec3(.56,.78,.98),stormSurface)*(.062+.9*grazing)*film;
          }
          if (uLookStep >= 5.0) {
            vec3 ribbon = lanternBridge ? vec3(.94,.42,.08) : mix(vec3(.05,.44,.54),vec3(.31,.075,.09),smoothstep(-3.0,3.0,lane));
            reflectedBay += (uSunTint*.63*pow(max(dot(ray,uSolar),0.0),86.0) +
              vec3(1.45,.83,.39)*lightImage + ribbon*edgeImage*1.4) * film * (.14+grazing);
            localLight = vec3(1.05,.63,.28) * exp(-lx*lx*.24 - lz*lz*.075)*.70*practical;
            for (int i=0; i<4; ++i) {
              if (i >= uGateCount) break;
              vec4 gate = uGates[i];
              vec2 delta = vLookWorld.xz - gate.xz;
              localLight += uGateColors[i] * exp(-dot(delta,delta)*gate.w);
              vec2 image = delta + reflectionSlope * (gate.y-vLookWorld.y);
              reflectedBay += uGateColors[i]*film*(.10+grazing)/(1.0+dot(image,image)*.44);
            }
            for (int i=0; i<4; ++i) {
              if (i >= uHeadCount) break;
              vec4 axis = uHeadAxes[i];
              vec2 delta = vLookWorld.xz - axis.xy;
              float ahead = dot(delta,axis.zw), across = abs(dot(delta,vec2(axis.w,-axis.z)));
              float beam = smoothstep(-.1,1.4,ahead) * (1.0 - smoothstep(9.0,29.0,ahead));
              float w = max(.4, .35 + ahead*.13);
              beam *= 1.0 - smoothstep(w*.3,w+1.1,abs(across-.72));
              localLight += vec3(.62,.82,1.02) * beam;
              // A headlight illuminates a large cone, but its mirror image is only the two lenses.
              vec2 lens=delta+reflectionSlope*.62;
              float lensSide=abs(dot(lens,vec2(axis.w,-axis.z)));
              float lensImage=exp(-2.4*abs(lensSide-.72)-.52*abs(dot(lens,axis.zw)));
              reflectedBay += vec3(.38,.58,.78)*beam*puddle*grazing*mix(1.,lensImage,stormSurface);
            }
            // Intersect the reflected viewing ray with each lamp's plane. A rain film
            // broadens the image along the road. Suppress ghosts from other bridge decks.
            if (film>.025 && !coaster && dist<56.) {
              float streak = 0.;
              vec3 mirror = ray / max(.085,dot(ray,waterNormal));
              for (int i=0; i<8; ++i) {
                if (i>=uRearCount) break;
                vec3 source = uRearLights[i].xyz-vLookWorld;
                float h = dot(source,waterNormal);
                if (h<.04 || h>1.75 || dot(source,source)>144.) continue;
                vec3 delta = mirror*h-source;
                vec2 d = vec2(dot(delta,vDeckSide),dot(delta,vDeckAxis));
                d *= mix(vec2(3.7,.62),vec2(5.1,1.22),puddle);
                streak += uRearLights[i].w / (1.+dot(d,d)*1.38);
              }
              reflectedBay += vec3(.79,.033,.022)*streak*film*(.26+grazing)*(1.-smoothstep(34.,56.,dist));
            }
            for (int i=0; i<4; ++i) {
              if (i >= uFireCount) break;
              vec4 source = uFirePools[i];
              vec3 delta = source.xyz - vLookWorld;
              float fire = source.w / (4.0 + dot(delta,delta));
              localLight += vec3(1.2,.27,.045) * fire;
              vec2 image = vLookWorld.xz + reflectionSlope * delta.y - source.xz;
              reflectedBay += puddle * grazing * vec3(1.02,.21,.035) * source.w / (4.0 + dot(image,image)*.58);
            }
          }
          if (uLookStep>=5.) reflectedBay /= 1.+.92*max(reflectedBay.r,max(reflectedBay.g,reflectedBay.b));
          localLight = localLight / (1.0+.78*localLight);
        }
        diffuseColor.rgb *= mix(asphalt, vec3(.045,.059,.074), sidewall);`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = coaster ? .46-.17*panel+.18*seam :
        mix(mix(.81-.09*rut,.36+.11*(grains-.5),damp),.105,puddle);`)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = coaster ? .46 : .018;')
      .replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        if (uLookStep >= 3.0) {
          vec2 slope = detailSlope*(1.0-puddle) + rings;
          vec3 tangent = normalize(vDeckAxis);
          vec3 right = normalize(vDeckSide);
          normal = normalize(normal - mat3(viewMatrix)*(right*slope.x+tangent*slope.y));
        }`)
      .replace('#include <opaque_fragment>', `
        if (uLookStep >= 4. && !coaster) {
          if (uLookStep < 5.) {
            outgoingLight -= reflectedLight.directSpecular;
            outgoingLight += min(reflectedLight.directSpecular,vec3(.35))*(.35+.65*puddle);
          } else {
            // The probe contains bright studio strips. Wet nighttime asphalt mirrors the local bay lights.
            outgoingLight -= reflectedLight.indirectSpecular*(.72+.28*puddle) + reflectedLight.directSpecular;
            outgoingLight += min(reflectedLight.directSpecular,vec3(.16))*mix(.72,.29,stormSurface);
          }
        }
        if (coaster && uLookStep >= 5.0 && abs(vDeck.x)<1.) {
          float chevron=abs(fract((s+abs(lane)*1.3)/10.)-.5);
          float ink=(1.-smoothstep(.031,.047+fwidth(chevron)*.55,chevron))*(1.-smoothstep(1.18,1.29,abs(lane)));
          float edge=exp(-abs(abs(lane)-7.13)*7.);
          outgoingLight+=vec3(.012,1.22,1.55)*(ink*1.45+edge*1.73+.50*ballast);
          outgoingLight+=vec3(.012,.054,.079)*exp(-abs(abs(lane)-7.13)*1.26);
        }
        outgoingLight += reflectedBay + diffuseColor.rgb * localLight * 2.35;
        if (uLookStep >= 4.0) {
          float peak = max(outgoingLight.r,max(outgoingLight.g,outgoingLight.b));
          outgoingLight *= 1.03/(.98+.72*peak);
        }
        #include <opaque_fragment>`)
  }
  material.customProgramCacheKey = () => 'bay-asphalt'
  return stageMaterial(material)
}

export function makeStructureMaterial(maps: SharedTextures): MeshStandardMaterial {
  const material = new MeshStandardMaterial({color:0xffffff,roughness:.58,metalness:.25})
  material.onBeforeCompile = shader => {
    shader.uniforms.uSteelBase = {value:maps.albedo}
    shader.uniforms.uSteelOrm = {value:maps.orm}
    shader.vertexShader = 'varying vec3 vSteelNormal;\n'+shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      mat3 axes = mat3(modelMatrix*instanceMatrix);
      vec3 size2 = vec3(dot(axes[0],axes[0]),dot(axes[1],axes[1]),dot(axes[2],axes[2]));
      vSteelNormal=normalize(axes*(normal/max(size2,vec3(.00001))));`)
    shader.fragmentShader = 'varying vec3 vSteelNormal; uniform sampler2D uSteelBase, uSteelOrm;\n'+shader.fragmentShader
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        float shoreline = 1.0 - smoothstep(.10,1.50,vLookWorld.y);
        float wetness = max(shoreline,uRain*(.38+.46*max(0.,vSteelNormal.y)));
        vec3 face=abs(vSteelNormal);
        vec2 steelUv=(face.y>max(face.x,face.z) ? vLookWorld.xz : face.x>face.z ? vLookWorld.zy : vLookWorld.xy)*.32;
        vec3 orm=vec3(1.,.5,0.);
        if (uLookStep >= 3.0) diffuseColor.rgb *= mix(vec3(1.),texture2D(uSteelBase,steelUv).rgb,.69);
        if (uLookStep >= 4.0) {
          orm=texture2D(uSteelOrm,steelUv).rgb;
          diffuseColor.rgb *= orm.r*(1.-.28*wetness);
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=clamp(mix(roughness,.18,wetness)*(.65+.7*orm.g),.13,.92);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor=mix(metalness,.82,.56*orm.b);')
  }
  return stageMaterial(material)
}

export function makeFacadeMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ metalness: .24, roughness: .42 })
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 vWallNormal;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vWallNormal = normalize(mat3(modelMatrix * instanceMatrix) * normal);`)
    shader.fragmentShader = ['varying vec3 vWallNormal;',noise,heightNormal,''].join('\n') + shader.fragmentShader
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 lateral = vWallNormal.xz;
        vec2 tangent = vec2(lateral.y, -lateral.x) / max(length(lateral), .001);
        vec2 grid = vec2(dot(vLookWorld.xz,tangent)*.76, vLookWorld.y*.40);
        vec2 aa = max(fwidth(grid),vec2(.001));
        vec2 frameDist = .5-abs(fract(grid)-.5);
        vec2 frame = smoothstep(vec2(.044)-aa*.41,vec2(.044)+aa*.41,frameDist);
        float resolved = 1.0-smoothstep(.22,.65,max(aa.x,aa.y));
        float pane = mix(.81,frame.x*frame.y,resolved) * (1.0-abs(vWallNormal.y));
        float window = mix(.5,lattice(ivec2(floor(grid*vec2(.5,1.)))),resolved);
        float blind = smoothstep(.62,.73,fract(grid.y)) * resolved;
        vec3 tint = mix(vec3(.12,.24,.38),vec3(.31,.49,.65),window);
        float stain = smNoise(grid*vec2(.53,.028));
        float baseDirt = (1.0-smoothstep(.6,8.0,vLookWorld.y))* (.28+.45*stain);
        float relief = .0026*pane*resolved;
        if (uLookStep >= 3.0) diffuseColor.rgb *= (1.0-baseDirt) * mix(vec3(.83,.86,.91),tint,pane);
        float shore = 1.0 - smoothstep(.1,1.5,vLookWorld.y);
        if (uLookStep >= 4.0) diffuseColor.rgb *= 1.0-.32*shore-.09*uRain*(1.-pane);`)
      .replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        if (uLookStep >= 3.0) normal = bayRelief(normal,-vViewPosition,vec2(dFdx(relief),dFdy(relief)));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(mix(.82-.16*uRain,.14,pane),.16,shore*.53);')
      .replace('#include <emissivemap_fragment>', `
        vec3 office = mix(vec3(1.,.57,.25),vec3(.34,.66,.94),step(.91,window));
        totalEmissiveRadiance += office*pane*resolved*smoothstep(.70,.88,window)*(.29+.23*blind);`)
  }
  material.customProgramCacheKey = () => 'bay-facade'
  return stageMaterial(material)
}

export function makeTurntableMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({roughness:.29,metalness:.56})
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 vDisk;\n'+shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vDisk = position.xz*2.;`)
    shader.fragmentShader = 'varying vec2 vDisk;\n'+noise+shader.fragmentShader
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        float r = length(vDisk);
        float ring = max(.0001,fwidth(r));
        float seam = min(abs(r-.77),abs(r-.95));
        float joint = 1.-smoothstep(.003,.004+ring,seam);
        float milling = smNoise(vDisk*vec2(5.,80.))-.5;
        if (uLookStep>=3.) diffuseColor.rgb *= (1.-.78*joint)*(1.+.26*milling);
      `)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness+.14*joint+.07*milling;')
      .replace('#include <emissivemap_fragment>', `
        // Short falloff from the turquoise perimeter strip across the brushed metal.
        totalEmissiveRadiance = vec3(.008,.28,.36)*exp(-max(0.,1.-r)*15.)*(.83+.28*milling);
      `)
  }
  return stageMaterial(material)
}
