/**
 * Draws the face: the picture, moved a little and blinking, with the speaking
 * pictures faded in over it. All of it happens in one shader pass, so a moment of it
 * costs next to nothing. The pictures arrive prepared, small or in HD. Both show the
 * same cut, and every place is a part of the width, so either can take the place of the
 * other at any moment. Nothing here knows about time. It drives real WebGL, so what comes
 * out as a picture has no test under jsdom; what it is told to draw is decided, and tested,
 * in `voice-face-stage.ts`.
 *
 * In Light mode a speaking picture is only the mouth. It is laid over the face where it belongs, with a soft
 * oval edge, and the rest of the face stays the picture of its clip. That is so as well where the face is moved live.
 *
 * Of a face made from one picture the head moves as one piece. A face that the server knows
 * more about ({@link FacePainter.live}) is drawn by `voice-face-paint-live.ts` from then on,
 * on the same textures. That one is a program of its own, and the one in use is the one that was
 * drawn with last: whatever sets something of the program in here has to use it first.
 */

import type { FaceInfo, FaceLids, FacePatch } from './voice-face-host.ts'
import type { FaceLife } from './voice-face-life.ts'
import type { LiveMoment } from './voice-face-live.ts'
import type { FacePose } from './voice-face-motion.ts'
import { createLivePass, PICTURES } from './voice-face-paint-live.ts'
import type { LivePass } from './voice-face-paint-live.ts'
import { isRemotePage } from './remote-page.ts'

/** One moment of the face. */
export interface FaceMoment {
  readonly pose: FacePose
  /** How far the eyes are closed, 0 to 1. */
  readonly closed: number
  /** How much of the speaking picture shows, 0 to 1. */
  readonly speaking: number
  /** The picture of the clip that the speaking picture was drawn on, also between two; null in silence. */
  readonly base: number | null
  /** The picture of the clip that the speaking picture was drawn on; null while none shows. */
  readonly under: number | null
}

export interface FacePainter {
  /**
   * Take the next speaking picture.
   * @param picture - the picture.
   * @param patch - where it belongs, for a painter of mouths.
   */
  speech(picture: TexImageSource, patch?: FacePatch): void
  /**
   * Take the next picture of the face at rest.
   * @param place - which of the two there can be, one laid over the other.
   * @param picture - the picture.
   */
  rest(place: 0 | 1, picture: TexImageSource): void
  /** Give back the picture in one of those places, which is not shown for now. */
  empty(place: 0 | 1): void
  /**
   * Take other pictures of the closed eyes.
   * @param picture - the steps, as in {@link FaceMaterial.lids}.
   * @param at - where they belong, and how many they are.
   * @param width - of the picture that place is in.
   */
  lids(picture: TexImageSource, at: FaceLids, width: number): void
  /**
   * Draw one moment.
   * @param moment - what there is to see.
   * @param share - how much shows of the second picture of the face at rest, 0 to 1. Laid over each other the two have two mouths
   * and four eyes, so anything in between is only for the short change of a mood (`voice-face-moods.ts`).
   * @param live - how the face is moved live; null or left out for one that is not.
   */
  draw(moment: FaceMoment, share: number, live?: LiveMoment | null): void
  /**
   * Move the face live from now on.
   * @param life - what is known of it.
   * @param depth - its depth picture.
   * @returns false when the browser cannot, and everything stays as it was.
   */
  live(life: FaceLife, depth: TexImageSource): boolean
  close(): void
}

/** The prepared pictures of a face that stay as they are: the still, if it is made from one, and its closed eyes. */
export interface FaceMaterial {
  readonly face: FaceInfo
  readonly rest: ImageBitmap | null
  /** The steps to closed eyes, with their colours multiplied by their opacity. */
  readonly lids: ImageBitmap | null
}

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);
  at = corner;
  gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
}`

/* Where the picture of the mouth belongs: its middle, and how far it reaches from there. */
/* It is drawn three to four times as large as it is, where the browser's own way between two points would make steps of
   every slanting line. So each point goes by the sixteen around it, weighed by how far off they are (Mitchell and Netravali). */
const MOUTH = `uniform vec4 mouth;
float weighNear(float off) { return ((21.0 * off - 36.0) * off * off + 16.0) / 18.0; }
float weighFar(float off) { return (((36.0 - 7.0 * off) * off - 60.0) * off + 32.0) / 18.0; }
vec4 weights(float part) { return vec4(weighFar(1.0 + part), weighNear(part), weighNear(1.0 - part), weighFar(2.0 - part)); }
vec3 enlarged(vec2 uv) {
  ivec2 last = textureSize(speech, 0) - 1;
  vec2 point = uv * vec2(last + 1) - 0.5;
  vec4 across = weights(fract(point.x));
  vec4 down = weights(fract(point.y));
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      sum += across[x] * down[y] * texelFetch(speech, clamp(ivec2(floor(point)) + ivec2(x, y) - 1, ivec2(0), last), 0).rgb;
    }
  }
  return clamp(sum, 0.0, 1.0);
}
`
/* The edge is soft over the outer part of the oval, where the picture is hardly another one than the clip. */
const MOUTH_SHOWN = `vec3 calm = mix(texture(rest, uv).rgb, texture(other, uv).rgb, share);
  vec2 spot = (from - mouth.xy) / mouth.zw;
  float covers = 1.0 - smoothstep(0.85, 1.0, length(spot));
  vec3 shown = covers > 0.0 ? mix(calm, enlarged(spot * 0.5 + 0.5), speaking * covers) : calm;`

/* Lengths are parts of the picture's width. The head moves as one piece, and what is
   around it follows less and less, so nothing tears and the edges stay where they are. */
const fragment = (isMouth: boolean): string => `#version 300 es
precision highp float;
in vec2 at;
out vec4 color;
uniform sampler2D rest;
uniform sampler2D speech;
uniform sampler2D lids;
uniform sampler2D other;
uniform float height;
uniform float speaking;
uniform float share;
uniform float level;
uniform float steps;
uniform vec4 head;
uniform vec4 eyes;
uniform vec4 pose;
/* The width of a drawn pixel. */
uniform float dot1;
${isMouth ? MOUTH : PICTURES}
vec4 lid(float step, vec2 inside) {
  return step < 1.0 ? vec4(0.0) : texture(lids, vec2(inside.x, (step - 1.0 + inside.y) / steps));
}

void main() {
  vec2 place = vec2(at.x, at.y * height);
  vec2 off = place - head.xy;
  float held = 1.0 - smoothstep(0.7, 2.4, length(off / head.zw));
  vec2 turned = vec2(-off.y, off.x) * pose.z;
  float below = smoothstep(head.y + head.w, head.y + head.w * 2.2, place.y);
  vec2 from = place - held * (pose.xy + turned) + vec2(0.0, pose.w * max(below, held));
  vec2 uv = vec2(from.x, from.y / height);
  ${isMouth ? MOUTH_SHOWN : 'vec3 shown = shows(uv, dFdx(uv), dFdy(uv));'}
  vec2 inside = (from - eyes.xy) / eyes.zw;
  if (level > 0.0 && all(greaterThan(inside, vec2(0.0))) && all(lessThan(inside, vec2(1.0)))) {
    vec4 cover = mix(lid(floor(level), inside), lid(min(floor(level) + 1.0, steps), inside), fract(level));
    shown = shown * (1.0 - cover.a) + cover.rgb;
  }
  color = vec4(shown, 1.0);
}`

const CONTEXT: WebGLContextAttributes = { alpha: false, antialias: false, depth: false, stencil: false }

/**
 * Have WebGL on a canvas. A laptop can have two graphics chips, and on the PC the fast one is asked for, because the small one in the
 * processor has a hard time with several faces while the voice is made. The browser and Windows decide, and may give the other one. A
 * phone has a single chip, and a battery.
 * @param canvas - the canvas.
 * @returns it, or null when the browser has none to give.
 */
function openContext(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  if (isRemotePage()) return canvas.getContext('webgl2', { ...CONTEXT, powerPreference: 'low-power' })
  return canvas.getContext('webgl2', { ...CONTEXT, powerPreference: 'high-performance' }) ?? canvas.getContext('webgl2', CONTEXT)
}

/**
 * Which graphics chip the browser draws the faces with.
 * @returns its name as the browser gives it, or '' when it does not say.
 */
export function chipName(): string {
  const gl = openContext(document.createElement('canvas'))
  if (gl === null) return ''
  // Not every browser has a name for it but this one.
  const known = gl.getExtension('WEBGL_debug_renderer_info')
  const name: unknown = gl.getParameter(known?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return typeof name === 'string' ? name : ''
}

/** A head nobody found: the whole picture stays as it is. */
const NO_HEAD = { x: 0, y: 0, width: 1, height: 1 }

/**
 * Set up a canvas for one face.
 * @param canvas - the canvas, not used for anything else.
 * @param material - the face's pictures.
 * @param isMouth - whether its speaking pictures are only the mouth.
 * @returns the painter, or null when the browser has no WebGL to give.
 */
export function createFacePainter(canvas: HTMLCanvasElement, material: FaceMaterial, isMouth = false): FacePainter | null {
  const gl = openContext(canvas)
  if (gl === null) return null
  const { face, rest, lids } = material
  /** Make a program and use it; null when the browser does not take it. */
  const build = (shading: string): WebGLProgram | null => {
    const made = gl.createProgram()
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, shading]] as const) {
      const shader = gl.createShader(kind)
      if (shader === null) return null
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(made, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(made)
    if (gl.getProgramParameter(made, gl.LINK_STATUS) !== true) {
      gl.deleteProgram(made)
      return null
    }
    gl.useProgram(made)
    return made
  }
  const program = build(fragment(isMouth))
  if (program === null) return null

  const uniform = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name)
  /** Put a picture on one of the shader's places. */
  const put = (unit: number, texture: WebGLTexture, picture: TexImageSource): void => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture)
    gl.generateMipmap(gl.TEXTURE_2D)
  }
  /** Have one black point in one of the shader's places. */
  const blank = (name: string, unit: number): WebGLTexture => {
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    // The picture is several times the size of the box: without this its hair would shimmer as it moves.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    // The steps of the eyelids lie close together, and coarser levels would run them into each other.
    if (name === 'lids') gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MAX_LOD, 2)
    gl.useProgram(program)
    gl.uniform1i(uniform(name), unit)
    return texture
  }
  const PLACES = ['rest', 'speech', 'lids', 'other'] as const
  const textures = PLACES.map(blank) as [WebGLTexture, WebGLTexture, WebGLTexture, WebGLTexture]

  if (rest !== null) put(0, textures[0], rest)

  const head = face.head ?? NO_HEAD
  const part = (value: number): number => value / face.width
  gl.uniform1f(uniform('height'), face.height / face.width)
  gl.uniform4f(uniform('head'), part(head.x + head.width / 2), part(head.y + head.height / 2), part(head.width / 2), part(head.height / 2))
  const at = {
    speaking: uniform('speaking'), level: uniform('level'), pose: uniform('pose'), share: uniform('share'),
    eyes: uniform('eyes'), steps: uniform('steps'), dot: uniform('dot1'),
  }
  const { x, y, width, height } = NO_HEAD
  gl.uniform4f(at.eyes, x, y, width, height)
  /** How many steps there are to closed eyes; 0 for a face that does not blink. */
  let steps = 0
  const takeLids = (picture: TexImageSource, { x, y, width, height, count }: FaceLids, of: number): void => {
    put(2, textures[2], picture)
    gl.useProgram(program)
    gl.uniform4f(at.eyes, x / of, y / of, width / of, height / of)
    gl.uniform1f(at.steps, count)
    steps = count
  }
  if (lids !== null && face.lids !== undefined) takeLids(lids, face.lids, face.width)

  /** Which of the shader's places the two pictures of the face at rest have. */
  const REST = [0, 3] as const
  let pass: LivePass | null = null
  /** Where the picture of the mouth is, which the other program has to know as well. */
  let spot: readonly [number, number, number, number] | null = null

  return {
    speech(picture: TexImageSource, patch?: FacePatch): void {
      put(1, textures[1], picture)
      if (patch === undefined) return
      const { x, y, width, height } = patch
      gl.useProgram(program)
      spot = [x + width / 2, y + height / 2, width / 2, height / 2]
      gl.uniform4f(uniform('mouth'), ...spot)
      pass?.mouth(spot)
    },
    rest(place: 0 | 1, picture: TexImageSource): void { put(REST[place], textures[REST[place]], picture) },
    empty(place: 0 | 1): void {
      const unit = REST[place]
      // Not made smaller: its lesser levels would stay.
      gl.deleteTexture(textures[unit])
      textures[unit] = blank(PLACES[unit], unit)
    },
    lids: takeLids,
    live(life: FaceLife, depth: TexImageSource): boolean {
      pass?.close()
      pass = createLivePass(gl, build, { rest: 0, speech: 1, other: 3, depth: 4 }, life, depth, face.height / face.width,
        isMouth ? { code: MOUTH, shown: MOUTH_SHOWN } : null)
      if (spot !== null) pass?.mouth(spot)
      gl.useProgram(program)
      return pass !== null
    },
    draw({ pose, closed, speaking }: FaceMoment, share: number, live: LiveMoment | null = null): void {
      gl.viewport(0, 0, canvas.width, canvas.height)
      if (pass !== null && live !== null) {
        pass.draw(live, speaking, share)
        return
      }
      gl.useProgram(program)
      gl.uniform1f(at.speaking, speaking)
      gl.uniform1f(at.share, share)
      gl.uniform1f(at.dot, 1 / gl.drawingBufferWidth)
      gl.uniform1f(at.level, closed * steps)
      if (face.head === undefined) gl.uniform4f(at.pose, 0, 0, 0, 0)
      else gl.uniform4f(at.pose, pose.x, pose.y, pose.turn, pose.breath)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    close(): void {
      pass?.close()
      for (const texture of textures) gl.deleteTexture(texture)
      gl.deleteProgram(program)
      // The browser would keep the graphics memory until it next cleans up.
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}
