/** Small grey copies of big pictures, for the tracker: made on the graphics card, and fetched from it without waiting. */
import type { Gray } from '../track';

const VERT = `#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;
// one spot of the result carries four grey pixels, each the middle of the sixteen or so picture pixels it stands for
const FRAG = `#version 300 es
precision highp float;uniform sampler2D t;uniform vec2 size;out vec4 o;
float g(vec2 p){vec2 q=.25/size,c=p/size;vec3 s=texture(t,c+q).rgb+texture(t,c-q).rgb+texture(t,c+vec2(q.x,-q.y)).rgb+texture(t,c+vec2(-q.x,q.y)).rgb;return dot(s,vec3(.0752,.1475,.0273));}
void main(){vec2 p=vec2(floor(gl_FragCoord.x)*4.,gl_FragCoord.y);o=vec4(g(p+vec2(.5,0.)),g(p+vec2(1.5,0.)),g(p+vec2(2.5,0.)),g(p+vec2(3.5,0.)));}`;

export interface Glances {
  /** Starts on a picture. Two may be under way: `slot` 0 and 1. */
  put(src: CanvasImageSource, slot: 0 | 1): void;
  take(slot: 0 | 1): Gray;
  dispose(): void;
}

/** `w` is a multiple of four. Uses a drawing canvas where this isn't to be had. */
export function glances(w: number, h: number): Glances {
  try {
    return onCard(w, h);
  } catch {
    return onCanvas(w, h);
  }
}

function onCard(w: number, h: number): Glances {
  const c = document.createElement('canvas');
  c.width = w / 4;
  c.height = h;
  const gl = c.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: false, depth: false });
  if (!gl) throw new Error('no WebGL 2');
  const shader = (type: number, text: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('shader');
  gl.useProgram(p);
  gl.uniform2f(gl.getUniformLocation(p, 'size'), w, h);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(p, 'a');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.viewport(0, 0, w / 4, h);
  const boxes = [0, 1].map(() => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h, gl.STREAM_READ);
    return b;
  });
  let canvas: Glances | null = null;
  return {
    put(src, slot) {
      if (!canvas) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, boxes[slot]);
        gl.readPixels(0, 0, w / 4, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.flush();
        if (!gl.isContextLost()) return;
        canvas = onCanvas(w, h);
      }
      canvas.put(src, slot);
    },
    take(slot) {
      if (canvas) return canvas.take(slot);
      const data = new Uint8Array(w * h);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, boxes[slot]);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
      return { data, w, h };
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

function onCanvas(w: number, h: number): Glances {
  const pens = [0, 1].map(() => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c.getContext('2d', { willReadFrequently: false })!;
  });
  return {
    put(src, slot) {
      pens[slot].drawImage(src, 0, 0, w, h);
    },
    take(slot) {
      const d = pens[slot].getImageData(0, 0, w, h).data;
      const data = new Uint8Array(w * h);
      for (let i = 0, o = 0; i < data.length; i++, o += 4) data[i] = (d[o] * 77 + d[o + 1] * 151 + d[o + 2] * 28) >> 8;
      return { data, w, h };
    },
    dispose() {
      pens.forEach((x) => (x.canvas.width = 0));
    },
  };
}
