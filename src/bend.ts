/**
 * Stretching the 3D car into another: how far the bumpers reach past the wheels, how high the window line and the
 * roof are, how wide it is, and where the cabin sits between the wheels. The wheels stay put (in a picture only
 * proportions show, so the wheelbase can be "1"). The same sum runs in the vertex shader (`BEND_GLSL`). Car frame as in pose.ts.
 */
import type { V3 } from './pose';

/** Places on the 3D car: along it (nose, axles, the side window's two tips, tail) and up it (window line, roof), metres. */
export interface Body {
  nose: number;
  axleF: number;
  winF: number;
  winR: number;
  axleR: number;
  tail: number;
  belt: number;
  roof: number;
}

/** Factors (1 = as the 3D model): front and rear overhang, height of the window line and of the roof, width. Metres (0): the window's front and rear tip moved rearward. */
export interface Bend {
  front: number;
  rear: number;
  belt: number;
  roof: number;
  width: number;
  cabF: number;
  cabR: number;
}

export const noBend: Bend = { front: 1, rear: 1, belt: 1, roof: 1, width: 1, cabF: 0, cabR: 0 };

export const BEND_KEYS = ['front', 'rear', 'belt', 'roof', 'width', 'cabF', 'cabR'] as const;
const mix = (a: number, b: number, t: number) => a + (b - a) * Math.max(0, Math.min(1, t));

export function bendPoint(p: V3, b: Body, k: Bend): V3 {
  // the cabin slides over a body that stays with its wheels: nothing at the sills, all of it from the window line up
  const slide = p[0] < b.winF ? mix(0, k.cabF, (p[0] - b.nose) / (b.winF - b.nose)) : p[0] < b.winR ? mix(k.cabF, k.cabR, (p[0] - b.winF) / (b.winR - b.winF)) : mix(k.cabR, 0, (p[0] - b.winR) / (b.tail - b.winR));
  const x0 = p[0] + slide * Math.max(0, Math.min(1, (p[1] / b.belt - 0.45) / 0.5));
  const x = x0 < b.axleF ? b.axleF + (x0 - b.axleF) * k.front : x0 > b.axleR ? b.axleR + (x0 - b.axleR) * k.rear : x0;
  const B = b.belt * k.belt;
  const R = b.roof * k.roof;
  const y = p[1] <= b.belt ? p[1] * k.belt : B + ((p[1] - b.belt) * (R - B)) / (b.roof - b.belt);
  return [x, y, p[2] * k.width];
}

/** The place on the 3D car that `bendPoint` puts at `q`. */
export function unbendPoint(q: V3, b: Body, k: Bend): V3 {
  const B = b.belt * k.belt;
  const R = b.roof * k.roof;
  const y = q[1] <= B ? q[1] / k.belt : b.belt + ((q[1] - B) * (b.roof - b.belt)) / (R - B);
  const g = Math.max(0, Math.min(1, (y / b.belt - 0.45) / 0.5));
  const x1 = q[0] < b.axleF ? b.axleF + (q[0] - b.axleF) / k.front : q[0] > b.axleR ? b.axleR + (q[0] - b.axleR) / k.rear : q[0];
  let x = x1;
  for (let i = 0; i < 30; i++) {
    const slide = x < b.winF ? mix(0, k.cabF, (x - b.nose) / (b.winF - b.nose)) : x < b.winR ? mix(k.cabF, k.cabR, (x - b.winF) / (b.winR - b.winF)) : mix(k.cabR, 0, (x - b.winR) / (b.tail - b.winR));
    const n = x1 - slide * g;
    if (Math.abs(n - x) < 1e-6)
      break;
    x = n;
  }
  return [x, y, q[2] / k.width];
}

export const BEND_GLSL = `uniform vec4 bodyA,bodyB,bendA;uniform vec3 bendB;
vec3 bend(vec3 p){float s=p.x<bodyA.y?mix(0.,bendB.y,clamp((p.x-bodyA.x)/(bodyA.y-bodyA.x),0.,1.)):p.x<bodyA.z?mix(bendB.y,bendB.z,(p.x-bodyA.y)/(bodyA.z-bodyA.y)):mix(bendB.z,0.,clamp((p.x-bodyA.z)/(bodyA.w-bodyA.z),0.,1.));
p.x+=s*clamp((p.y/bodyB.z-.45)/.5,0.,1.);p.x=p.x<bodyB.x?bodyB.x+(p.x-bodyB.x)*bendA.x:p.x>bodyB.y?bodyB.y+(p.x-bodyB.y)*bendA.y:p.x;
float B=bodyB.z*bendA.z,R=bodyB.w*bendA.w;p.y=p.y<=bodyB.z?p.y*bendA.z:B+(p.y-bodyB.z)*(R-B)/(bodyB.w-bodyB.z);p.z*=bendB.x;return p;}`;
