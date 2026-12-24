import { link, type Program } from './program.ts';
import { FULLSCREEN } from './shaders.ts';

/** How many pictures may be on their way from the graphics card at once. */
const UNDERWAY = 3;

/** Turns black and white pixels into video brightness, 16 to 235, top row first and four pixels to a texel. */
const PACK = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uPicture;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int x = p.x * 4;
  int y = textureSize(uPicture, 0).y - 1 - p.y;
  vec4 light = vec4(
    texelFetch(uPicture, ivec2(x, y), 0).r,
    texelFetch(uPicture, ivec2(x + 1, y), 0).r,
    texelFetch(uPicture, ivec2(x + 2, y), 0).r,
    texelFetch(uPicture, ivec2(x + 3, y), 0).r
  );
  outColor = (16.0 + 219.0 * light) / 255.0;
}`;

/**
 * Fetches what was drawn on a canvas as the planes of a black and white I420 picture. Doing this here, rather than
 * making video frames from the canvas, is several times faster and settles how brightness is stored.
 * The canvas's width must be a multiple of 4.
 */
export class LumaReader {
  private readonly gl: WebGL2RenderingContext;
  private readonly pack: Program;
  private readonly picture: WebGLTexture;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly idle: WebGLBuffer[] = [];
  private readonly underway: { buffer: WebGLBuffer; arrived: WebGLSync }[] = [];
  private readonly planes: Uint8Array<ArrayBuffer>;
  private readonly size: number;

  constructor(private readonly canvas: OffscreenCanvas) {
    // The same context that the renderer draws with.
    const gl = canvas.getContext('webgl2')!;
    this.gl = gl;
    const { width, height } = canvas;
    this.size = width * height;
    this.planes = new Uint8Array(this.size * 1.5).fill(128, this.size);
    this.pack = link(gl, FULLSCREEN, PACK);
    const texture = (across: number, format: number) => {
      const made = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, made);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, across, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      return made;
    };
    // Without transparency, like the canvas itself, or the copy would be refused.
    this.picture = texture(width, gl.RGB8);
    this.framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture(width / 4, gl.RGBA8), 0);
    for (let i = 0; i < UNDERWAY; i++) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.size, gl.STREAM_COPY);
      this.idle.push(buffer);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  /** Whether the oldest picture has to be taken before another can be started. */
  get full(): boolean {
    return this.idle.length === 0;
  }

  /** Sends for what was just drawn, without waiting for it. */
  start(): void {
    const { gl, pack } = this;
    const { width, height } = this.canvas;
    const buffer = this.idle.pop();
    if (!buffer) throw new Error('Too many pictures underway');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.picture);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, width / 4, height);
    gl.useProgram(pack.program);
    gl.uniform1i(pack.uniforms.uPicture, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.readPixels(0, 0, width / 4, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.underway.push({ buffer, arrived: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)! });
    gl.flush();
  }

  /** Waits for the oldest picture. The planes are reused for the next one. */
  async next(): Promise<Uint8Array<ArrayBuffer>> {
    const { gl, planes } = this;
    const oldest = this.underway.shift();
    if (!oldest) throw new Error('No picture underway');
    const { buffer, arrived } = oldest;
    while (gl.clientWaitSync(arrived, 0, 0) === gl.TIMEOUT_EXPIRED) await nextTask();
    if (gl.isContextLost()) throw new Error('The graphics driver stopped.');
    gl.deleteSync(arrived);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, planes, 0, this.size);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.idle.push(buffer);
    return planes;
  }
}

const channel = new MessageChannel();

/** Lets other work in for a moment. Timers would wait for at least 4 ms. */
const nextTask = () =>
  new Promise<void>(resolve => {
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });
