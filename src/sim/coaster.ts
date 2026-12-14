/** Local sculpture coordinates are (outboard across the coils, elevation, forward from the trough). */
type Point = readonly [number, number, number];
const TAU = Math.PI * 2;
export const COASTER = {
  entry: 800, first: 874, second: 1039, transfer: 1229, third: 1361,
  flare: 1485, takeoff: 1501, landing: 1566, end: 1700, heading: .74,
} as const;
export const COASTER_PADS = [886, 974, 1053, 1146, 1375] as const;
const trough = 4.5, spacing = 17, qRadius = 27.5, qAngle = 250 * Math.PI / 180;
const qStart = 144, qEnd = qStart + qRadius * Math.sin(qAngle);
const qHeight = trough + qRadius * (1 - Math.cos(qAngle));
const ease = (t: number) => t*t*(3-2*t);

function bezier(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const k = 1-t, p = k*k*k, q = 3*k*k*t, r = 3*k*t*t, s = t*t*t;
  return [p*a[0]+q*b[0]+r*c[0]+s*d[0], p*a[1]+q*b[1]+r*c[1]+s*d[1], p*a[2]+q*b[2]+r*c[2]+s*d[2]];
}

type Piece = { start: number; end: number; at: (t: number) => Point; loop?: number };
const pieces: Piece[] = [
  { start: COASTER.entry, end: COASTER.first, at: t => [0, 12+(trough-12)*ease(t)+7*Math.sin(Math.PI*t)**2, -70*(1-t)] },
  ...[26,30].map((radius,i) => ({
    start: i ? COASTER.second : COASTER.first, end: i ? COASTER.transfer : COASTER.second, loop: i+1,
    at: (t: number): Point => [spacing*(i+ease(t)), trough+radius*(1-Math.cos(TAU*t)), radius*Math.sin(TAU*t)],
  })),
  // Turn outboard over the bay to put the C-loop in a perpendicular plane. Its return faces the two bores.
  { start: COASTER.transfer, end: COASTER.third, at: t =>
    bezier([34,trough,0],[34,trough,54],[91,trough,-12],[qStart,trough,-12],t) },
  { start: COASTER.third, end: COASTER.flare, loop: 3, at: t =>
    [qStart+qRadius*Math.sin(qAngle*t),trough+qRadius*(1-Math.cos(qAngle*t)),-12+12*ease(t)] },
  { start: COASTER.flare, end: COASTER.takeoff, at: t =>
    bezier([qEnd,qHeight,0],[qEnd+6*Math.cos(qAngle),qHeight+6*Math.sin(qAngle),0],[111,36.15,0],[104,36,0],t) },
  { start: COASTER.takeoff, end: COASTER.landing, at: t => [104-65*t,36-6*t+4.6*t*(1-t),0] },
  { start: COASTER.landing, end: COASTER.end, at: t => {
    const d = t*(COASTER.end-COASTER.landing);
    // Round the first six metres of the receiving lip. The bridge through both bores is level.
    return [39-d,30-(d<6 ? (10.6/65)*d*(1-d/6)**2 : 0),0];
  } },
];

export interface CoasterPoint { a: number; y: number; f: number; upA: number; upY: number; upF: number; roll: number; progress: number }

/** Resample by travelled 3D distance, including when the tangent is perfectly vertical. */
export function buildCoaster(): CoasterPoint[] {
  const table: CoasterPoint[] = [];
  for (const piece of pieces) {
    const count = 512;
    const arc = new Float64Array(count+1);
    let previous = piece.at(0);
    for (let i=1; i<=count; i++) {
      const p = piece.at(i/count);
      arc[i] = arc[i-1]+Math.hypot(p[0]-previous[0],p[1]-previous[1],p[2]-previous[2]);
      previous = p;
    }
    let k=1;
    for (let s=piece.start; s<=piece.end; s++) {
      const length = arc[count]*(s-piece.start)/(piece.end-piece.start);
      while (k<count && arc[k]<length) k++;
      const t = (k-1+(length-arc[k-1])/(arc[k]-arc[k-1]))/count;
      const [a,y,f] = piece.at(t);
      const angle = (piece.loop===3 ? qAngle : TAU)*t;
      const radial = piece.loop ? -Math.sin(angle) : 0;
      // Unwind around the tangent after the third inversion, before the descending launch lip.
      const roll = piece.loop===3 ? Math.PI*ease(Math.max(0,Math.min(1,(angle-Math.PI*1.02)/(qAngle-Math.PI*1.02)))) : 0;
      table[s-COASTER.entry] = {a,y,f,upA:piece.loop===3 ? radial : 0, upY:piece.loop ? Math.cos(angle) : 1,
        upF:piece.loop===3 ? 0 : radial, roll, progress:piece.loop ? t : 0};
    }
  }
  return table;
}
