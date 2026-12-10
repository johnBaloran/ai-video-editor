/**
 * Grades a video frame on the GPU: the frame is a 2D texture, the grade a 3D LUT texture
 * (the same data export writes to a .cube file for FFmpeg's lut3d), looked up with trilinear
 * filtering like lut3d's. The result is a canvas the program viewer draws like a video frame.
 */
import { compileLut, LUT_SIZE } from '../../../../shared/colour/grade';
import type { ColourParams, LutSource } from '../../../../shared/colour/grade';

const VERTEX = `#version 300 es
in vec2 position;
out vec2 uv;
void main() {
  uv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D frame;
uniform sampler3D lut;
uniform float lutScale;
uniform float lutOffset;
in vec2 uv;
out vec4 colour;
void main() {
  vec4 texel = texture(frame, uv);
  // Sample LUT texel centres: grid point i sits at (i + 0.5) / N. The canvas is premultiplied,
  // so the graded colour is scaled by alpha (video is opaque: alpha 1).
  vec3 graded = texture(lut, texel.rgb * lutScale + lutOffset).rgb;
  colour = vec4(graded * texel.a, texel.a);
}`;

/** Most LUTs to keep compiled (one per distinct grade on screen recently). */
const CACHE_LIMIT = 8;

export class GradeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly frameTexture: WebGLTexture;
  private readonly lutTexture: WebGLTexture;
  private loadedLut = '';
  private readonly luts = new Map<string, Float32Array>();

  /** Null when WebGL 2 isn't available: the viewer then shows clips ungraded. */
  static create(): GradeRenderer | null {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      // Transparent PNGs keep their transparency through the grade.
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (gl === null) {
      return null;
    }
    const program = link(gl);
    const frameTexture = gl.createTexture();
    const lutTexture = gl.createTexture();
    if (program === null) {
      return null;
    }
    return new GradeRenderer(canvas, gl, program, frameTexture, lutTexture);
  }

  private constructor(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    frameTexture: WebGLTexture,
    lutTexture: WebGLTexture,
  ) {
    this.canvas = canvas;
    this.gl = gl;
    this.frameTexture = frameTexture;
    this.lutTexture = lutTexture;

    gl.useProgram(program);
    // One quad covering the viewport.
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, frameTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, lutTexture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) {
      gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE);
    }

    gl.uniform1i(gl.getUniformLocation(program, 'frame'), 0);
    gl.uniform1i(gl.getUniformLocation(program, 'lut'), 1);
    gl.uniform1f(gl.getUniformLocation(program, 'lutScale'), (LUT_SIZE - 1) / LUT_SIZE);
    gl.uniform1f(gl.getUniformLocation(program, 'lutOffset'), 0.5 / LUT_SIZE);
  }

  /**
   * The frame graded, at `width`×`height` (callers pass the size it will be drawn at, capped
   * to the video's own size — grading more pixels than are shown is wasted work).
   */
  render(
    picture: HTMLVideoElement | HTMLImageElement,
    params: ColourParams,
    width: number,
    height: number,
    luts?: LutSource,
    lutsVersion = 0,
  ): HTMLCanvasElement {
    const gl = this.gl;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    this.useLut(params, luts, lutsVersion);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.frameTexture);
    // Video rows run top to bottom; texture coordinates run bottom to top.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  private useLut(params: ColourParams, luts: LutSource | undefined, lutsVersion: number): void {
    // Imported LUTs arriving later change the result, so their version is part of the key.
    const key = `${JSON.stringify(params)}#${String(params.lut === undefined ? 0 : lutsVersion)}`;
    if (key === this.loadedLut) {
      return;
    }
    let lut = this.luts.get(key);
    if (lut === undefined) {
      lut = compileLut(params, LUT_SIZE, luts);
      if (this.luts.size >= CACHE_LIMIT) {
        const oldest = this.luts.keys().next();
        if (oldest.done !== true) {
          this.luts.delete(oldest.value);
        }
      }
      this.luts.set(key, lut);
    }
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGB16F,
      LUT_SIZE,
      LUT_SIZE,
      LUT_SIZE,
      0,
      gl.RGB,
      gl.FLOAT,
      lut,
    );
    this.loadedLut = key;
  }
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (shader === null) {
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) === true ? program : null;
}
