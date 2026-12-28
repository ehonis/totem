// The gradient backgrounds: one WebGL2 fragment shader each. A scene works out each pixel's
// place in its colour list and `ramp` blends the colour in OKLab, so the middle stays bright.
// Everything else is transparent, so a scene fades into whatever background the page has.
import { toRgb } from './math'
import type { Layout } from './geometry'
import type { Scene } from './scenes'

const COMMON = `#version 300 es
precision highp float;
precision highp int; // or a phone GPU may cut the hash to 16 bits
uniform vec2 size;   // CSS px
uniform float scale; // device px per CSS px
uniform float time;
uniform float low;   // 1 in an open chat, where only the bottom of the canvas shows
uniform float mirrored; // 1 to run right to left
uniform vec3 list[6];
out vec4 color;

float hash(vec2 p) {
  uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  n = (n ^ (n >> 15)) * 2246822519u;
  return float(n ^ (n >> 13)) / 4294967295.0;
}
float slope(vec2 i, vec2 d) { float a = hash(i) * 6.2831853; return dot(vec2(cos(a), sin(a)), d); }
// Gradient noise around 0.5: lumps with no grid showing through.
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return 0.5 + 0.72 * mix(mix(slope(i, f), slope(i + vec2(1, 0), f - vec2(1, 0)), u.x),
                          mix(slope(i + vec2(0, 1), f - vec2(0, 1)), slope(i + vec2(1, 1), f - vec2(1, 1)), u.x), u.y);
}
vec3 ramp(float t) {
  t = clamp(t, 0.0, 1.0) * 5.0;
  int i = min(int(t), 4);
  vec3 c = mix(list[i], list[i + 1], t - float(i));
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  c = vec3(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
          -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
          -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
// Clear at both dark ends of the list.
float cover(float t) { return smoothstep(0.0, 0.17, t) * (1.0 - smoothstep(0.86, 1.0, t)); }
// This pixel, in CSS px from the bottom of the side the scene runs from.
vec2 spot() { vec2 p = gl_FragCoord.xy / scale; return vec2(mix(p.x, size.x - p.x, mirrored), p.y); }
// The scene's top edge, in px from the bottom: one long swell and a shorter, faster one, both travelling.
float swell(float x) {
  float rise = mix(size.y * 0.33, 92.0, low), tall = mix(size.y * 0.1, 24.0, low);
  float a = x / 190.0 - time * 0.42;
  return rise + tall * sin(a - 0.35 * sin(a)) + tall * 0.42 * sin(x / 88.0 - time * 0.63 + 1.3);
}
// How far down from that edge a pixel is: 0 at the edge, 1 at the bottom of the page.
float depth(vec2 p) { return 1.0 - p.y / swell(p.x); }
void show(vec3 c, float a) {
  // Under a visible step of noise, so the dark parts do not band.
  c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  a = clamp(a, 0.0, 1.0) * 0.58; // subtle, without washing the colours out
  color = vec4(clamp(c, 0.0, 1.0) * a, a);
}
`

const SHADERS = {
  // A fade up from the horizon in grain that scatters the colours into each other.
  sunrise: `
void main() {
  vec2 p = spot();
  float t = depth(p) * 0.62;
  t += (hash(floor(p / 1.25)) - 0.5) * 0.24 * smoothstep(0.0, 0.2, t);
  show(ramp(t), smoothstep(0.0, 0.24, t));
}`,
  // The list repeated in wide bands, bent by noise into loops and pools.
  chrome: `
void main() {
  vec2 p = spot();
  float t = depth(p);
  if (t < -0.05) { color = vec4(0.0); return; }
  // Measured from the swell and stretched along it, so the folds run with the wave.
  float zoom = clamp(size.x / 900.0, 0.5, 1.0); // smaller in a narrow window, or one band fills it
  vec2 q = vec2(p.x / 900.0, (p.y - swell(p.x)) / 300.0) / zoom - vec2(time * 0.03, 0.0);
  vec2 w = vec2(noise(q * vec2(1.0, 0.7) + vec2(3.1, time * 0.03)), noise(q * vec2(1.3, 0.8) + vec2(17.4, 40.0 - time * 0.025))) - 0.5;
  vec2 r = vec2(noise(q + 2.3 * w + vec2(8.3, 2.8)), noise(q + 2.3 * w + vec2(1.7, time * 0.02))) - 0.5;
  float n = noise(q * vec2(0.8, 0.6) + 2.0 * r + vec2(7.0, 5.0));
  float f = fract((swell(p.x) - p.y) / (260.0 * zoom) + n * 4.6);
  // A third of each repeat is clear, the strong colours are wide, the palest is a thin line.
  float k = f < 0.34 ? 0.0 : f < 0.84 ? 0.62 * smoothstep(0.34, 0.8, f) : f < 0.92 ? mix(0.62, 0.8, (f - 0.84) / 0.08) : mix(0.8, 1.0, (f - 0.92) / 0.08);
  float body = smoothstep(-0.05, 0.4, t);
  show(ramp(k), body * cover(k));
}`,
  // Satin lying loose: a few wide folds along the swell, lit from above.
  silk: `
float fold(vec2 p) {
  vec2 q = p / vec2(420.0, 210.0) + vec2(-time * 0.045, 0.0);
  float n = noise(q + vec2(5.0, time * 0.03)), m = noise(q * vec2(1.6, 1.2) + n * 2.2 + 9.0);
  return sin((swell(p.x) - p.y) / 46.0 + n * 9.0 + m * 6.0 + p.x / 240.0) * 0.5 + 0.5;
}
void main() {
  vec2 p = spot();
  if (depth(p) < -0.12) { color = vec4(0.0); return; }
  float h = fold(p), rise = (h - fold(p + vec2(1.2, 3.0))) * 5.0;
  float t = depth(p) + (h - 0.5) * 0.24;
  float light = clamp(0.86 + rise * 0.8, 0.34, 1.25);
  float shine = pow(clamp(rise * 1.5, 0.0, 1.0), 3.0) * 0.16;
  show(ramp(t * 0.56) * light + shine, smoothstep(0.0, 0.2, t));
}`,
}

/** sRGB hex to OKLab. */
function lab(hex: string) {
  const [r, g, b] = toRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ]
}

export function gradientPainter(gl: WebGL2RenderingContext, { name, colors, mirrored }: Scene & { name: keyof typeof SHADERS }) {
  if (gl.isContextLost()) return
  const program = gl.createProgram()!
  const add = (type: number, source: string) => {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    return shader
  }
  add(gl.VERTEX_SHADER, `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`)
  const body = add(gl.FRAGMENT_SHADER, COMMON + SHADERS[name])
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    if (!gl.isContextLost()) console.warn(`Chat background "${name}" did not compile`, gl.getShaderInfoLog(body))
    return
  }
  gl.useProgram(program)
  const at = (uniform: string) => gl.getUniformLocation(program, uniform)
  gl.uniform3fv(at('list'), colors.flatMap(lab))
  gl.uniform1f(at('mirrored'), mirrored ? 1 : 0)
  const [size, scale, time, low] = ['size', 'scale', 'time', 'low'].map(at)
  return {
    resize(width: number, height: number, ratio: number, layout: Layout) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.uniform2f(size, width, height)
      gl.uniform1f(scale, ratio)
      gl.uniform1f(low, layout === 'chat' ? 1 : 0)
    },
    paint(now: number) {
      gl.uniform1f(time, now)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}
