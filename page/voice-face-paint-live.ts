/**
 * The part of the painter for a face that is moved live: the head by the depth picture, the
 * irises behind their lids, and the lids over the eyes. It is one pass over whatever is shown
 * at the moment, clip, mood or speech, so that mouth, eyes and hair move as one, and a second
 * one over the part around the eyes for as long as they do something.
 *
 * Everything is a place to take a pixel from. Nothing is drawn that the picture does not have:
 * a lid is the skin above the eye pulled down, with its own lashes, as `lids.py` of the face
 * service paints it, and the white beside an iris is stretched where the iris was. What the
 * nose lets be seen of an eye that is almost hidden is covered in the same way, from behind it.
 *
 * The small pictures have fewer pixels than are seen in full screen, and with several avatars there are no others. How they are made
 * larger ({@link PICTURES}) decides whether the lashes and the edge of an iris stay clear.
 *
 * In Light mode the speaking picture is only the mouth, laid over the clip as `voice-face-paint.ts` does it and moved with the
 * head. The brows are not in it, so they are lifted here: the skin between the lid and the brow stretches, and the forehead above
 * gives way.
 */

import type { EyesNow } from './voice-face-eyes.ts'
import type { EyePlace, FaceEyes, FaceLife } from './voice-face-life.ts'
import type { LiveMoment } from './voice-face-live.ts'

/** How far the chest rises with a breath, in parts of the picture's width. */
const BREATH = 0.0034
/** How far the neck carries the whole head along as it nods, in parts of how near the nose is. */
const CARRY = 0.22
/** How far the brows go up or down at most, in widths of the eye below: as far as the face service draws them in whole pictures. */
const BROWS = 0.15
/** How far the head moves the eyes at most, in parts of the picture's width, and a little more. */
const MOVES = 0.05

/**
 * How whole pictures come to be seen, for either program of the painter: `shows` is all of them at a place whose neighbours are so
 * far apart. It needs the pictures, `share`, `speaking`, and in `dot1` the width of a drawn pixel.
 */
export const PICTURES = `
/* One with fewer pixels than are drawn is made larger along a curve (Catmull-Rom): in straight lines from pixel to pixel a third of
   the fine lines is lost. The four corners of the curve hardly count and are left out. */
vec3 crisp(sampler2D picture, vec2 uv, vec2 right, vec2 down) {
  vec2 size = vec2(textureSize(picture, 0));
  if (size.x * dot1 >= 1.0) return textureGrad(picture, uv, right, down).rgb;
  vec2 place = uv * size;
  vec2 middle = floor(place - 0.5) + 0.5;
  vec2 part = place - middle;
  vec2 before = part * (part * (1.0 - 0.5 * part) - 0.5);
  vec2 second = part * (part * (2.0 - 1.5 * part) + 0.5);
  vec2 behind = part * part * (0.5 * part - 0.5);
  /* The two in the middle are one look-up between them. */
  vec2 both = 1.0 - before - behind;
  vec2 low = (middle - 1.0) / size;
  vec2 pair = (middle + second / both) / size;
  vec2 high = (middle + 2.0) / size;
  vec4 sum = vec4(textureLod(picture, pair, 0.0).rgb, 1.0) * both.x * both.y
    + vec4(textureLod(picture, vec2(low.x, pair.y), 0.0).rgb, 1.0) * before.x * both.y
    + vec4(textureLod(picture, vec2(high.x, pair.y), 0.0).rgb, 1.0) * behind.x * both.y
    + vec4(textureLod(picture, vec2(pair.x, low.y), 0.0).rgb, 1.0) * both.x * before.y
    + vec4(textureLod(picture, vec2(pair.x, high.y), 0.0).rgb, 1.0) * both.x * behind.y;
  return clamp(sum.rgb / sum.a, 0.0, 1.0);
}

/* Nothing is looked up that is not seen: most of the time that is all but one of the three. */
vec3 shows(vec2 uv, vec2 right, vec2 down) {
  if (speaking == 1.0) return crisp(speech, uv, right, down);
  vec3 calm = share == 1.0 ? crisp(other, uv, right, down) : crisp(rest, uv, right, down);
  if (share > 0.0 && share < 1.0) calm = mix(calm, crisp(other, uv, right, down), share);
  return speaking == 0.0 ? calm : mix(calm, crisp(speech, uv, right, down), speaking);
}
`

/** How far up from an eye anything is changed, in widths of it: a lifted brow takes the forehead along. */
const reachOf = (brow: number): number => brow === 0 ? 1 : 2

/* Lengths are parts of the picture's width, those of an eye are widths of that eye. */
const fragment = (mouth: LiveMouth | null): string => `#version 300 es
precision highp float;
in vec2 at;
out vec4 color;
uniform sampler2D rest;
uniform sampler2D speech;
uniform sampler2D other;
/* Red: how near the head is, before the axis it turns on. Green: what belongs to it. Blue: what rises with a breath. */
uniform sampler2D depth;
uniform float height;
uniform float speaking;
uniform float share;
/* The width of a drawn pixel. */
uniform float dot1;
uniform vec4 stand;
/* Yaw, pitch and roll, times how near the nearest point is where that counts, and the breath. */
uniform vec4 pose;
uniform vec3 neck;
uniform bool seeing;
uniform vec4 eye[2];
uniform vec4 corners[2];
uniform vec3 upper[2];
uniform vec3 lower[2];
uniform vec4 iris[2];
uniform vec2 opening[2];
uniform vec4 look;
/* How far both upper lids are down with the irises. */
uniform float lidsDown;
/* The eye that the nose hides for the most part, 0 or 1, and neither for most faces. */
uniform int hidden;
/* How far the brows are lifted, in widths of the eye. */
uniform float brows;
${mouth?.code ?? PICTURES}
/* How far the picture is moved at a place. Not further than it can be stretched before its edge would show. */
vec2 moved(vec2 place) {
  vec2 first = vec2(stand.x * place.x - stand.y * place.y + stand.z, stand.y * place.x + stand.x * place.y + stand.w);
  vec3 part = texture(depth, vec2(first.x, first.y / height)).rgb;
  vec2 arm = place - neck.xy;
  vec2 far = part.r * pose.xy + part.g * (vec2(-arm.y, arm.x) * pose.z + vec2(0.0, neck.z * pose.y)) - vec2(0.0, part.b * pose.w);
  return clamp(far, -0.5 * (vec2(1.0, height) - place), 0.5 * place);
}

/* All of the pictures at one place, whose neighbours are so far apart. */
vec3 seen(vec2 from, vec2 right, vec2 down) {
  vec2 uv = vec2(from.x, from.y / height);
  ${mouth === null ? 'return shows(uv, right, down);' : `/* The mouth does not reach up to the eyes. */
  return mix(textureGrad(rest, uv, right, down).rgb, textureGrad(other, uv, right, down).rgb, share);`}
}

/* A place of an eye as one of the picture. */
vec2 within(vec4 eye, vec2 e) {
  return eye.xy + vec2(e.x * eye.z - e.y * eye.w, e.x * eye.w + e.y * eye.z);
}

/* Where the upper and the lower lid of an eye end in a column. */
vec2 lids(int one, float x) {
  vec4 ends = corners[one];
  float t = clamp((x - ends.x) / (ends.z - ends.x), 0.0, 1.0);
  float u = 1.0 - t;
  vec3 bow = vec3(4.0 * t * u * u * u, 6.0 * t * t * u * u, 4.0 * t * t * t * u);
  float middle = mix(ends.y, ends.w, t);
  float top = middle - dot(upper[one], bow);
  return vec2(top, max(middle + dot(lower[one], bow), top));
}

float soft(float value) {
  float inside = clamp(value, 0.0, 1.0);
  return inside * inside * (3.0 - 2.0 * inside);
}

/* How far below a place above an eye that is to be taken which belongs there once the brow is lifted: all of it at the brow, and
   less and less down to the lid, up over the forehead and to both sides. */
float lifted(int one, vec2 e, float top, float brow) {
  if (brows == 0.0 || one == hidden || e.y >= top) return 0.0;
  float beside = max(corners[one].x - e.x, e.x - corners[one].z);
  /* The brow is about 0.4 thick and goes as a whole, or it would be squeezed or pulled. */
  float above = (brow - 0.45 - e.y) / 0.5;
  return brows * soft((top - e.y) / (top - brow)) * soft(1.0 - above) * soft(1.0 - beside / 0.4);
}

void main() {
  vec2 place = vec2(at.x, at.y * height);
  vec2 from = place - moved(place);
  /* Once more from there: what counts is how far that pixel is moved, not the one it comes to. */
  from = place - moved(from);
  vec2 uv = vec2(from.x, from.y / height);
  vec2 right = dFdx(uv);
  vec2 down = dFdy(uv);
  ${mouth?.shown ?? 'vec3 shown = shows(uv, right, down);'}

  for (int one = 0; seeing && one < 2; one++) {
    float wide = length(eye[one].zw);
    vec2 turn = eye[one].zw / wide;
    vec2 off = (from - eye[one].xy) / wide;
    vec2 e = vec2(off.x * turn.x + off.y * turn.y, off.y * turn.x - off.x * turn.y);
    vec4 ends = corners[one];
    float high = opening[one].x;
    float aroundIt = brows == 0.0 ? 0.2 : 0.4;
    /* A lifted brow takes the forehead over it along, which goes further up than anything a lid does. */
    float above = brows == 0.0 ? ${reachOf(0).toFixed(1)} : ${reachOf(1).toFixed(1)};
    if (e.x < ends.x - aroundIt || e.x > ends.z + aroundIt || e.y < -above || e.y > 1.0) continue;
    float dots = dot1 / wide;

    vec2 between = lids(one, e.x);
    float top = between.x;
    float bottom = between.y;
    float lift = lifted(one, e, top, top - opening[one].y);

    /* The iris, moved. Beside it the white gives way up to the corners, and above and below it goes on under the lids. */
    vec2 source = e;
    vec2 gaze = one == hidden ? vec2(0.0) : look.xy;
    float into = min(e.y - top, bottom - e.y);
    /* Past the corners the lids lie on each other, and what is between them would be a line through the lashes. */
    if (into > -dots && e.x > ends.x && e.x < ends.z && any(notEqual(gaze, vec2(0.0)))) {
      float first = iris[one].x - iris[one].z;
      float last = iris[one].x + iris[one].z;
      float left = min(ends.x, first - 0.08);
      float end = max(ends.z, last + 0.08);
      float much = 1.0;
      if (e.x < first + gaze.x) {
        much = clamp((e.x - left) / (first + gaze.x - left), 0.0, 1.0);
        source.x = left + (e.x - left) * (first - left) / (first + gaze.x - left);
      } else if (e.x > last + gaze.x) {
        much = clamp((end - e.x) / (end - last - gaze.x), 0.0, 1.0);
        source.x = end - (end - e.x) * (end - last) / (end - last - gaze.x);
      } else source.x = e.x - gaze.x;
      source.y = e.y - gaze.y * much;
      /* What was under a lid is not in the picture: the rows beside the lid are pulled out over it, all of them by as much. One
         row that goes on there would be a smear for as long as the eyes look away. Where the lids end is not known to the
         pixel, so the last row lies a little inside of them. */
      vec2 near = lids(one, source.x);
      vec2 edge = min(vec2(0.02, 0.015), 0.25 * (near.y - near.x)) * soft(length(source - e) / 0.03);
      float gives = min(0.1, 0.5 * (near.y - edge.y - near.x - edge.x));
      float topmost = near.x + edge.x + gives;
      float lowest = near.y - edge.y - gives;
      if (source.y < topmost) source.y = topmost - (topmost - source.y) * gives / max(topmost - top + gaze.y * much, gives);
      else if (source.y > lowest) source.y = lowest + (source.y - lowest) * gives / max(bottom - gaze.y * much - lowest, gives);
    }

    /* The lids. Past the corners they move less and less, or the lashes there would tear off. */
    float shut = max(one == 0 ? look.z : look.w, lidsDown);
    float beside = max(ends.x - e.x, e.x - ends.z);
    float fade = shut * soft(1.0 - beside / 0.18);
    /* What was found of an opening ends a little before its corners, and there the white would stay. */
    between = lids(one, mix(0.5 * (ends.x + ends.z), e.x, 0.86));
    top = between.x;
    bottom = between.y;
    float wideOpen = bottom - top;
    /* The lower one comes a little up, and takes the skin below it along. */
    float rise = one == hidden ? 0.0 : 0.1 * wideOpen * fade;
    if (rise > 0.0 && e.y > bottom - rise) source = vec2(e.x, e.y + rise * (1.0 - soft((e.y - bottom + rise) / (0.6 * high))));
    /* The upper one comes down over it. The skin up to the brow stretches, and the lashes keep their shape. */
    float drop = fade * (0.9 * wideOpen + 0.15 * high);
    /* How far down it is seen: nothing is before an eye that is seen as a whole. */
    float before = 2.0;
    if (one == hidden) {
      /* What is seen of this one ends at the nose and not at a lid. The nose stays as it is, and the lid comes down
         behind it as a whole, with its lashes, until they are gone or lie in the last place that is seen. */
      float inner = one == 0 ? ends.z - e.x : e.x - ends.x;
      drop = fade * soft(inner / 0.08) * 1.02 * high;
      before = inner < 0.5 * (ends.z - ends.x) ? lids(one, e.x).y : bottom;
    }
    float close = top + drop;
    float begin = top - opening[one].y;
    float lashes = min(0.45 * high, 0.6 * opening[one].y);
    float skin = clamp((e.y - begin) / max(close - lashes - begin, 0.001), 0.0, 1.0);
    vec2 over = vec2(e.x, min(e.y - drop * skin, top - dots) + lift);
    float cover = drop > 0.0 && e.y > begin ? 1.0 - smoothstep(close - dots, close + dots, e.y) : 0.0;
    cover *= 1.0 - smoothstep(before - dots, before + dots, e.y);

    if (lift != 0.0 && cover < 1.0) shown = seen(within(eye[one], vec2(e.x, e.y + lift)), right, down);
    if (source != e) {
      float inside = rise > 0.0 && e.y > bottom - rise ? 1.0 : smoothstep(-dots, dots, into);
      shown = mix(shown, seen(within(eye[one], source), right, down), inside);
    }
    if (cover > 0.0) {
      shown = mix(shown, seen(within(eye[one], over), right, down), cover);
    }
  }
  color = vec4(shown, 1.0);
}`

/** What is different where a speaking picture is only the mouth: what the shader needs for it, and how it comes to what is shown. */
export interface LiveMouth { readonly code: string; readonly shown: string }

/** One pass of the painter, for as long as its context. */
export interface LivePass {
  /**
   * Where the picture of the mouth belongs, for a pass that has only that.
   * @param middle - its middle and how far it reaches from there, across and down.
   */
  mouth(middle: readonly [x: number, y: number, wide: number, high: number]): void
  /**
   * Draw the face.
   * @param moment - how it is moved, and which picture of the clip is shown.
   * @param speaking - how much of the speaking picture shows, 0 to 1.
   * @param share - how much shows of the second picture of the face at rest, 0 to 1. Laid over each other the two have two mouths
   * and four eyes, so anything in between is only for the short change of a mood (`voice-face-moods.ts`).
   */
  draw(moment: LiveMoment, speaking: number, share: number): void
  close(): void
}

/** Where the textures are that the painter has already. */
export interface LiveUnits { readonly rest: number; readonly speech: number; readonly other: number; readonly depth: number }

/**
 * Set up the pass.
 * @param gl - the painter's context.
 * @param build - makes a program out of a fragment shader, and uses it; null when it does not work.
 * @param units - the units of its textures; that for the depth is not used by anything else.
 * @param life - what is known of the face.
 * @param depth - its depth picture.
 * @param height - the height of the pictures as a part of their width.
 * @param mouth - given when the speaking pictures are only the mouth.
 * @returns the pass, or null when the browser cannot draw it, and the face stays as its clip has it.
 */
export function createLivePass(
  gl: WebGL2RenderingContext, build: (fragment: string) => WebGLProgram | null, units: LiveUnits,
  life: FaceLife, depth: TexImageSource, height: number, mouth: LiveMouth | null = null,
): LivePass | null {
  const program = build(fragment(mouth))
  if (program === null) return null
  const uniform = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name)
  const texture = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0 + units.depth)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, depth)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  for (const name of ['rest', 'speech', 'other', 'depth'] as const) gl.uniform1i(uniform(name), units[name])
  gl.uniform1f(uniform('height'), height)
  const at = {
    speaking: uniform('speaking'), share: uniform('share'), dot: uniform('dot1'), stand: uniform('stand'), pose: uniform('pose'),
    neck: uniform('neck'), seeing: uniform('seeing'), look: uniform('look'), eye: uniform('eye'), corners: uniform('corners'),
    hidden: uniform('hidden'), upper: uniform('upper'), lower: uniform('lower'), iris: uniform('iris'), opening: uniform('opening'),
    lids: uniform('lidsDown'), brows: uniform('brows'), mouth: uniform('mouth'),
  }

  /** Say where the eyes are, and what they do. */
  const eyes = (now: EyesNow, both: readonly [EyePlace, EyePlace], { gaze, hidden }: FaceEyes): void => {
    gl.uniform1i(at.hidden, hidden === null ? -1 : hidden === 'left' ? 0 : 1)
    gl.uniform4f(at.look, now.x * (now.x < 0 ? gaze.left : gaze.right), now.y * gaze.y, now.left, now.right)
    gl.uniform1f(at.lids, now.lids)
    gl.uniform4fv(at.eye, both.flatMap(({ x, y, tilt, wide }) => [x, y, wide * Math.cos(tilt), wide * Math.sin(tilt)]))
    gl.uniform4fv(at.corners, both.flatMap(({ corners }) => corners))
    gl.uniform3fv(at.upper, both.flatMap(({ upper }) => upper))
    gl.uniform3fv(at.lower, both.flatMap(({ lower }) => lower))
    gl.uniform4fv(at.iris, both.flatMap(({ iris }) => [...iris, 0]))
    gl.uniform2fv(at.opening, both.flatMap(({ upper, lower, lid }) => [openingOf(upper, lower), lid]))
  }

  /** Draw only where the eyes are, wherever the head has them, and so many of their widths up from there. */
  const around = (both: readonly [EyePlace, EyePlace], up: number): void => {
    const side = (which: 'x' | 'y', way: 1 | -1, far = 1): number =>
      way * Math.max(...both.map(eye => way * eye[which] + far * eye.wide)) + way * MOVES
    const pixels = (length: number): number => Math.round(length * gl.drawingBufferWidth)
    const [left, right, top, bottom] = [side('x', -1), side('x', 1), side('y', -1, up), side('y', 1)]
    // The buffer counts from below.
    gl.scissor(pixels(left), pixels(height - bottom), pixels(right - left), pixels(bottom - top))
  }

  return {
    mouth(middle: readonly [number, number, number, number]): void {
      gl.useProgram(program)
      gl.uniform4f(at.mouth, ...middle)
    },
    draw({ n, head, eyes: now, brow }: LiveMoment, speaking: number, share: number): void {
      gl.useProgram(program)
      gl.uniform1f(at.speaking, speaking)
      gl.uniform1f(at.share, share)
      gl.uniform1f(at.dot, 1 / gl.drawingBufferWidth)
      const { a, b, x, y } = life.head(n)
      gl.uniform4f(at.stand, a, b, x, y)
      gl.uniform4f(at.pose, head.yaw * life.reach, head.pitch * life.reach, head.roll, head.breath * BREATH)
      // The neck is known for the first picture, and is wanted in this one.
      const [right, down, size] = [life.neck.x - x, life.neck.y - y, a * a + b * b]
      gl.uniform3f(at.neck, (a * right + b * down) / size, (a * down - b * right) / size, CARRY)
      gl.uniform1i(at.seeing, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (life.eyes === null || (now.x === 0 && now.y === 0 && now.left === 0 && now.right === 0 && brow === 0)) return
      // Only the part around the eyes once more: what they do costs more than all the rest.
      const both = life.eyes.at(n)
      gl.uniform1i(at.seeing, 1)
      gl.uniform1f(at.brows, brow * BROWS)
      eyes(now, both, life.eyes)
      gl.enable(gl.SCISSOR_TEST)
      around(both, reachOf(brow))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.disable(gl.SCISSOR_TEST)
    },
    close(): void {
      gl.deleteTexture(texture)
      gl.deleteProgram(program)
    },
  }
}

/** How far an eye is open at its widest. */
function openingOf(upper: EyePlace['upper'], lower: EyePlace['lower']): number {
  let most = 0
  for (let t = 0.2; t < 0.85; t += 0.1) {
    const u = 1 - t
    const bow = [4 * t * u ** 3, 6 * t ** 2 * u ** 2, 4 * t ** 3 * u]
    most = Math.max(most, bow.reduce((sum, one, index) => sum + one * ((upper[index] ?? 0) + (lower[index] ?? 0)), 0))
  }
  return most
}
