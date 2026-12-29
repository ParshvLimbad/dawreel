// Canvas filters for engines that lack them (Safari's, which the Mac app runs on). The colors go through the
// same matrices CSS uses and the blur is a two-pass Gaussian, all on the GPU.
const native = 'filter' in OffscreenCanvasRenderingContext2D.prototype && !new URLSearchParams(location.search).has('nofilter');

// Rows of a 3x3 color matrix plus an offset.
const COLOR = {
  brightness: (v) => [v, 0, 0, 0, v, 0, 0, 0, v, 0],
  contrast: (v) => [v, 0, 0, 0, v, 0, 0, 0, v, 0.5 - v / 2],
  saturate: (v) => [0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v, 0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v, 0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v, 0],
  grayscale: (v) => { const k = 1 - v; return [0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k, 0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k, 0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k, 0]; },
  sepia: (v) => { const k = 1 - v; return [0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0]; },
  'hue-rotate': (deg) => {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    return [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0];
  },
};

let gl = null, use = null;
function setup() {
  gl = new OffscreenCanvas(16, 16).getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
  if (!gl || gl.isContextLost()) { gl = null; return; }
  const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, `#version 300 es\nprecision highp float;\n${text}`); gl.compileShader(s); return s; };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, 'out vec2 p; void main() { p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(p * 2.0 - 1.0, 0, 1); }'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `in vec2 p; out vec4 o; uniform sampler2D t; uniform mat3 m[6]; uniform float add[6]; uniform int n; uniform vec2 dir; uniform float sigma;
    void main() {
      vec3 c;
      if (sigma > 0.0) {
        float all = 0.0; c = vec3(0); int r = int(ceil(sigma * 3.0));
        for (int i = -r; i <= r; i++) { float w = exp(-float(i * i) / (2.0 * sigma * sigma)); c += texture(t, p + dir * float(i)).rgb * w; all += w; }
        c /= all;
      } else c = texture(t, p).rgb;
      for (int i = 0; i < n; i++) c = clamp(c * m[i] + add[i], 0.0, 1.0);
      o = vec4(c, 1);
    }`));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Filter: ${gl.getProgramInfoLog(program)}`);
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  use = Object.fromEntries(['m', 'add', 'n', 'dir', 'sigma'].map((k) => [k, gl.getUniformLocation(program, k)]));
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
}

// The same without a GPU. Slow, but the reel still comes out right.
export function byHand(ctx, css) {
  const w = ctx.canvas.width, h = ctx.canvas.height, image = ctx.getImageData(0, 0, w, h), d = image.data;
  for (const [, name, value] of css.matchAll(/([a-z-]+)\(([-\d.e]+)/g)) {
    if (name !== 'blur') {
      const m = COLOR[name](Number(value)), add = m[9] * 255;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        d[i] = r * m[0] + g * m[1] + b * m[2] + add; d[i + 1] = r * m[3] + g * m[4] + b * m[5] + add; d[i + 2] = r * m[6] + g * m[7] + b * m[8] + add;
      }
      continue;
    }
    const sigma = Number(value), reach = Math.ceil(sigma * 3), k = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma))), all = k.reduce((a, b) => a + b);
    for (const [step, count, line, lines] of [[4, w, w * 4, h], [w * 4, h, 4, w]]) {
      const was = d.slice();
      for (let l = 0; l < lines; l++) for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let n = -reach; n <= reach; n++) sum += was[l * line + Math.min(count - 1, Math.max(0, i + n)) * step + c] * k[n + reach];
        d[l * line + i * step + c] = sum / all;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
}

// Runs the whole canvas through the filter.
export function shade(ctx, css) {
  if (!gl || gl.isContextLost()) setup();
  if (!gl) { byHand(ctx, css); return; }
  const w = ctx.canvas.width, h = ctx.canvas.height, colors = [];
  let sigma = 0;
  for (const [, name, value] of css.matchAll(/([a-z-]+)\(([-\d.e]+)/g)) if (name === 'blur') sigma = Number(value); else colors.push(COLOR[name](Number(value)));
  if (gl.canvas.width !== w || gl.canvas.height !== h) { gl.canvas.width = w; gl.canvas.height = h; }
  gl.viewport(0, 0, w, h);
  const pass = (source, n, blur, dx, dy) => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.uniform1i(use.n, n); gl.uniform1f(use.sigma, blur); gl.uniform2f(use.dir, dx, dy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'copy'; ctx.drawImage(gl.canvas, 0, 0); ctx.restore();
  };
  if (colors.length) { gl.uniformMatrix3fv(use.m, false, colors.flatMap((c) => c.slice(0, 9))); gl.uniform1fv(use.add, colors.map((c) => c[9])); }
  pass(ctx.canvas, colors.length, sigma, 1 / w, 0);
  if (sigma) pass(ctx.canvas, 0, sigma, 0, 1 / h);
}

// Draws through a CSS filter. What is drawn has to cover the whole canvas.
export function filtered(ctx, css, draw) {
  if (!native) { draw(); shade(ctx, css); return; }
  ctx.filter = css; draw(); ctx.filter = 'none';
}
