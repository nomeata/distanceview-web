// WebGL: draw the map texture on a mesh and move every vertex to (travel time, bearing).
const VS = `#version 300 es
in float t; in float turn; uniform int W; uniform vec2 origin, view, size, half_; uniform float cell, geo, time, morph, far, route;
out vec2 uv; out float vt; out vec2 ground;
void main(){
  vec2 g = vec2(gl_VertexID % W, gl_VertexID / W) + .5;
  vec2 d = g * cell - origin;                       // metres
  float a = turn * route;                           // from compass direction to direction of the route
  vec2 n = mat2(cos(a), sin(a), -sin(a), cos(a)) * normalize(d + 1e-4);
  vec2 p = mix(d * geo, n * t * time, morph) + view;
  uv = g / size; vt = t; ground = d;
  p = p / half_ - 1.;
  gl_Position = vec4(p.x, -p.y, clamp(t / far, 0., 1.) * 1.8 - .9, 1.); // quickest place on top
}`;
const FS = `#version 300 es
precision highp float;
in vec2 uv; in float vt; in vec2 ground; out vec4 o;
uniform sampler2D map; uniform sampler2D cover; uniform float ring, tear, geo, folds, pxw;
void main(){
  if (texture(cover, uv).r < .5) discard;
  vec2 a = dFdx(ground), b = dFdy(ground);          // metres per pixel
  float q = dot(a,a) + dot(b,b), det = abs(a.x*b.y - a.y*b.x);
  float least = sqrt(max(0., (q - sqrt(max(0., q*q - 4.*det*det))) / 2.));
  if (least * tear < pxw / geo) discard;            // stretched more than tear times: rip here
  vec3 c = texture(map, uv).rgb;
  if (folds > 0. && !gl_FrontFacing) c = mix(c, vec3(.36,.30,.42), .45 * folds);
  float r = vt / ring, w = fwidth(r), l = abs(fract(r + .5) - .5) / max(w, 1e-5);
  if (r > .5 && w < .4) c = mix(vec3(.80,.09,.13), c, clamp(l - .6, 0., 1.));
  o = vec4(c, 1.);
}`;

export class Warp {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error('This page needs WebGL 2.');
    this.canvas = canvas;
    const p = this.p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 't'); gl.bindAttribLocation(p, 1, 'turn'); gl.linkProgram(p); gl.useProgram(p);
    this.u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; this.u[n] = gl.getUniformLocation(p, n); }
    this.map = gl.createTexture(); this.cover = gl.createTexture(); this.vb = gl.createBuffer(); this.ib = gl.createBuffer(); this.tb = gl.createBuffer();
    gl.enable(gl.DEPTH_TEST);
  }
  scene({ W, H, texture }) {
    const gl = this.gl; this.W = W; this.H = H;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (Math.max(texture.width, texture.height) > max) {
      const s = max / Math.max(texture.width, texture.height), c = document.createElement('canvas');
      c.width = texture.width * s; c.height = texture.height * s; c.getContext('2d').drawImage(texture, 0, 0, c.width, c.height); texture = c;
    }
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.map);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w, gl.CLAMP_TO_EDGE);
    const ix = new Uint32Array((W - 1) * (H - 1) * 6); let k = 0;
    for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
      const i = y * W + x; ix[k++] = i; ix[k++] = i + W; ix[k++] = i + 1; ix[k++] = i + 1; ix[k++] = i + W; ix[k++] = i + W + 1;
    }
    this.count = k;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW);
  }
  times(T, cover, turn) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vb); gl.bufferData(gl.ARRAY_BUFFER, T.subarray(0, this.W * this.H), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
    if (turn) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tb); gl.bufferData(gl.ARRAY_BUFFER, turn, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
    } else { gl.disableVertexAttribArray(1); gl.vertexAttrib1f(1, 0); }
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.cover); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const one = !cover;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, one ? 1 : this.W, one ? 1 : this.H, 0, gl.RED, gl.UNSIGNED_BYTE, one ? new Uint8Array([255]) : cover.map(v => v * 255));
    for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w, gl.CLAMP_TO_EDGE);
  }
  /** v: {cx, cy, geo, time} in CSS pixels; geo = px per metre, time = px per minute */
  draw(v, { ox, oy, cell, morph, ring, tear, far, route }) {
    const gl = this.gl, c = this.canvas, w = c.clientWidth, h = c.clientHeight, u = this.u;
    gl.viewport(0, 0, c.width, c.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1i(u.W, this.W); gl.uniform2f(u.size, this.W, this.H); gl.uniform1f(u.cell, cell); gl.uniform2f(u.origin, ox, oy);
    gl.uniform2f(u.view, v.cx, v.cy); gl.uniform1f(u.geo, v.geo); gl.uniform1f(u.time, v.time);
    gl.uniform2f(u.half_, w / 2, h / 2);
    gl.uniform1f(u.morph, morph); gl.uniform1f(u.far, far); gl.uniform1f(u.route, route); gl.uniform1f(u.ring, ring); gl.uniform1f(u.tear, tear);
    gl.uniform1f(u.folds, morph); gl.uniform1f(u.pxw, w / c.width);
    gl.uniform1i(u.map, 0); gl.uniform1i(u.cover, 1);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
  }
}
