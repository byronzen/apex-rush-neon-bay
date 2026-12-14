import { sampleTrack, trackAt, TRACK_HALF_WIDTH, TRACK_LENGTH } from './track.ts';
import type { RacerId, RacerState } from './types.ts';

// Half width including hubs, half length and roof height of the five shipped cars (metres).
const hulls: Record<RacerId, [number, number, number]> = {
  linyu: [1.112, 2.277, 1.17], susa: [1.085, 2.276, 1.38], luchen: [1.067, 2.361, 1.35],
  aye: [1.038, 2.251, 1.70], xiaoman: [1.096, 2.091, 1.40],
};

const CONTACT_RANGE = 14;

interface Car extends RacerState {
  previousS: number;
  previousLane: number;
}

class Footprint {
  readonly frame = trackAt(0);
  width = 0;
  span = 0;
  foil = 0;
  sin = 0;
  cos = 0;
  length = 0;
  height = 0;
  limit = 0;
  low = 0;
  high = 0;

  update(car: Car): void {
    sampleTrack(car.s, this.frame);
    const [halfWidth, halfLength, height] = hulls[car.id];
    this.sin = Math.sin(car.yaw);
    this.cos = Math.cos(car.yaw);
    const sin = Math.abs(this.sin), cos = this.cos;
    // Steering sweeps the front tyres outwards. Foil tips extend 755 mm from the hinge.
    this.span = halfWidth + Math.min(.24, sin * .63) + .14 * car.drift * height;
    this.foil = halfWidth - .185 + Math.min(1, car.hydrofoil + .057) * .755 + .04 * car.drift;
    const edge = Math.max((halfWidth + .14 * car.drift * height) * cos + halfLength * sin, this.foil * cos + .8 * sin);
    this.width = this.foil > this.span ? edge : this.span * cos + halfLength * sin;
    this.length = this.span * sin + halfLength * cos;
    this.height = height;
    this.limit = Math.max(Math.abs(car.lane), TRACK_HALF_WIDTH - edge);
  }
}

// Resolve all six potential contacts, including those in the impact cooldown.
// The rear bumper may limit this tick's travel, but never moves a car backwards.
export class TrafficContacts {
  private readonly shapes = [new Footprint(), new Footprint(), new Footprint(), new Footprint()];
  private readonly gaps = new Float64Array(16);
  private readonly order = [0, 1, 2, 3];

  // Reserve the tightest inner bend plus one tick of closing travel. A free ride
  // can straddle the start line, even when the two station values are far apart.
  candidates(cars: Car[]): number {
    const range = CONTACT_RANGE + 2;
    let mask = 0;
    for (let i = 0; i < cars.length; i++) {
      for (let j = i + 1; j < cars.length; j++) {
        const ds = Math.abs(cars[i].s - cars[j].s);
        if (ds <= range || Math.abs(ds - TRACK_LENGTH) <= range) mask |= (1 << i) | (1 << j);
      }
    }
    return mask;
  }

  resolve(cars: Car[]): number {
    let ready = 0, hits = 0, active = false;
    const { gaps, order, shapes } = this;
    gaps.fill(-Infinity);
    // Resolve leaders first, so the third car in a queue sees the actual bumper ahead.
    order.sort((i, j) => cars[j].previousS - cars[i].previousS || i - j);
    for (let n = 1; n < cars.length; n++) {
      for (let m = 0; m < n; m++) {
        const i = Math.min(order[m], order[n]), j = Math.max(order[m], order[n]);
        const a = cars[i], b = cars[j], ds = Math.abs(b.s - a.s);
        if (ds > CONTACT_RANGE && Math.abs(ds - TRACK_LENGTH) > CONTACT_RANGE) continue;
        if (!(ready & (1 << i))) shapes[i].update(a);
        if (!(ready & (1 << j))) shapes[j].update(b);
        ready |= (1 << i) | (1 << j);
        const left = shapes[i], right = shapes[j], u = left.frame, v = right.frame;
        // Use world distance along the mean tangent. Station differences overestimate the
        // space between bumpers on the tight inner arc and XZ alone collapses on a vertical loop.
        const dx = v.x + v.bx*b.lane - u.x - u.bx*a.lane;
        const dy = v.y + v.by*b.lane - u.y - u.by*a.lane;
        const dz = v.z + v.bz*b.lane - u.z - u.bz*a.lane;
        const turn = Math.abs(u.bx*v.tx + u.by*v.ty + u.bz*v.tz);
        const grade = Math.abs(u.nx*v.tx + u.ny*v.ty + u.nz*v.tz);
        const roll = Math.abs(u.nx*v.bx + u.ny*v.by + u.nz*v.bz);
        const projected = (dx*(u.tx+v.tx) + dy*(u.ty+v.ty) + dz*(u.tz+v.tz)) * .5;
        const along = Math.abs(projected);
        const c = left.cos*right.cos + left.sin*right.sin;
        const s = Math.abs(left.cos*right.sin - left.sin*right.cos);

        const lengthA = hulls[a.id][1], lengthB = hulls[b.id][1];
        const space = along - left.length - right.length - .5 * (turn*(left.width+right.width) + grade*(left.height+right.height));
        // Let traffic merge gradually as a faster car closes on the car in front.
        const lead = Math.min(3, Math.max(a.speed,b.speed)*.10);
        if (space > lead) continue;
        const laneGap = Math.abs(b.lane - a.lane);
        const oldGap = Math.abs(b.previousLane - a.previousLane);
        const sign = Math.sign(b.lane - a.lane) || 1;
        // Project also onto each car's own side normal. Four cars angled the same way
        // have more room than a sum of axis-aligned boxes would imply.
        const width = Math.min(left.width + right.width,
          (Math.max(left.span,left.foil) + Math.max(c*right.span + s*lengthB, c*right.foil + s*.8) + sign*projected*left.sin)/left.cos,
          (Math.max(right.span,right.foil) + Math.max(c*left.span + s*lengthA, c*left.foil + s*.8) + sign*projected*right.sin)/right.cos)
          + .5 * (turn*(left.length+right.length) + roll*(left.height+right.height)) + .05;
        if (space <= 0 && laneGap < width - .05) hits |= 1 << (i*4+j);
        let gap = width;
        const following = oldGap + .15 < width && along > 3.8;
        if (space > 0) {
          gap = Math.min(width*(1-space/lead), oldGap+.12);
        } else if (following && laneGap < width) {
          const rearIndex = projected > 0 ? i : j;
          const rear = cars[rearIndex];
          rear.s = Math.max(rear.previousS, rear.s - (.025 - space));
          ready &= ~(1 << rearIndex);
          gap = Math.min(width, oldGap+.12);
        }
        gaps[i*4+j] = gaps[j*4+i] = gap;
        if (laneGap < gap) active = true;
      }
    }
    if (!active) return hits;

    // A lane-ordered chain gives the exact feasible interval for each car even when
    // a third car presses it into a rail. Keep the player's input whenever space permits.
    order.sort((i, j) => cars[i].lane - cars[j].lane || i - j);
    let scale = 1;
    for (const i of order) {
      const body = shapes[i];
      const limit = body.limit || TRACK_HALF_WIDTH - 1;
      body.low = Math.min(cars[i].lane, Math.max(-limit, cars[i].previousLane-.22));
      body.high = Math.max(cars[i].lane, Math.min(limit, cars[i].previousLane+.22));
      // At full lock four conservative envelopes can exceed the road width. Share
      // the shortage across the row instead of pushing the outside car into a neighbour.
      let span = 0;
      for (let k = order.indexOf(i)-1; k >= 0; k--) {
        const j = order[k];
        span += gaps[j*4+order[k+1]];
        if (span > 0) scale = Math.min(scale, (body.high - shapes[j].low) / span);
      }
    }
    for (const i of order) {
      const body = shapes[i];
      for (const j of order) {
        if (i === j) break;
        // An already overlapped grid must open progressively, never by snapping across the road.
        const gap = gaps[j*4+i] = Math.min(gaps[j*4+i]*scale, body.high - shapes[j].low);
        body.low = Math.max(body.low, shapes[j].low + gap);
      }
    }
    for (let k = 3; k >= 0; k--) {
      const i = order[k];
      for (let n = k+1; n < 4; n++) {
        const j = order[n];
        shapes[i].high = Math.min(shapes[i].high, shapes[j].high - gaps[i*4+j]);
      }
    }
    const player = shapes[0];
    player.low = player.high = Math.max(player.low, Math.min(player.high, cars[0].lane));
    for (let k = order.indexOf(0)-1; k >= 0; k--) {
      const i = order[k];
      for (let n = k+1; n < 4; n++) {
        const j = order[n];
        shapes[i].high = Math.min(shapes[i].high, shapes[j].high - gaps[i*4+j]);
      }
    }
    for (const i of order) {
      const body = shapes[i];
      cars[i].lane = Math.max(body.low, Math.min(body.high, cars[i].lane));
      for (let j = order.indexOf(i)+1; j < 4; j++) {
        const next = order[j];
        shapes[next].low = Math.max(shapes[next].low, cars[i].lane + gaps[i*4+next]);
      }
    }
    return hits;
  }
}
