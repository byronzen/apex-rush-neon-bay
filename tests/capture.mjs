import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createLocalServer } from '../scripts/play-local.mjs';

const PROJECT = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT = join(PROJECT, 'screenshots');
const BASE = '/neon-bay/';
const SEED = 0x4e454f4e;
const LANDSCAPE = { width: 844, height: 390, mobile: true };
const PORTRAIT = { width: 360, height: 800, mobile: true };
const PORTRAIT_390 = { width: 390, height: 844, mobile: true };
const DESKTOP = { width: 1440, height: 900, mobile: false };
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const LIMITS = {
  high: { drawCalls: 180, triangles: 320_000 },
  low: { drawCalls: 100, triangles: 150_000 },
  frameP95: 16.7, simP99: 16.7,
};
const STEP_NAMES = ['model', 'base-colour', 'texture', 'shading', 'lighting', 'fog', 'rain', 'post'];
const WARMUP_MS = 3_000;
const STRESS_MS = 30_000;
// Subtracting two RAF timestamps can add binary floating-point residue.
const TIMESTAMP_EPSILON_MS = 1e-6;
const voiceScript = JSON.parse(await readFile(join(PROJECT, 'art-src', 'voice_scripts_v3.json'), 'utf8'));
const dialogueText = [
  ...voiceScript.commentary_pairs.flatMap(pair => [pair.a.prompt, pair.b.prompt]),
  ...voiceScript.racer_rank_speeches.map(speech => speech.prompt),
].flatMap(prompt => prompt.replace(/\[[^\]]*\]/g, '').split(/[。！？；，、…]/u))
  .map(line => line.replace(/[^\p{L}\p{N}]/gu, '')).filter(line => line.length >= 6);
const SCENES = [
  ['01-garage-linyu-844x390.png', 'garage-linyu', LANDSCAPE],
  ['02-garage-susa-844x390.png', 'garage-susa', LANDSCAPE],
  ['03-s1-start-844x390.png', 's1-start', LANDSCAPE],
  ['04-s2-scurve-844x390.png', 's2-scurve', LANDSCAPE],
  ['05-s3-jump-844x390.png', 's3-jump', LANDSCAPE],
  ['06-s4-hazards-high-844x390.png', 's4-hazards', LANDSCAPE],
  ['07-s4-hazards-low-844x390.png', 's4-hazards', LANDSCAPE, 'low'],
  ['08-s5-water-844x390.png', 's5-water', LANDSCAPE],
  ['09-s6-thunderstorm-844x390.png', 's6-storm', LANDSCAPE],
  ['10-victory-susa-844x390.png', 'victory-susa', LANDSCAPE],
  ['11-victory-rival-844x390.png', 'victory-rival', LANDSCAPE],
  ['12-portrait-hazards-360x800.png', 's4-hazards', PORTRAIT],
  ['13-portrait-water-360x800.png', 's5-water', PORTRAIT],
  ['14-desktop-1440x900.png', 'desktop', DESKTOP],
  ['15-portrait-hazards-390x844.png', 's4-hazards', PORTRAIT_390],
  ['16-portrait-water-390x844.png', 's5-water', PORTRAIT_390],
  ['17-s2-coaster-wide.png','s2-coaster-wide',LANDSCAPE],
  ['18-s2-inverted.png','s2-inverted',LANDSCAPE],
  ['19-s2-sky-launch.png','s2-sky-launch',LANDSCAPE],
  ['20-s3-rings-approach.png','s3-rings-approach',LANDSCAPE],
  ['21-s3-rings-flight.png','s3-rings-flight',LANDSCAPE],
  ['22-s4-storm-high.png','s4-storm-high',LANDSCAPE],
  ['23-s4-storm-low.png','s4-storm-low',LANDSCAPE,'low'],
  ['24-commentary-active-1440x900.png','commentary-active',DESKTOP],
  ['25-commentary-active-844x390.png','commentary-active',LANDSCAPE],
  ['26-commentary-active-390x844.png','commentary-active',PORTRAIT_390],
  ['27-podium-rank3.png','podium-rank3',LANDSCAPE],
  ['28-podium-rank2.png','podium-rank2',LANDSCAPE],
  ['29-podium-rank1.png','podium-rank1',LANDSCAPE],
  ['30-podium-group-1440x900.png','podium-group',DESKTOP],
  ['31-podium-group-low-844x390.png','podium-group',LANDSCAPE,'low'],
  ['32-podium-group-390x844.png','podium-group',PORTRAIT_390],
];

async function waitFor(read, label, timeout = 10_000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function findChromium() {
  const explicit = process.env.CHROMIUM_PATH;
  if (explicit) {
    await access(explicit, constants.F_OK);
    return resolve(explicit);
  }
  const localAppData = process.env.LOCALAPPDATA;
  assert.ok(localAppData, 'Set CHROMIUM_PATH to a preinstalled Chromium executable on this host');
  const cache = join(localAppData, 'ms-playwright');
  const dirs = await readdir(cache, { withFileTypes: true });
  const builds = dirs.filter(dir => dir.isDirectory() && /^chromium-\d+$/.test(dir.name))
    .sort((a, b) => Number(b.name.slice(9)) - Number(a.name.slice(9)));
  for (const { name } of builds) {
    for (const executable of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
      const candidate = join(cache, name, executable);
      try {
        await access(candidate, constants.F_OK);
        return candidate;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  throw new Error(`No full Chromium installation was found in ${cache}`);
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.id = 0;
    this.pending = new Map();
    this.onEvent = () => {};
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) {
        this.onEvent(message);
        return;
      }
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) {
        const error = new Error(`${call.method}: ${message.error.message}`);
        error.code = message.error.code;
        call.reject(error);
      } else {
        call.resolve(message.result);
      }
    });
    socket.addEventListener('close', () => {
      for (const call of this.pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error(`CDP disconnected during ${call.method}`));
      }
      this.pending.clear();
    });
  }

  static async connect(endpoint) {
    const socket = new WebSocket(endpoint);
    try {
      await new Promise((resolveOpen, rejectOpen) => {
        const timer = setTimeout(() => rejectOpen(new Error('WebSocket open timed out')), 10_000);
        socket.addEventListener('open', () => {
          clearTimeout(timer);
          resolveOpen();
        }, { once: true });
        socket.addEventListener('error', () => {
          clearTimeout(timer);
          rejectOpen(new Error('Could not connect to the Chromium debugging endpoint'));
        }, { once: true });
      });
      return new CdpClient(socket);
    } catch (error) {
      socket.close();
      throw error;
    }
  }

  send(method, params = {}, sessionId, timeout = 20_000) {
    const id = ++this.id;
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCall(new Error(`Timed out calling ${method}`));
      }, timeout);
      this.pending.set(id, { resolve: resolveCall, reject: rejectCall, method, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params, sessionId }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectCall(error);
      }
    });
  }
}

function installShaderAudit() {
  const audit = { supported: false, compiles: 0, links: 0, diagnostics: [] };
  Object.defineProperty(globalThis, '__NEON_SHADER_AUDIT__', { value: audit });
  const prototype = globalThis.WebGL2RenderingContext?.prototype;
  if (!prototype) return;
  audit.supported = true;
  const compileShader = prototype.compileShader;
  const linkProgram = prototype.linkProgram;
  prototype.compileShader = function (shader) {
    compileShader.call(this, shader);
    audit.compiles += 1;
    const ok = this.getShaderParameter(shader, this.COMPILE_STATUS);
    const log = (this.getShaderInfoLog(shader) || '').trim();
    if (!ok || log) {
      audit.diagnostics.push({
        stage: this.getShaderParameter(shader, this.SHADER_TYPE) === this.VERTEX_SHADER ? 'vertex' : 'fragment',
        ok,
        log: log.slice(0, 4_000),
      });
    }
  };
  prototype.linkProgram = function (program) {
    linkProgram.call(this, program);
    audit.links += 1;
    const ok = this.getProgramParameter(program, this.LINK_STATUS);
    const log = (this.getProgramInfoLog(program) || '').trim();
    if (!ok || log) audit.diagnostics.push({ stage: 'link', ok, log: log.slice(0, 4_000) });
  };
}

function configureAudit(client, origin, audit) {
  const initiated = new Map();
  const requests = new Set();
  const forbidden = new Set();
  const workerJobs = new Set();

  function allowed(url) {
    if (url.startsWith('data:') || url === 'about:blank') return true;
    if (!URL.canParse(url)) return false;
    const parsed = new URL(url);
    if (parsed.protocol === 'blob:') return parsed.origin === origin;
    return parsed.origin === origin && parsed.pathname.startsWith(BASE);
  }

  function recordRequest(url) {
    // Keep blobs and inline URLs out of the report while still auditing their origin.
    if (/^https?:/.test(url)) requests.add(url);
    if (!allowed(url)) forbidden.add(url);
  }

  async function instrumentWorker({ sessionId, targetInfo, waitingForDebugger }) {
    audit.workers.push({ type: targetInfo.type, url: targetInfo.url });
    if (targetInfo.url) recordRequest(targetInfo.url);
    try {
      await client.send('Runtime.enable', {}, sessionId);
      await client.send('Network.enable', {}, sessionId);
      // Decoder workers are attached before their script starts executing.
    } catch (error) {
      audit.instrumentationErrors.push(`${targetInfo.type} ${error.message}`);
    } finally {
      if (waitingForDebugger) await client.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    }
  }

  client.onEvent = ({ method, params, sessionId }) => {
    switch (method) {
      case 'Target.attachedToTarget': {
        if (!params.targetInfo.type.endsWith('worker')) break;
        const job = instrumentWorker(params).catch(error => audit.instrumentationErrors.push(error.message));
        workerJobs.add(job);
        void job.finally(() => workerJobs.delete(job));
        break;
      }
      case 'Network.requestWillBeSent': {
        const url = params.request.url;
        initiated.set(`${sessionId}/${params.requestId}`, url);
        recordRequest(url);
        if (params.redirectResponse?.status >= 400) {
          audit.httpErrors.push({ url: params.redirectResponse.url, status: params.redirectResponse.status });
        }
        break;
      }
      case 'Network.responseReceived':
        if (params.response.status >= 400) {
          audit.httpErrors.push({ url: params.response.url, status: params.response.status });
        }
        break;
      case 'Network.loadingFailed':
        if (!params.canceled) {
          audit.failedRequests.push({
            url: initiated.get(`${sessionId}/${params.requestId}`),
            reason: params.errorText,
          });
        }
        initiated.delete(`${sessionId}/${params.requestId}`);
        break;
      case 'Network.loadingFinished':
        initiated.delete(`${sessionId}/${params.requestId}`);
        break;
      case 'Fetch.requestPaused': {
        recordRequest(params.request.url);
        const permit = allowed(params.request.url);
        const action = permit ? 'Fetch.continueRequest' : 'Fetch.failRequest';
        const args = { requestId: params.requestId };
        if (!permit) args.errorReason = 'BlockedByClient';
        void client.send(action, args, sessionId)
          .catch(error => audit.instrumentationErrors.push(error.message));
        break;
      }
      case 'Runtime.consoleAPICalled':
        if (params.type === 'error' || params.type === 'assert') {
          audit.consoleErrors.push(params.args.map(arg => arg.value ?? arg.description).join(' '));
        }
        break;
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails;
        audit.pageErrors.push(details.exception?.description ?? details.text);
        break;
      }
      case 'Log.entryAdded':
        if (params.entry.level === 'error') audit.browserErrors.push(params.entry.text);
        break;
      case 'Target.targetCrashed':
      case 'Inspector.targetCrashed':
        audit.pageErrors.push(`Chromium target crashed: ${JSON.stringify(params)}`);
        break;
    }
  };

  return async () => {
    await Promise.all(workerJobs);
    audit.requestUrls = [...requests].sort();
    audit.forbiddenRequests = [...forbidden].sort();
  };
}

function inspectLayout(insets) {
  const groups = [document.querySelector('#hud'), document.querySelector('#overlays')].filter(Boolean);
  const viewport = { width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
  const canvas = document.querySelector('#race-view');
  const canvasRect = canvas.getBoundingClientRect();
  const edge = {
    left: insets.left,
    right: innerWidth - insets.right,
    top: insets.top,
    bottom: innerHeight - insets.bottom,
  };
  const errors = [];
  const buttons = [];
  const textBoxes = [];
  const tolerance = 1.5;

  function visible(element) {
    if (element.closest('[hidden]')) return false;
    if (!element.getClientRects().length) return false;
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) < 0.01) return false;
    }
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    // Screen-reader-only text intentionally has a one-pixel clipped box.
    return !(rect.width <= 1 && rect.height <= 1 && (style.clip !== 'auto' || style.clipPath !== 'none'));
  }

  function inside(box, boundary, vertical = true, horizontal = true) {
    return (!horizontal || (box.left >= boundary.left - tolerance && box.right <= boundary.right + tolerance))
      && (!vertical || (box.top >= boundary.top - tolerance && box.bottom <= boundary.bottom + tolerance));
  }

  function checkClip(box, label, start) {
    if (!inside(box, edge)) errors.push(`${label} crosses viewport/safe area`);
    for (let parent = start; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === 'contents') continue;
      const clipX = /^(hidden|clip|scroll|auto)$/.test(style.overflowX);
      const clipY = /^(hidden|clip|scroll|auto)$/.test(style.overflowY);
      if (!clipX && !clipY) continue;
      if (!inside(box, parent.getBoundingClientRect(), clipY, clipX)) {
        errors.push(`${label} is clipped by ${parent.id || parent.className || parent.tagName}`);
        break;
      }
    }
  }

  for (const group of groups) {
    for (const node of group.querySelectorAll('button, select, [role="button"], input[type="button"], input[type="submit"]')) {
      if (!visible(node)) continue;
      const box = node.getBoundingClientRect();
      const label = node.dataset.action || node.getAttribute('aria-label') || node.textContent.trim();
      if (box.width < 44 - 0.01 || box.height < 44 - 0.01) {
        errors.push(`Button ${label} is ${box.width}×${box.height} CSS px`);
      }
      if (!node.disabled && node.getAttribute('aria-disabled') !== 'true') {
        const center = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!node.contains(center)) errors.push(`Button ${label} has an obstructed touch center`);
      }
      checkClip(box, label, node.parentElement);
      buttons.push({ node, box, label });
    }
    const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      const label = node.textContent.trim().replace(/\s+/g, ' ');
      if (!label || !element || !visible(element)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()].filter(box => box.width > 0 && box.height > 0);
      if (!boxes.length) continue;
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      if (!(size >= 12 - 0.01)) errors.push(`Text ${label} uses ${size}px`);
      for (const box of boxes) {
        checkClip(box, label, element);
        textBoxes.push({ node: element, box, label, size });
      }
    }
  }

  const items = [...buttons, ...textBoxes];
  for (let i = 0; i < items.length; i += 1) {
    const a = items[i];
    for (let j = i + 1; j < items.length; j += 1) {
      const b = items[j];
      if (a.node.contains(b.node) || b.node.contains(a.node)) continue;
      const width = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const height = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (width > tolerance && height > tolerance) errors.push(`Overlap ${a.label} / ${b.label}`);
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1
      || document.documentElement.scrollHeight > innerHeight + 1) {
    errors.push('Document overflows the gameplay viewport');
  }
  return {
    viewport,
    insets,
    canvas: {
      bounds: [canvasRect.left, canvasRect.top, canvasRect.width, canvasRect.height],
      buffer: [canvas.width, canvas.height],
    },
    textFragments: textBoxes.length,
    minFontSize: textBoxes.length ? Math.min(...textBoxes.map(item => item.size)) : null,
    buttons: buttons.map(item => ({ label: item.label, width: item.box.width, height: item.box.height })),
    problems: [...new Set(errors)],
  };
}

const action = name => `[data-action="${name}"]`;
const overlay = name => `[data-state="${name}"]`;
const hook = 'window.__NEON_BAY__';

function pageDriver(client, sessionId) {
  const send = (method, params, timeout) => client.send(method, params, sessionId, timeout);
  let viewport = LANDSCAPE;
  let mobileEmulation;

  async function evaluate(expression) {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 90_000);
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result?.value;
  }

  async function resize(next, confirmViewport = true) {
    viewport = next;
    const { width, height, mobile } = viewport;
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, mobile,
      screenWidth: width, screenHeight: height, deviceScaleFactor: 1,
      screenOrientation: height > width
        ? { type: 'portraitPrimary', angle: 0 }
        : { type: 'landscapePrimary', angle: 90 },
    });
    // Keep the existing touch stream during mobile-to-mobile rotation.
    if (next.mobile !== mobileEmulation) {
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 5 });
      mobileEmulation = mobile;
    }
    if (confirmViewport) {
      await waitFor(
        () => evaluate(`window.innerWidth === ${width} && window.innerHeight === ${height}`),
        `${width}×${height} viewport`,
      );
      await evaluate('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    }
  }

  async function present(selector) {
    return evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
  }

  async function buttonCenter(name) {
    const center = await evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(action(name))});
      if (!button || button.disabled || !button.getClientRects().length) return null;
      const { x, y, width, height } = button.getBoundingClientRect();
      const point = { x: x + width / 2, y: y + height / 2 };
      return button.contains(document.elementFromPoint(point.x, point.y)) ? point : null;
    })()`);
    assert.ok(center, `Control ${name} cannot be hit at its visible center`);
    return center;
  }

  async function touch(type, point) {
    const touchPoints = point ? [{ ...point, id: 1, radiusX: 2, radiusY: 2, force: 1 }] : [];
    await send('Input.dispatchTouchEvent', { type, touchPoints });
  }

  async function tap(name) {
    const center = await buttonCenter(name);
    if (viewport.mobile) {
      await touch('touchStart', center);
      await touch('touchEnd');
    } else {
      const args = { ...center, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { ...args, type: 'mousePressed' });
      await send('Input.dispatchMouseEvent', { ...args, type: 'mouseReleased' });
    }
  }

  return {
    send, evaluate, resize, present, touch, tap, buttonCenter,
    state: () => evaluate(`${hook}.state()`),
    scene: (name, options) => evaluate(`${hook}.scene(${JSON.stringify(name)}, ${JSON.stringify(options)})`),
    advance: ticks => evaluate(`${hook}.advance(${ticks})`),
    layout: insets => evaluate(`(${inspectLayout})(${JSON.stringify(insets)})`),
    settle: () => evaluate(`document.fonts.ready.then(() =>
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`),
  };
}

function assertLayout(layout, viewport) {
  assert.deepEqual(layout.viewport, { width: viewport.width, height: viewport.height, dpr: 1 });
  assert.deepEqual(layout.canvas.bounds, [0, 0, viewport.width, viewport.height], 'Canvas does not fill the viewport');
  assert.deepEqual(layout.canvas.buffer, [viewport.width, viewport.height], 'Canvas buffer has the wrong dimensions');
  assert.ok(layout.textFragments > 0, 'No visible HUD or overlay text was measured');
  assert.deepEqual(layout.problems, [], 'UI clipping, overlap, or target-size violations');
}

// Inspect the delivered PNG in display space. CSS rectangles exclude real HUD occlusion.
async function inspectExposure(encoded,bolt,outline,startLamps=false) {
  const bytes = Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes],{type:'image/png'}));
  const w=bitmap.width, h=bitmap.height, ctx=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
  ctx.drawImage(bitmap,0,0); bitmap.close();
  const pixels=ctx.getImageData(0,0,w,h).data;
  const offset=(x,y)=>4*(Math.min(h-1,Math.max(0,Math.round(y)))*w + Math.min(w-1,Math.max(0,Math.round(x))));
  const light=(x,y)=>{const i=offset(x,y); return .2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];};
  if (startLamps) {
    return [[.275,.315],[.60,.635]].map(([left,right])=>{
      let green=0,samples=0;
      for(let y=Math.ceil(h*.42);y<h*.62;y++) for(let x=Math.ceil(w*left);x<w*right;x++){
        const i=offset(x,y),r=pixels[i],g=pixels[i+1],b=pixels[i+2];
        if (g>65 && g>r*1.18+5 && g>b*1.05) green++;
        samples++;
      }
      return green/samples;
    });
  }
  const cards=Array.from(document.querySelectorAll('#hud .wing-glass,#hud .wing-alert,#hud .wing-button'))
    .filter(el=>getComputedStyle(el).visibility==='visible').map(el=>el.getBoundingClientRect()).filter(b=>b.width && b.height);
  const covered=(x,y)=>cards.some(b=>x>=b.left && x<=b.right && y>=b.top && y<=b.bottom);
  if (outline) {
    const xs=outline.map(p=>p[0]*w), ys=outline.map(p=>p[1]*h), values=[];
    const x0=Math.min(...xs), y0=Math.min(...ys), width=Math.max(...xs)-x0, height=Math.max(...ys)-y0;
    let red=0, silver=0;
    for(let y=Math.ceil(y0+.32*height);y<y0+.74*height;y++) for(let x=Math.ceil(x0+.23*width);x<x0+.77*width;x++){
      const i=offset(x,y),[r,g,b]=[pixels[i],pixels[i+1],pixels[i+2]];
      values.push(light(x,y));
      if (r>75 && r>g*1.27 && r>b*1.20) red++;
      if (Math.min(r,g,b)>115 && Math.max(r,g,b)-Math.min(r,g,b)<40) silver++;
    }
    values.sort((a,b)=>a-b);
    return {pixels:values.length,shade:values[Math.floor(values.length*.15)],
      highlight:values[Math.floor(values.length*.85)],red:red/values.length,silver:silver/values.length};
  }
  if (bolt.length) {
    let samples=0, bright=0, sky=0, skySum=0;
    const visibleArms=new Set();
    for(const [j,[u,v,p,q]] of bolt.entries()) for(const t of [.22,.50,.78]){
      const x=w*(u+(p-u)*t), y=h*(v+(q-v)*t);
      if(x<12 || y<5 || x>w-12 || y>h*.45 || covered(x,y)) continue;
      const peak=Math.max(light(x,y),light(x+1,y),light(x-1,y),light(x,y+1),light(x,y-1));
      const field=(light(x-7,y)+light(x+7,y))*.5;
      samples++;
      if(peak>130 && peak-field>38) { bright++; visibleArms.add(j<15?0:j<25?1:j<33?2:3); }
    }
    for(let y=3;y<h*.34;y+=4) for(let x=3;x<w-3;x+=4) if(!covered(x,y)){skySum+=light(x,y);sky++;}
    return {samples,bright,visibleArms:[...visibleArms],meanSky:skySum/Math.max(1,sky)};
  }
  let total=0, nearWhite=0, white=0;
  for(let y=Math.ceil(h*.455);y<h*.65;y++){
    const half=.025+.8*(y/h-.445);
    for(let x=Math.ceil(w*(.5-half));x<w*(.5+half);x++){
      if(covered(x,y))continue;
      const i=offset(x,y), floor=Math.min(pixels[i],pixels[i+1],pixels[i+2]);
      total++; if(floor>222)nearWhite++; if(floor>=250)white++;
    }
  }
  const alert=document.querySelector('[data-alert-text]'), b=alert.getBoundingClientRect();
  const glyph=[];
  for(let y=Math.ceil(b.top);y<b.bottom;y++) for(let x=Math.ceil(b.left);x<b.right;x++) glyph.push(light(x,y));
  glyph.sort((a,b)=>a-b);
  const linear=n=>{const s=n/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4;};
  const quantile=p=>glyph[Math.floor((glyph.length-1)*p)]??0;
  return {total,nearWhite:nearWhite/total,clipped:white/total,alert:alert.textContent,
    textContrast:(linear(quantile(.94))+.05)/(linear(quantile(.18))+.05)};
}

async function snapshot(page, reports, filename, name, viewport, quality) {
  const entry = { filename, name, viewport, quality };
  reports.push(entry);
  await page.resize(viewport);
  const speaker = viewport === PORTRAIT_390 ? 'xiaoli' : 'akai';
  await page.scene(name, { seed: SEED, quality, speaker });
  await page.settle();
  if (name === 'commentary-active') {
    await waitFor(() => page.evaluate(`document.querySelector('.duo-commentary').dataset.speaker === ${JSON.stringify(speaker)}
      && Number(getComputedStyle(document.querySelector('.duo-commentary')).opacity) >= .98`), 'host portrait reveal');
  }
  entry.state = await page.state();
  entry.layout = await page.layout(ZERO_INSETS);
  entry.pixels = await page.evaluate(`${hook}.samplePixels()`);
  const { data } = await page.send('Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: false,
  }, 40_000);
  const png = Buffer.from(data, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Screenshot is not PNG');
  entry.imageSize = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  await writeFile(join(OUTPUT, filename), png);
  if (name==='s1-start') {
    entry.lampMintFraction=await page.evaluate(`(${inspectExposure})(${JSON.stringify(data)},[],null,true)`);
    assert.ok(entry.lampMintFraction.every(f=>f<.035),'Emerald light at the S1 practicals '+entry.lampMintFraction);
  }
  if (/^(06-|09-s6-|14-)/.test(filename)) {
    entry.visualReadback = await page.evaluate(`(${inspectExposure})(${JSON.stringify(data)},${JSON.stringify(entry.state.composition.bolt)})`);
  }
  assert.deepEqual(entry.imageSize, { width: viewport.width, height: viewport.height });
  assert.equal(entry.state.quality, quality, 'App is using a different quality tier');
  assert.equal(entry.state.seed, SEED, 'App used a different capture seed');
  assert.equal(entry.state.paused, false, 'A viewport change paused the new capture scene');
  assert.equal(entry.state.glError, 0, 'WebGL error in captured frame');
  assert.equal(entry.pixels.glError, 0, 'WebGL error on canvas readback');
  assert.equal(entry.state.composer, quality === 'high', 'Quality tier used the wrong render path');
  if (quality === 'low') {
    assert.equal(entry.state.shadows, false);
    assert.equal(entry.state.postMode, 'fxaa');
    assert.ok(entry.state.dpr <= 1.5);
  }
  assert.ok(entry.state.drawCalls > 0 && entry.state.drawCalls <= LIMITS[quality].drawCalls, 'Frame draw-call budget');
  assert.ok(entry.state.triangles > 0 && entry.state.triangles <= LIMITS[quality].triangles, 'Frame triangle budget');
  assert.equal(entry.state.lookdevStep, 8);
  if (name === 's4-hazards' || name.startsWith('s4-storm-') || name === 'desktop') {
    assert.equal(entry.state.rainIntensity, 1, 'The entire industrial sector requires the downpour');
    assert.equal(entry.state.drops, quality === 'high' ? 1400 : 360);
    assert.equal(entry.state.splashes, quality === 'high' ? 180 : 0);
  }
  assert.equal(entry.pixels?.nonBlank, true, 'WebGL canvas pixel sample is blank');
  assertLayout(entry.layout, viewport);
  return entry.state;
}

// Compare decoded, delivered PNGs. HUD layers stay hidden for the entire frozen sequence.
async function comparePlates(first, second) {
  async function pixels(encoded) {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  }
  const [a,b] = await Promise.all([pixels(first), pixels(second)]);
  if (a.length !== b.length) throw new Error('Look-Dev plate sizes differ');
  let changed = 0, error = 0;
  for (let i = 0; i < a.length; i += 4) {
    const r = Math.abs(a[i]-b[i]), g = Math.abs(a[i+1]-b[i+1]), blue = Math.abs(a[i+2]-b[i+2]);
    if (Math.max(r,g,blue) >= 6) changed++;
    error += r+g+blue;
  }
  return { changedFraction: changed/(a.length/4), meanAbsoluteRgb: error/(a.length*.75) };
}

// A separation along an oriented footprint normal is a lower bound for the true hull clearance.
function hullClearance(a,b) {
  let gap=0;
  for(const hull of [a,b]) for(let i=0;i<hull.length;i++){
    const p=hull[i], q=hull[(i+1)%hull.length], dx=q[0]-p[0], dz=q[1]-p[1], len=Math.hypot(dx,dz);
    const project=([x,z])=>(x*dz-z*dx)/len;
    const u=a.map(project),v=b.map(project);
    gap=Math.max(gap,Math.min(...u)-Math.max(...v),Math.min(...v)-Math.max(...u));
  }
  return gap;
}

async function lookdevPlates(page, report) {
  await mkdir(join(OUTPUT, 'lookdev-steps'), { recursive: true });
  await page.resize(LANDSCAPE);
  const base = await page.scene('s4-lookdev', { seed: SEED, quality: 'high', lookdevStep: 1 });
  assert.equal(base.lookdevStep, 1);
  assert.equal(base.vehicles.length,4);
  for (const [i,car] of base.vehicles.entries()) {
    assert.equal(car.boost,0); assert.equal(car.lock,0);
    for(const other of base.vehicles.slice(i+1)) assert.ok(hullClearance(car.footprint,other.footprint)>=2.2,
      `Less than 2.2 m between ${car.id} and ${other.id}`);
  }
  for(const subject of ['street_lamp','guardrail_module','building_module','hammer_head','flame_emitter','laser_turret','fireball_core']) {
    assert.ok(base.composition.subjects[subject].length>0,'Missing projected scene subject: '+subject);
  }
  for(const name of ['street_lamp','guardrail_module']) {
    const points=base.composition.subjects[name];
    assert.ok(points.some(p=>p.x<.5) && points.some(p=>p.x>.5),'Both sides of '+name+' must frame the shot');
  }
  assert.equal(base.quality, 'high');
  await page.evaluate(`(() => {
    const style = document.createElement('style');
    style.id = 'lookdev-capture-only';
    style.textContent = '#hud,#overlays,#drive-effects,#render-layer { visibility:hidden !important }';
    document.head.append(style);
  })()`);
  let previous;
  const failures = [];
  try {
    for (const [i, name] of STEP_NAMES.entries()) {
      const step = i+1;
      const state = await page.evaluate(`${hook}.setLookdevStep(${step})`);
      assert.equal(state.lookdevStep, step);
      assert.deepEqual([state.camera, state.distance, state.visualTime, state.elapsed, state.seed],
        [base.camera, base.distance, base.visualTime, base.elapsed, base.seed], 'Look-Dev camera or time drift');
      assert.deepEqual(state.vehicles,base.vehicles,'Vehicle identity, pose or transients changed');
      assert.deepEqual(state.composition.hazardPose,base.composition.hazardPose,'Submitted hazard transforms changed');
      assert.deepEqual(state.composition.subjects,base.composition.subjects,'Projected scenery moved');
      assert.equal(state.shadows, step >= 5);
      assert.equal(state.mistDensity > 0, step >= 6);
      assert.equal(state.drops, step >= 7 ? 1400 : 0);
      assert.equal(state.splashes, step >= 7 ? 180 : 0);
      assert.equal(state.lightningSegments,step>=7 ? 40 : 0,'Submitted storm channel by look step');
      assert.ok(step>=7 ? state.weatherFlash>.35 : state.weatherFlash===0,'Cloud flash by look step');
      assert.equal(state.postMode, step === 8 ? 'smaa-film' : 'display');
      await page.settle();
      const frame = await page.evaluate(`${hook}.samplePixels()`);
      assert.ok(frame.nonBlank && frame.glError === 0, 'Blank plate or WebGL error at step ' + step);
      const { data } = await page.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: false,
      });
      const filename = `lookdev-steps/step-${String(step).padStart(2,'0')}-${name}.png`;
      const png = Buffer.from(data, 'base64');
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)], [LANDSCAPE.width,LANDSCAPE.height]);
      await writeFile(join(OUTPUT, filename), png);
      const delta = previous ? await page.evaluate(`(${comparePlates})(${JSON.stringify(previous)},${JSON.stringify(data)})`) : null;
      let lightning;
      if (step>=7) {
        lightning=await page.evaluate(`(${inspectExposure})(${JSON.stringify(data)},${JSON.stringify(state.composition.bolt)})`);
        assert.ok(lightning.bright>=10 && lightning.visibleArms.includes(0) && lightning.visibleArms.length>=3,
          'Storm core and forks missing in plate '+step+' '+JSON.stringify(lightning));
      }
      report.push({ step, filename, state, delta, lightning });
      if (delta && (delta.changedFraction < (step === 7 ? .05 : .0075) || delta.meanAbsoluteRgb < .30)) {
        failures.push({ from: i, to: step, ...delta });
      }
      previous = data;
    }
    assert.deepEqual(failures, [], 'Adjacent Look-Dev plates show insufficient visual change');
  } finally {
    await page.evaluate(`document.getElementById('lookdev-capture-only')?.remove()`);
    await page.evaluate(`${hook}.setLookdevStep(8)`);
  }
}

async function inspectFixture(page, name, state, viewport) {
  if (name.startsWith('garage-')) {
    const selected = name.slice('garage-'.length);
    assert.ok(await page.present(overlay('garage')));
    assert.ok(await page.present(action(`hero-${selected}`) + '[aria-pressed="true"]'));
    return;
  }
  const route = {
    's1-start': [-15, 800], 's2-scurve': [800, 1700], 's3-jump': [1760, 2380],
    's2-coaster-wide':[800,1700], 's2-inverted':[800,1700], 's2-sky-launch':[1501,1566],
    's3-rings-approach':[1700,1920], 's3-rings-flight':[1920,2075], 's4-storm-high':[2480,3900], 's4-storm-low':[2480,3900],
    's4-hazards': [2480, 3900], 's5-water': [3900, 4900], 's6-storm': [4900, 5600], desktop: [2480, 3900],
  }[name];
  if (route) {
    assert.ok(state.distance >= route[0] && state.distance < route[1], `${name} is outside its track section`);
    assert.equal(state.racerCount, 4, `${name} has the wrong race roster`);
    assert.equal(state.phase, name === 's1-start' ? 'countdown' : 'racing');
    assert.ok(state.rankings.every((racer, i) => i === 0 || state.rankings[i - 1].s >= racer.s),
      `${name} standings are out of track-distance order`);
    const playerRank = state.rankings.findIndex(racer => racer.id === state.playerId) + 1;
    const hud = await page.evaluate(`(() => {
      const gauge = document.querySelector('.hud-gauge').getBoundingClientRect();
      const steering = document.querySelector('[data-action="steer-left"]').getBoundingClientRect();
      return {
        rank: document.querySelector('[data-position]').textContent,
        actions: [...document.querySelectorAll('.hud-actions button')]
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .map(button => button.dataset.action),
        gaugeAboveSteering: Math.abs(gauge.left - steering.left) < 1 && gauge.bottom <= steering.top,
      };
    })()`);
    assert.equal(hud.rank, `第 ${playerRank} / 4 位`);
    assert.deepEqual(hud.actions, ['sabotage', 'drift', 'boost']);
    if (viewport.width > viewport.height) {
      assert.equal(hud.gaugeAboveSteering, true, 'Landscape speed panel moved into the driving area');
    }
  }
  if (name==='s2-scurve') {
    assert.ok(state.stuntZone==='coaster' && !state.inverted && state.loopProgress>.13 && state.loopProgress<.24,
      'Loop 1 climb before inversion');
  }
  if (name==='s2-inverted') {
    assert.ok(state.stuntZone==='coaster' && state.inverted && state.cameraUp[1]<-.96,'Actual inverted chase pose');
    assert.ok(state.composition.subjects.lantern_mast.length>0,'Crossing bridge in the inverted shot');
  }
  if (name==='s2-sky-launch' || name==='s2-coaster-wide') {
    assert.ok(state.composition.subjects.coaster_tower.length>=2,'Trackside shot frames the lattice towers');
    assert.ok(state.composition.subjects.lantern_mast.length>0,'Trackside shot frames the crossing bridge');
    if (name==='s2-sky-launch') {
      assert.ok(state.airborne && state.stuntZone==='coaster-launch');
      const car=state.vehicles.find(car=>car.id===state.playerId);
      const distance=Math.hypot(...state.camera.slice(0,3).map((v,i)=>v-car.matrix[12+i]));
      const x=car.outline.map(p=>p[0]);
      assert.ok(distance>=45 && distance<=60 && Math.max(...x)-Math.min(...x)>.065,'Readable trackside hero at launch');
    }
  }
  if (name==='s3-rings-approach') {
    assert.equal(state.composition.subjects.fire_ring.length,5,'Five visible hoop centres');
    assert.ok(state.distance>=1906 && state.distance<=1910 && state.composition.subjects.monolith_beacon.length>=2);
    assert.ok(state.composition.subjects.lantern_mast.length>0,'Landing bridge ahead of the ramp');
    assert.equal(await page.present('[data-alert]:not([hidden])'),false,'Clear ring sightline at the crest');
  }
  if (name==='s3-rings-flight') assert.ok(state.airborne && state.ringIndex===3 && state.fireTunnelIntensity>0);
  if (name.startsWith('s4-storm-')) assert.ok(state.weatherFlash>.25 && state.lightningSegments>=35);
  if (name === 's5-water') assert.equal(state.splashes,0,'Land impact sprites over open water');
  if (name === 's3-jump') {
    assert.ok(state.airborne && state.ringIndex===1,'Clearing Ring 1');
    assert.equal(state.composition.subjects.fire_ring.length,4,'Four hoops ahead of the first flight shot');
  }
  if (name.startsWith('s2-') || name.startsWith('s3-')) {
    const hero=state.vehicles.find(car=>car.id===state.playerId);
    assert.ok(hero.outline.every(point=>point.every(v=>v>.01 && v<.99)),'Hero silhouette must fit in the stunt shot');
    for (const car of state.vehicles.filter(car=>car.id!==state.playerId)) {
      const eyeDistance=Math.hypot(...state.camera.slice(0,3).map((v,i)=>v-car.matrix[12+i]));
      assert.ok(eyeDistance>8,'Opponent intrudes into the foreground '+car.id);
    }
  }
  if (name === 's5-water') {
    assert.equal(state.surface, 'water');
    assert.ok(state.hydrofoil >= .95, 'The water fixture did not deploy hydrofoils');
    assert.equal(state.rain, true, 'Both tiers require rain over the marine channel');
  }
}

async function inspectStorm(page, state, report) {
  assert.equal(state.view, 'race');
  assert.equal(state.surface, 'land');
  assert.equal(state.rain, true, 'S6 high-quality bridge must show rain');
  assert.ok(state.weatherFlash > .35, 'S6 capture must coincide with the lightning flash');
  assert.ok(state.lightningSegments > 15, 'Storm flash must reveal the branched 3D mesh');
  await page.advance(60);
  const after = await page.state();
  assert.equal(after.phase, 'racing');
  assert.equal(after.weatherFlash, 0, 'Lightning faded after the double flash');
  assert.equal(after.lightningSegments, 0);
  assert.ok(after.distance > state.distance, 'Storm sprint continues on the bridge');
  report.storm = { distance: state.distance, flash: state.weatherFlash, distanceAfter: after.distance };
}

async function checkNoSubtitles(page) {
  const evidence = await page.evaluate(`(() => {
    const lines = ${JSON.stringify(dialogueText)};
    const reader = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let visibleCopy = '';
    while (reader.nextNode()) {
      if (!reader.currentNode.parentElement?.closest('script,style')) visibleCopy += reader.currentNode.textContent;
    }
    const words = visibleCopy.replace(/[^\\p{L}\\p{N}]/gu, '');
    return {
      selectors: document.querySelectorAll('[data-subtitle],.subtitle,.subtitles,track[kind="subtitles"],track[kind="captions"]').length,
      dialogue: lines.filter(line => words.includes(line)),
    };
  })()`);
  assert.equal(evidence.selectors, 0, 'A subtitle surface is present');
  assert.deepEqual(evidence.dialogue, [], 'Recorded Chinese dialogue reached the DOM');
}

async function inspectCommentary(page, state, viewport) {
  const speaker = viewport === PORTRAIT_390 ? 'xiaoli' : 'akai';
  assert.equal(state.phase, 'racing');
  assert.equal(state.voice?.speaker, speaker);
  const evidence = await page.evaluate(`(() => {
    const badge = document.querySelector('.duo-commentary');
    return {
      labels: [...badge.querySelectorAll('.duo-name,button')].map(el => el.textContent.trim()),
      hosts: [...badge.querySelectorAll('[data-host]')].map(el => {
        const image = el.querySelector('img'), style = getComputedStyle(el);
        return {id: el.dataset.host, width: el.offsetWidth, pixels: image.naturalWidth,
          source: image.getAttribute('src'), alpha: Number(style.opacity), ring: style.boxShadow,
          scale: new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform).a};
      }),
      bars: badge.querySelectorAll('.duo-meter i').length,
    };
  })()`);
  assert.deepEqual(evidence.labels, ['阿凯','小梨','解说']);
  assert.equal(evidence.bars, 4);
  for (const host of evidence.hosts) {
    assert.equal(host.pixels, 320);
    assert.equal(host.source, './assets/ui/commentator_' + host.id + '.webp');
    assert.ok(viewport.mobile ? host.width >= 36 && host.width <= 40 : host.width >= 46 && host.width <= 56);
    if (host.id === speaker) assert.ok(host.alpha > .95 && host.scale > 1.07 && host.ring !== 'none');
    else assert.ok(Math.abs(host.alpha - .55) < .01);
  }
  const bars = () => page.evaluate(`[...document.querySelectorAll('.duo-meter i')].map(el => el.style.transform).join(',')`);
  const start = await bars();
  await waitFor(async () => (await bars()) !== start, 'speech-driven equalizer change');
  await checkNoSubtitles(page);
}

async function inspectPodium(page, state) {
  const start = {1: 7.8, 2: 4.3, 3: .9}, poses = {1:'Victory', 2:'Victory_2nd', 3:'Victory_3rd'};
  const order = state.rankings.slice(0, 3).map(racer => racer.id);
  const t = state.phase === 'results' ? 14.8 : state.phaseTime;
  const rank = t >= 11.8 ? 0 : t >= 7.8 ? 1 : t >= 4.3 ? 2 : 3;
  const stage = state.composition.podium;
  const strip=state.phase==='victory' ?
    await page.evaluate(`document.querySelector('.victory-strip').getBoundingClientRect().top/innerHeight`) : 1;
  assert.ok(stage.active && stage.reflectionPasses > 0, 'Actual planar reflection pass on the harbor');
  assert.ok(stage.smokeCount > 0 && stage.sparkCount > 0 && stage.beaconCount === 2);
  assert.deepEqual(state.vehicles.map(v => v.id).sort(), [...order].sort(), 'Three physically staged cars');
  assert.deepEqual(state.podiumRacers.map(r => r.id), order);
  for (const r of state.podiumRacers) {
    const top = stage.waterY - .04 + [0,.94,.555,.31][r.rank];
    assert.ok(Math.abs(r.tierY - top) < .002 && Math.abs(r.footY - r.tierY) < .002, 'Soles on GLB cap, rank ' + r.rank);
    assert.equal(r.pose, t < start[r.rank] ? 'Idle' : poses[r.rank]);
    if (r.pose !== 'Idle') assert.ok(Math.abs(r.time - Math.min(5,(t - start[r.rank]) * (r.rank === 1 ? 1.25 : 1))) < .001);
    if (!rank || r.rank === rank) {
      assert.ok(r.screen.every(v => v > .01 && v < .99), 'The featured racer must be inside the shot');
      assert.ok(r.bounds.every(v=>v>.01 && v<.99),'The posed mesh must fit, including shoes and hands');
      if (r.pose==='Victory' || r.pose==='Victory_3rd') {
        const [head,left,right]=r.faceAndHands;
        const clearance=(r.bounds[2]-r.bounds[0])*.10;
        assert.ok(left[0]-head[0]>clearance && head[0]-right[0]>clearance,'Hands must leave the face clear');
        if (r.pose==='Victory_3rd') assert.ok(left[1]>head[1] && right[1]>head[1],'Relaxed third-place gesture');
      }
      if (state.phase==='victory') {
        assert.ok(r.bounds[3]<strip && stage.caps[r.rank-1].every(p=>p[1]<strip),'Shoes and medal cap clear the HUD');
      }
    }
  }
  const bays=order.map(id=>{
    const matrix=state.vehicles.find(v=>v.id===id).matrix;
    const x=matrix[12]-stage.origin[0], z=matrix[14]-stage.origin[2];
    return {x:x*Math.cos(stage.yaw)-z*Math.sin(stage.yaw), z:x*Math.sin(stage.yaw)+z*Math.cos(stage.yaw),
      yaw:Math.atan2(matrix[8],matrix[10])-stage.yaw};
  });
  assert.ok(Math.abs(bays[0].x)<.002 && Math.abs(Math.sin(bays[0].yaw))<.002 && bays[1].x<0 &&
    Math.abs(bays[1].x+bays[2].x)<.002 && Math.abs(bays[1].z-bays[2].z)<.002 && bays[0].z<bays[1].z &&
    Math.sin(bays[1].yaw)<-.10 && Math.abs(Math.sin(bays[1].yaw)+Math.sin(bays[2].yaw))<.002,'Symmetric car fan');
  for (const [i,car] of state.vehicles.entries()) for (const other of state.vehicles.slice(i+1)) {
    assert.ok(hullClearance(car.footprint,other.footprint)>.10,'Parked cars overlap');
  }
  if (!rank) {
    for (const car of state.vehicles) assert.ok(car.outline.every(p => p.every(v => v > .02 && v < .98)), 'Group camera crops ' + car.id);
    if (state.phase==='victory') assert.ok(stage.roof.every(p=>p[1]>.035) && stage.steps.every(p=>p[1]<strip),
      'Arch roof and medal strips must clear the frame and HUD');
  }
  if (state.phase === 'victory') {
    const badge = await page.evaluate('document.querySelector("[data-spotlight]").textContent');
    assert.equal(badge, ['冠亚季军荣耀合影','冠军','亚军','季军'][rank]);
    if (rank) assert.equal(await page.evaluate('document.querySelector("[data-podium-name]").textContent'), state.rankings[rank-1].name);
  }
  await checkNoSubtitles(page);
}

async function pressKey(page, code, key) {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key });
}

async function inspectVictory(page, state, name, report) {
  const susa = name === 'victory-susa';
  assert.equal(state.champion, susa ? 'susa' : 'luchen');
  assert.equal(state.phase, 'victory');
  await inspectPodium(page, state);
  assert.equal(await page.present(action('restart')), false);
  if (susa) {
    const group = await page.advance(708 - Math.round(state.phaseTime * 60));
    assert.ok(group.podiumRacers.every(r => Math.abs(r.time-5) < .001), 'All three poses hold on the first group-photo frame');
    await page.advance(887 - 708);
    assert.equal((await page.state()).phase, 'victory', 'Still running on fixed tick 887');
    await page.advance(1);
  } else {
    await page.tap('skip-victory');
  }
  const result = await page.state();
  assert.equal(result.phase, 'results');
  await inspectPodium(page, result);
  assert.deepEqual(result.rankings, state.rankings);
  for (const control of ['restart','garage','free-ride']) assert.ok(await page.present(action(control)));
  const board = await page.evaluate(`[...document.querySelectorAll('.result-ranks li')].map(row => [
    row.querySelector('strong').textContent, row.querySelector('[data-result-name]').textContent, row.classList.contains('is-player')])`);
  const labels = ['冠军', '亚军', '季军', '无名次（路人选手）'];
  assert.deepEqual(board, state.rankings.map((r,i) => [labels[i], r.name, r.id === state.playerId]));
  assertLayout(await page.layout(ZERO_INSETS), LANDSCAPE);
  report.victory.push({ champion: state.champion, ending: susa ? '888 ticks' : 'skip button', order: result.rankings });
}

async function checkSkipKeys(page) {
  for (const [code,key] of [['Space',' '],['Enter','Enter']]) {
    await page.scene('podium-rank3', { seed: SEED, quality: 'high', podiumTime: 71 / 60 });
    assert.equal((await page.state()).skippable, false);
    await pressKey(page,code,key);
    assert.equal((await page.state()).phase, 'victory');
    await page.advance(1);
    assert.equal((await page.state()).skippable, true);
    await pressKey(page,code,key);
    assert.equal((await page.state()).phase, 'results');
  }
}

async function checkLiveVoices(page) {
  await page.resize(LANDSCAPE);
  await page.scene('commentary-active', { seed: SEED, quality: 'high', live: true });
  const first = await waitFor(async () => {
    const v = (await page.state()).voice;
    return v?.clipId === 'voice/comm_banter_01_a' && v.level > .02 && v;
  }, 'audible opening host with a real analyser level');
  const second = await waitFor(async () => {
    const v = (await page.state()).voice;
    return v?.clipId === 'voice/comm_banter_01_b' && v.level > .02 && v;
  }, 'second host takes the same microphone', 18000);
  assert.equal(first.speaker, 'akai');
  assert.equal(second.speaker, 'xiaoli');
  await page.tap('toggle-voice');
  const muted = await page.state();
  assert.equal(muted.voiceMuted, true);
  assert.equal(muted.voice, null);
  assert.equal(await page.present('.duo-commentary'), false);
  await page.tap('pause');
  assert.equal(await page.evaluate(`document.querySelector('[data-action="audio-voice"]').getAttribute('aria-pressed')`), 'false');
  await page.tap('audio-voice');
  await page.tap('resume');
  assert.equal((await page.state()).voiceMuted, false);
}

async function checkLivePodiumVoices(page) {
  const cast = await page.scene('podium-group', { seed: SEED, quality: 'high', podiumTime: 0, live: true });
  const ids = cast.rankings.map(r => r.id);
  assert.equal(ids[3], cast.playerId);
  const starts = [];
  let previous = null;
  await waitFor(async () => {
    const current = await page.state();
    const id = current.voice?.clipId ?? null;
    if (id && previous !== id) starts.push({id, phase:current.phase, time:current.phaseTime});
    previous = id;
    return current.phase === 'results' && starts.some(cue => cue.id === 'voice/comm_fourth_01_b') && !id;
  }, 'three spotlights and fourth-place handoff through natural settlement', 45_000);
  const expected = ['voice/voice_rank3_' + ids[2], 'voice/voice_rank2_' + ids[1], 'voice/voice_win_' + ids[0],
    'voice/comm_fourth_01_a', 'voice/comm_fourth_01_b'];
  assert.deepEqual(starts.map(cue => cue.id), expected, 'Live rank and host speeches each played once');
  for (const [i, beat] of [.9, 4.3, 7.8, 11.8].entries()) {
    assert.equal(starts[i].phase, 'victory');
    assert.ok(starts[i].time >= beat && starts[i].time < beat + .85, 'Speech missed its camera beat, ' + expected[i]);
  }
  assert.equal(await page.present('.duo-commentary'), false, 'No host widget over results');
  await checkNoSubtitles(page);
  return starts;
}

async function checkRotation(page, report) {
  await page.resize(LANDSCAPE);
  await page.scene('s4-hazards', { seed: SEED, quality: 'high', live: true });
  await page.settle();
  assert.equal((await page.state()).paused, false);
  await page.touch('touchStart', await page.buttonCenter('steer-left'));
  try {
    await waitFor(async () => (await page.state()).input?.steer === 1, 'held left touch');
    await page.resize(PORTRAIT);
    const stopped = await waitFor(async () => {
      const state = await page.state();
      return state.paused && state;
    }, 'rotation to pause the race');
    assert.ok(await page.present(overlay('paused')));
    assert.deepEqual(stopped.input, { steer: 0, drift: false, boost: false, sabotage: false });
    assertLayout(await page.layout(ZERO_INSETS), PORTRAIT);
    const audio = await page.evaluate(`([...document.querySelectorAll('.audio-buttons button')].map(button => ({
      enabled: button.getAttribute('aria-pressed') === 'true',
      badge: button.querySelector('[data-audio-state]').textContent,
    })))`);
    assert.equal(audio.length, 5);
    assert.ok(audio.every(({ enabled, badge }) => badge === (enabled ? 'ON' : 'OFF')));
    report.rotation = { from: LANDSCAPE, to: PORTRAIT, reason: stopped.pauseReason, cleared: stopped.input };
  } finally {
    await page.touch('touchCancel');
  }
  await page.tap('resume');
  const continued = await waitFor(async () => {
    const state = await page.state();
    return !state.paused && state;
  }, 'resume after rotation');
  assert.equal(continued.input.steer, 0, 'Steering stuck after rotation');
  report.rotation.resumed = true;
}

async function checkSafeAreas(page, report) {
  const examples = [
    [LANDSCAPE, { top: 7, right: 24, bottom: 12, left: 24 }],
    [PORTRAIT, { top: 28, right: 6, bottom: 22, left: 6 }],
    [PORTRAIT_390, { top: 47, right: 0, bottom: 34, left: 0 }],
  ];
  let overridden = false;
  try {
    for (const [viewport, insets] of examples) {
      await page.resize(viewport);
      await page.send('Emulation.setSafeAreaInsetsOverride', { insets });
      overridden = true;
      await page.settle();
      const measured = await page.evaluate(`(() => {
        const probe = document.createElement('aside');
        for (const edge of ['Top', 'Right', 'Bottom', 'Left']) {
          probe.style['padding' + edge] = 'env(safe-area-inset-' + edge.toLowerCase() + ')';
        }
        probe.hidden = true;
        document.body.append(probe);
        const style = getComputedStyle(probe);
        const safe = { top: parseFloat(style.paddingTop), right: parseFloat(style.paddingRight),
          bottom: parseFloat(style.paddingBottom), left: parseFloat(style.paddingLeft) };
        probe.remove();
        return safe;
      })()`);
      assert.deepEqual(measured, insets, 'Chromium did not apply the emulated safe-area insets');
      for (const [, name, , quality = 'high'] of SCENES.filter(scene => scene[2] === viewport)) {
        await page.scene(name, { seed: SEED, quality });
        await page.settle();
        const layout = await page.layout(insets);
        report.safeAreas.push({ ...layout, name, quality });
        assertLayout(layout, viewport);
      }
    }
  } finally {
    if (overridden) await page.send('Emulation.setSafeAreaInsetsOverride', { insets: ZERO_INSETS });
  }
}

async function runStress(page, quality, rate, reports) {
  const entry = { quality, cpuThrottle: rate, warmupMs: WARMUP_MS, targetDurationMs: STRESS_MS };
  reports.push(entry);
  const viewport = quality === 'high' && rate === 1 ? DESKTOP : LANDSCAPE;
  entry.viewport = viewport;
  await page.resize(viewport);
  await page.send('Emulation.setCPUThrottlingRate', { rate });
  try {
    await page.scene('s4-hazards', { seed: SEED, quality, live: true, benchmark: true });
    await delay(WARMUP_MS);
    entry.start = await page.state();
    await page.evaluate(`${hook}.benchmark(true)`);
    const startedAt = performance.now();
    await delay(STRESS_MS);
    entry.metrics = await page.evaluate(`${hook}.benchmark(false)`);
    entry.observedDurationMs = performance.now() - startedAt;
    entry.end = await page.state();
    const { frames, drawCalls, triangles, glError, frameMs, simStepMs } = entry.metrics;
    const violations = [];
    for (const state of [entry.start, entry.end]) {
      if (state.paused || state.phase !== 'racing' || state.racerCount !== 4 || state.quality !== quality
          || !(state.distance >= 2480 && state.distance < 3900)) {
        violations.push(`Stress left the four-car ${quality} S4 race condition`);
      }
    }
    if (!(entry.end.distance > entry.start.distance)) violations.push('Stress route did not progress');
    if (!(frames >= 300)) violations.push(`Insufficient frames sampled: ${frames}`);
    if (!(frameMs?.samples >= 299)) violations.push('Insufficient frame intervals sampled');
    if (!(simStepMs?.samples >= 300)) violations.push('Insufficient fixed simulation steps sampled');
    if (!(drawCalls > 0 && drawCalls <= LIMITS[quality].drawCalls)) violations.push(`Peak draw calls ${drawCalls}`);
    if (!(triangles > 0 && triangles <= LIMITS[quality].triangles)) violations.push(`Peak triangles ${triangles}`);
    if (glError !== 0) violations.push(`WebGL error ${glError}`);
    if (!(frameMs?.p95 >= 0 && frameMs.p95 <= LIMITS.frameP95 + TIMESTAMP_EPSILON_MS)) {
      violations.push(`Frame p95 ${frameMs?.p95} ms`);
    }
    if (!(simStepMs?.p99 >= 0 && simStepMs.p99 <= LIMITS.simP99 + TIMESTAMP_EPSILON_MS)) {
      violations.push(`Simulation p99 ${simStepMs?.p99} ms`);
    }
    assert.deepEqual(violations, [], 'Stress benchmark exceeded a release gate');
  } finally {
    await page.evaluate(`${hook}.live(false)`);
    await page.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
}

async function main() {
  assert.ok(Number(process.versions.node.split('.')[0]) >= 22 && typeof WebSocket === 'function',
    'This verifier requires Node 22+ with native WebSocket');
  await mkdir(OUTPUT, { recursive: true });
  const report = {
    startedAt: new Date().toISOString(),
    basePath: BASE,
    seed: SEED,
    limits: LIMITS,
    browser: null,
    gpu: null,
    screenshots: [],
    lookdevSteps: [],
    victory: [],
    safeAreas: [],
    stress: [],
    network: {
      requestUrls: [], forbiddenRequests: [], httpErrors: [], failedRequests: [],
      consoleErrors: [], pageErrors: [], browserErrors: [], instrumentationErrors: [], workers: [],
    },
    failures: [],
  };
  let server;
  let child;
  let exited;
  let client;
  let profile;
  let finalizeAudit;
  let page;
  let browserStderr = '';
  let spawnError;
  const recordFailure = (name, error) => {
    report.failures.push({ name, error: error.stack ?? String(error) });
    console.error(`FAIL ${name}: ${error.message ?? error}`);
  };
  const check = async (name, run) => {
    try {
      await run();
      console.log(`PASS ${name}`);
    } catch (error) {
      recordFailure(name, error);
    }
  };

  try {
    const dist = join(PROJECT, 'dist');
    await access(join(dist, 'index.html'), constants.R_OK);
    const executable = await findChromium();
    server = createLocalServer(dist, BASE);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = origin + BASE;
    const tempRoot = await realpath(tmpdir());
    profile = await mkdtemp(join(tempRoot, 'neon-bay-cdp-'));
    child = spawn(executable, [
      '--headless=new',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profile}`,
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      'about:blank',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    exited = new Promise(done => {
      child.once('exit', (code, signal) => done({ code, signal }));
      child.once('error', error => {
        spawnError = error;
        done({ error: error.message });
      });
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { browserStderr = (browserStderr + chunk).slice(-12_000); });
    const portFile = join(profile, 'DevToolsActivePort');
    const endpoint = await waitFor(async () => {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error(`Chromium exited during startup with code ${child.exitCode}`);
      try {
        const [port, pathname] = (await readFile(portFile, 'utf8')).trim().split(/\r?\n/);
        return /^\d+$/.test(port) && pathname?.startsWith('/devtools/browser/')
          && `ws://127.0.0.1:${port}${pathname}`;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
      }
    }, 'Chromium DevTools port', 20_000);
    client = await CdpClient.connect(endpoint);
    report.browser = await client.send('Browser.getVersion');
    const { gpu } = await client.send('SystemInfo.getInfo');
    report.gpu = { devices: gpu.devices, renderer: gpu.auxAttributes?.glRenderer, featureStatus: gpu.featureStatus };

    finalizeAudit = configureAudit(client, origin, report.network);
    const { targetInfos } = await client.send('Target.getTargets');
    const target = targetInfos.find(info => info.type === 'page' && info.url === 'about:blank');
    assert.ok(target, 'Chromium did not open the initial page');
    const { sessionId } = await client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    page = pageDriver(client, sessionId);
    await Promise.all([
      page.send('Page.enable'),
      page.send('Runtime.enable'),
      page.send('Network.enable'),
      page.send('Log.enable'),
      page.send('Inspector.enable'),
    ]);
    await page.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installShaderAudit})()` });
    // about:blank has no viewport meta tag and uses the default mobile layout width.
    await page.resize(LANDSCAPE, false);
    const navigation = await page.send('Page.navigate', { url }, 30_000);
    assert.ok(!navigation.errorText, navigation.errorText);
    await waitFor(async () => {
      try {
        return await page.evaluate(`location.href === ${JSON.stringify(url)} && Boolean(${hook})`);
      } catch (error) {
        if (!/context|navigation/i.test(error.message)) throw error;
        return false;
      }
    }, 'subpath URL and game hooks', 30_000);
    await page.evaluate(`${hook}.ready.then(() => true)`);
    await page.settle();
    assert.equal((await page.state()).ready, true);
    assert.equal(await page.evaluate('location.pathname'), BASE);
    report.entrypoints = await page.evaluate(`[...document.querySelectorAll(
      'script[type="module"][src], link[rel="modulepreload"][href], link[rel="stylesheet"][href]'
    )].map(node => node.getAttribute('src') ?? node.getAttribute('href'))`);
    assert.ok(report.entrypoints.length > 0 && report.entrypoints.every(path => path.startsWith('./')),
      'Production entrypoints must use Vite base "./"');
    console.log(`PASS cold start ${BASE}`);

    await check('garage start from a real mobile tap', async () => {
      assert.ok(await page.present(overlay('garage')));
      await page.tap('audio-voice');
      assert.equal(await page.evaluate(`JSON.parse(JSON.parse(localStorage.getItem('neon-bay.settings.v1')).payload).voiceMuted`), true);
      await page.tap('audio-voice');
      assert.equal((await page.state()).voiceMuted, false);
      await page.tap('start');
      const state = await waitFor(async () => {
        const current = await page.state();
        return current.phase === 'countdown' && current;
      }, 'start button to enter countdown', 30_000);
      assert.equal(state.racerCount, 4);
      assert.ok(await page.present(overlay('countdown')));
      report.entryFlow = { input: 'CDP touch tap', phase: state.phase, racers: state.racerCount };
      await page.touch('touchStart', await page.buttonCenter('steer-left'));
      try {
        await waitFor(async () => (await page.state()).input.steer === 1, 'steering held on the grid');
        const green = await waitFor(async () => {
          const current = await page.state();
          return current.phase === 'racing' && current;
        }, 'countdown to release the grid', 20_000);
        assert.equal(green.input.steer, 1, 'Green light released the held steering input');
        report.entryFlow.steeringAtGreen = green.input.steer;
      } finally {
        await page.touch('touchEnd');
      }
    });

    const states = new Map();
    for (const [filename, name, viewport, quality = 'high'] of SCENES) {
      await check(filename, async () => {
        const state = await snapshot(page, report.screenshots, filename, name, viewport, quality);
        await inspectFixture(page, name, state, viewport);
        states.set(filename, state);
        if (name === 's6-storm') await inspectStorm(page, state, report);
        if (name.startsWith('victory-')) await inspectVictory(page, state, name, report);
        if (name === 'commentary-active') await inspectCommentary(page, state, viewport);
        if (name.startsWith('podium-')) await inspectPodium(page, state);
      });
    }
    await check('distinct climb, inversion and ring flight PNGs',async()=>{
      for (const [a,b] of [['04-','18-'],['05-','21-'],['17-','19-']]) {
        const pair=[a,b].map(prefix=>report.screenshots.find(e=>e.filename.startsWith(prefix)));
        assert.notDeepEqual(pair[0].state.camera,pair[1].state.camera);
        const [first,second]=await Promise.all(pair.map(entry=>readFile(join(OUTPUT,entry.filename),'base64')));
        const delta=await page.evaluate(`(${comparePlates})(${JSON.stringify(first)},${JSON.stringify(second)})`);
        assert.ok(delta.changedFraction>.12 && delta.meanAbsoluteRgb>3,'Distinct delivered views '+a+b+' '+JSON.stringify(delta));
      }
    });
    await check('eight frozen S4 Look-Dev plates', () => lookdevPlates(page, report.lookdevSteps));
    await check('S4 road and HUD in both delivered frames',()=>{
      for(const prefix of ['06-','14-']){
        const image=report.screenshots.find(e=>e.filename.startsWith(prefix)).visualReadback;
        assert.ok(image.total>2000 && image.nearWhite<.10 && image.clipped<.004,
          'Middle asphalt highlight clipping '+prefix+JSON.stringify(image));
        assert.ok(image.alert.includes('漂移格挡') && image.textContrast>=3.0,'Lock warning contrast '+prefix);
      }
    });
    await check('S6 lightning core, forks and indigo cloud readback',()=>{
      const image=report.screenshots.find(e=>e.filename.startsWith('09-s6-')).visualReadback;
      assert.ok(image.samples>=12 && image.bright>=10 && image.visibleArms.includes(0) &&
        image.visibleArms.length>=3 && image.meanSky<104,'Storm PNG '+JSON.stringify(image));
    });
    await check('matched High/Low hazard camera', async () => {
      const high = states.get('06-s4-hazards-high-844x390.png');
      const low = states.get('07-s4-hazards-low-844x390.png');
      assert.ok(high?.camera && low?.camera && Number.isFinite(high.distance), 'Paired captures missing scene state');
      assert.equal(high.seed, low.seed);
      assert.equal(high.distance, low.distance);
      assert.equal(high.phaseTime, low.phaseTime);
      assert.deepEqual(high.camera, low.camera);
      report.highLowMatched = { seed: high.seed, distance: high.distance, camera: high.camera };
    });
    await check('both Step 2 automotive paint atlases', async()=>{
      report.basePaint={};
      await page.resize(LANDSCAPE);
      await page.evaluate(`(() => {
        const style=document.createElement('style');
        style.id='base-paint-crop'; style.textContent='#overlays {visibility:hidden !important}';
        document.head.append(style);
      })()`);
      try {
        for (const id of ['linyu','susa']) {
          const garage=await page.scene('garage-'+id,{lookdevStep:2,quality:'high',seed:SEED});
          await page.settle();
          const car=garage.vehicles.find(v=>v.id===id);
          assert.ok(car && car.outline.length===8);
          const {data}=await page.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});
          const result=await page.evaluate(`(${inspectExposure})(${JSON.stringify(data)},[],${JSON.stringify(car.outline)})`);
          report.basePaint[id]=result;
          assert.ok(result.pixels>=150 && result.highlight-result.shade>=32,'Paint/glass separation '+id);
          assert.ok((id==='linyu'?result.silver:result.red)>.055,'Authored paint pigment '+id);
        }
      } finally {
        await page.evaluate(`document.getElementById('base-paint-crop')?.remove()`);
      }
    });
    await check('hold steering, rotate, release, resume', () => checkRotation(page, report));
    await check('Space and Enter skip after the 72nd victory tick', () => checkSkipKeys(page));
    await check('live Web Audio dialogue, waveform and mute handoff', () => checkLiveVoices(page));
    await check('one-shot live podium speech and fourth place', async () => { report.podiumAudio = await checkLivePodiumVoices(page); });
    await check('nonzero portrait and landscape safe-area insets', () => checkSafeAreas(page, report));
    for (const quality of ['high', 'low']) {
      for (const rate of [1, 4]) {
        await check(`${quality} S4 stress / CPU ${rate}×`, () => runStress(page, quality, rate, report.stress));
      }
    }
    await check('WebGL2 shader compilation/link', async () => {
      report.shaders = await page.evaluate('window.__NEON_SHADER_AUDIT__');
      assert.ok(report.shaders?.supported);
      assert.ok(report.shaders.compiles > 0 && report.shaders.links > 0, 'No WebGL2 shaders or programs were instrumented');
      assert.deepEqual(report.shaders.diagnostics, [], 'WebGL2 shader warnings or errors');
    });
    await check('subpath assets, offline requests and runtime errors', async () => {
      await finalizeAudit();
      assert.ok(report.network.requestUrls.some(request => /\/neon-bay\/assets\/[^/]+\.js$/.test(request)),
        'Vite entry did not load from the subpath');
      assert.ok(report.network.requestUrls.some(request => request.includes('/neon-bay/decoders/draco/')));
      assert.ok(report.network.requestUrls.some(request => request.includes('/neon-bay/decoders/basis/')));
      for (const model of ['prop_street_lamp', 'kit_hammer_head', 'kit_flame_emitter', 'kit_laser_turret',
        'kit_fireball_core', 'kit_guardrail_module', 'kit_building_module', 'kit_bridge_pylon', 'kit_hammer_gantry',
        'kit_pickup_arch','kit_coaster_tower','kit_lantern_mast','kit_fire_ring','kit_monolith_beacon','kit_podium_stage']) {
        assert.ok(report.network.requestUrls.some(request => request.endsWith('/assets/models/' + model + '.glb')),
          'Missing local cinematic kit ' + model);
      }
      for (const texture of ['pbr_industrial_albedo','pbr_industrial_normal','pbr_industrial_orm','vfx_fire_turbulence','vfx_water_spray']) {
        assert.ok(report.network.requestUrls.some(url=>url.endsWith('/assets/textures/'+texture+'.ktx2')),'Missing '+texture);
      }
      const failures = Object.entries(report.network)
        .filter(([key, entries]) => key !== 'requestUrls' && key !== 'workers' && entries.length)
        .map(([key, entries]) => ({ key, entries }));
      assert.deepEqual(failures, [], 'Network or JavaScript reported errors');
    });
  } catch (error) {
    recordFailure('browser setup or cold start', error);
  } finally {
    if (finalizeAudit) await finalizeAudit();
    if (child) {
      if (client) await client.send('Browser.close', {}, undefined, 2_000).catch(() => {});
      const result = await Promise.race([exited, delay(4_000, null)]);
      if (!result) {
        child.kill();
        await Promise.race([exited, delay(4_000)]);
      }
    }
    client?.socket.close();
    if (server) {
      server.closeAllConnections();
      await new Promise(done => server.close(done));
    }
    if (profile) {
      await check('temporary Chromium profile cleanup', async () => {
        const path = await realpath(profile);
        assert.equal(dirname(path), await realpath(tmpdir()));
        assert.match(basename(path), /^neon-bay-cdp-[a-z0-9]+$/i);
        await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
      });
    }
    report.finishedAt = new Date().toISOString();
    report.passed = report.failures.length === 0;
    if (!report.passed && browserStderr) report.browserStderr = browserStderr;
    await writeFile(join(OUTPUT, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`Capture report: ${join(OUTPUT, 'verification.json')}`);
    if (!report.passed) process.exitCode = 1;
  }
}

await main();
