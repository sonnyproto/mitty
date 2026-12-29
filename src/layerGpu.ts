import { contain, type Plane } from "./layerScene";

type Source = HTMLVideoElement | HTMLImageElement;
type Input = { source: Source; plane: Plane };

const vertex = `#version 300 es
uniform vec4 box;
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 point = box.xy + (uv - 0.5) * box.zw;
  gl_Position = vec4(point * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D picture;
in vec2 uv;
out vec4 pixel;
void main() {
  pixel = texture(picture, uv);
}`;

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  if (!program) throw new Error("WebGL program unavailable");
  try {
    function attach(kind: number, code: string) {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error("WebGL shader unavailable");
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program!, shader);
      gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER, vertex);
    attach(gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("WebGL shader link failed");
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    // PNG textures and coverage at scaled edges both need premultiplied blending.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return program;
  } catch (err) {
    gl.deleteProgram(program);
    throw err;
  }
}

type Slot = {
  texture: WebGLTexture;
  width: number;
  height: number;
  dirty: boolean;
  release: () => void;
};

// The DOM planes stay mounted under one opaque surface. If the context is
// lost, a texture is too large, or a source is not origin-clean, hiding the
// surface restores the original players immediately, at their current times.
export class LayerGpu {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private box: WebGLUniformLocation | null;
  private slots = new Map<Source, Slot>();
  private inputs: Input[] = [];
  private resize: ResizeObserver;
  private canvas: HTMLCanvasElement;
  private pending = 0;
  private lastDraw = 0;
  private disposed = false;
  private maxSize: number;
  private fail: (reason: string) => void;
  private frames = 0;
  private uploads = 0;

  constructor(canvas: HTMLCanvasElement, fail: (reason: string) => void) {
    const gl = canvas.getContext("webgl2", {
      alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.canvas = canvas;
    this.fail = fail;
    this.program = createProgram(gl);
    this.box = gl.getUniformLocation(this.program, "box");
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.resize = new ResizeObserver(this.draw);
    this.resize.observe(canvas.parentElement!);
    canvas.addEventListener("webglcontextlost", this.lost);
  }

  private lost = () => this.fail("WebGL context lost");

  state() {
    return {
      mode: this.canvas.hidden ? "dom" : "webgl2",
      frames: this.frames, uploads: this.uploads, textures: this.slots.size,
    };
  }

  setScene(inputs: Input[]) {
    this.inputs = inputs;
    const visible = new Set(inputs.map(input => input.source));
    for (const [source, slot] of this.slots) {
      if (visible.has(source)) continue;
      slot.release();
      this.slots.delete(source);
    }
    for (const source of visible) {
      if (!this.slots.has(source)) this.slots.set(source, this.watch(source));
    }
    this.draw();
  }

  private watch(source: Source): Slot {
    const gl = this.gl;
    const video = source instanceof HTMLVideoElement ? source : null;
    if (video && !video.requestVideoFrameCallback) throw new Error("Video frame callbacks unavailable");
    const texture = gl.createTexture();
    if (!texture) throw new Error("Texture allocation failed");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    let callback = 0;
    const update = () => {
      slot.dirty = true;
      this.draw();
    };
    const decoded = () => {
      if (!this.slots.has(source)) return;
      slot.dirty = true;
      // Coalesce callbacks from multiple decoders into one composition.
      if (!this.pending) this.pending = requestAnimationFrame(this.draw);
      callback = video!.requestVideoFrameCallback(decoded);
    };
    const wake = () => {
      // WKWebView can suspend frame callbacks in a background window.
      if (performance.now() - this.lastDraw > 200) update();
    };
    const unavailable = () => { this.canvas.hidden = true; };
    const slot: Slot = {
      texture, width: 0, height: 0, dirty: true,
      release: () => {
        if (video) video.cancelVideoFrameCallback(callback);
        source.removeEventListener("load", update);
        source.removeEventListener("loadeddata", update);
        source.removeEventListener("seeked", update);
        source.removeEventListener("timeupdate", wake);
        source.removeEventListener("error", unavailable);
        gl.deleteTexture(texture);
      },
    };
    source.addEventListener("load", update);
    source.addEventListener("loadeddata", update);
    source.addEventListener("seeked", update);
    source.addEventListener("timeupdate", wake);
    source.addEventListener("error", unavailable);
    if (video) callback = video.requestVideoFrameCallback(decoded);
    return slot;
  }

  private draw = () => {
    if (this.disposed) return;
    if (this.pending) cancelAnimationFrame(this.pending);
    this.pending = 0;
    const { gl, canvas, inputs } = this;
    if (!inputs.length || inputs.some(({ source }) => source instanceof HTMLVideoElement
      ? source.error || source.readyState < 2 : !source.complete || !source.naturalWidth)) {
      canvas.hidden = true;
      return;
    }
    try {
      const parent = canvas.parentElement!;
      const width = Math.max(1, Math.round(parent.clientWidth * devicePixelRatio));
      const height = Math.max(1, Math.round(parent.clientHeight * devicePixelRatio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Rust supplies back-to-front order. Never sort by ID or recreate a
      // texture for a placement gesture, a fade or a repeated frame.
      for (const { source, plane } of inputs) {
        const slot = this.slots.get(source)!;
        gl.bindTexture(gl.TEXTURE_2D, slot.texture);
        if (slot.dirty) {
          const w = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
          const h = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
          if (w !== slot.width || h !== slot.height) {
            if (Math.max(w, h) > this.maxSize) throw new Error("Layer exceeds texture size");
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
            if (gl.getError() !== gl.NO_ERROR) throw new Error("Texture upload failed");
            slot.width = w;
            slot.height = h;
          } else {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
          }
          slot.dirty = false;
          this.uploads++;
        }
        const box = contain(plane.box, slot.width, slot.height);
        gl.uniform4f(this.box, box.x, box.y, box.width, box.height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      this.lastDraw = performance.now();
      this.frames++;
      canvas.hidden = false;
    } catch (err) {
      this.fail(String(err));
    }
  };

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.hidden = true;
    this.resize.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.lost);
    cancelAnimationFrame(this.pending);
    for (const slot of this.slots.values()) slot.release();
    this.slots.clear();
    this.inputs = [];
    this.gl.deleteProgram(this.program);
    // Deleting textures alone still consumes a WebGL context. Wait for DOM
    // removal so Strict Mode's immediate effect replay can reuse the canvas.
    queueMicrotask(() => {
      if (!this.canvas.isConnected) this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    });
  }
}
