export const FULLSCREEN = `#version 300 es
const vec2 corners[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(corners[gl_VertexID], 0.0, 1.0);
}`;

/**
 * Bars with whole-pixel edges. They are solid at the tip and, unless uSolid, dissolve into dots towards the floor.
 * Green marks where bloom must stay out, so the gaps between bars don't fill up.
 * As a frequency monitor they also get a line at each bar's peak and a dotted scale behind them.
 */
export const BARS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uBars;
uniform sampler2D uPeaks;
uniform bool uMonitor;
uniform vec2 uGrid;
uniform ivec4 uRect;
uniform int uCount;
uniform int uPitch;
uniform int uWidth;
uniform bool uSolid;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - uRect.xy;
  int bar = p.x / uPitch;
  if (p.x < 0 || p.x >= uRect.z || bar >= uCount) discard;
  float height = max(1.0, floor(texelFetch(uBars, ivec2(bar, 0), 0).r * float(uRect.w) + 0.5));
  if (uMonitor && float(p.y) >= height) {
    float peak = texelFetch(uPeaks, ivec2(bar, 0), 0).r;
    // The bar's top row is where the level is; the line sits on it, a pixel clear of the bar.
    float above = float(p.y) - floor(peak * float(uRect.w) + 0.5);
    bool line = peak > 0.0 && above >= 1.0 && above < 3.0 && p.x - bar * uPitch < uWidth;
    float row = round((float(p.y) - uGrid.x) / uGrid.y);
    bool grid = row >= 0.0 && float(p.y) == floor(uGrid.x + row * uGrid.y + 0.5) && p.x % 6 == 0;
    if (!line && !grid) discard;
    outColor = vec4(line ? 1.0 : 0.62, 1.0, 0.0, 1.0);
    return;
  }
  if (float(p.y) >= height) discard;
  if (p.x - bar * uPitch >= uWidth) {
    outColor = vec4(0.0, 1.0, 0.0, 1.0);
    return;
  }
  float rise = (float(p.y) + 0.5) / float(uRect.w);
  float fromTip = height - float(p.y);
  outColor = vec4(uSolid || fromTip <= 3.0 ? 1.0 : clamp(0.42 + rise * 0.9, 0.0, 1.0), 1.0, 0.0, 1.0);
}`;

/** The trace covers, in each column, everything between the lowest and highest sample there. */
export const SCOPE = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uTrace;
uniform ivec4 uRect;
uniform float uThickness;
out vec4 outColor;
void main() {
  vec2 p = gl_FragCoord.xy - vec2(uRect.xy);
  vec2 span = texelFetch(uTrace, ivec2(int(p.x), 0), 0).rg;
  float reach = uThickness * 0.5;
  if (p.y < span.x - reach || p.y > span.y + reach) discard;
  outColor = vec4(1.0);
}`;

/** A line like the oscilloscope's, over an area that, unless uSolid, dissolves into dots towards the floor, like the bars. */
export const SPECTRUM = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uTrace;
uniform ivec4 uRect;
uniform float uThickness;
uniform float uFill;
uniform bool uSolid;
out vec4 outColor;
void main() {
  vec2 p = gl_FragCoord.xy - vec2(uRect.xy);
  vec2 span = texelFetch(uTrace, ivec2(int(p.x), 0), 0).rg;
  if (p.y > span.y + uThickness) discard;
  if (p.y >= span.x) {
    outColor = vec4(1.0);
    return;
  }
  if (uFill <= 0.0) discard;
  outColor = vec4(uFill * (uSolid ? 1.0 : clamp(0.42 + 0.9 * p.y / float(uRect.w), 0.0, 1.0)), 1.0, 0.0, 1.0);
}`;

/** One quad per pair of neighbouring samples; unless uSolid, fast strokes are fainter, as on a real tube. */
export const BEAM_VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uPoints;
uniform vec2 uSize;
uniform float uThickness;
uniform bool uSolid;
out float vLight;
void main() {
  vec2 a = texelFetch(uPoints, ivec2(gl_InstanceID, 0), 0).rg;
  vec2 b = texelFetch(uPoints, ivec2(gl_InstanceID + 1, 0), 0).rg;
  vec2 along = b - a;
  float travel = length(along);
  vec2 direction = travel > 0.0001 ? along / travel : vec2(1.0, 0.0);
  vec2 across = vec2(-direction.y, direction.x);
  float reach = max(uThickness, 1.0) * 0.5;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = mix(a - direction * reach, b + direction * reach, corner.x) + across * reach * (corner.y * 2.0 - 1.0);
  vLight = uSolid ? 1.0 : clamp(4.0 / (travel + 2.0), 0.3, 1.0);
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
}`;

export const BEAM = `#version 300 es
precision highp float;
in float vLight;
out vec4 outColor;
void main() {
  outColor = vec4(vLight);
}`;

/**
 * The tube's electron beam: one quad per pair of neighbouring samples, drawn once. A segment carries
 * the same energy however long it is, so slow strokes glow and fast ones are faint. Red holds the
 * phosphor's quick flash and green its afterglow, both already faded by the segment's age.
 */
export const TUBE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSamples;
uniform int uCount;
uniform float uSize;
uniform float uGain;
uniform float uSpot;
uniform vec2 uFade;
out vec2 vPlace;
flat out float vLength;
flat out vec2 vEnergy;
vec2 placeOf(int index) {
  vec2 s = texelFetch(uSamples, ivec2(index, 0), 0).rg * uGain * 0.5;
  return (0.5 + 0.48 * clamp(vec2(s.g - s.r, s.r + s.g), -1.0, 1.0)) * uSize;
}
void main() {
  vec2 a = placeOf(gl_InstanceID);
  vec2 b = placeOf(gl_InstanceID + 1);
  vLength = max(length(b - a), 0.01);
  vec2 along = vLength > 0.01 ? (b - a) / vLength : vec2(1.0, 0.0);
  float reach = uSpot * 3.0;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vPlace = vec2(mix(-reach, vLength + reach, corner.x), mix(-reach, reach, corner.y));
  vec2 p = a + along * vPlace.x + vec2(-along.y, along.x) * vPlace.y;
  vEnergy = exp(-uFade * float(uCount - 2 - gl_InstanceID)) * 0.022 * uSize;
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
}`;

/** The light of a round, soft spot swept along the segment, worked out exactly rather than in steps. */
export const TUBE = `#version 300 es
precision highp float;
uniform float uSpot;
in vec2 vPlace;
flat in float vLength;
flat in vec2 vEnergy;
out vec4 outColor;
float erf(float x) {
  float a = abs(x);
  float t = 1.0 + (0.278393 + (0.230389 + 0.078108 * a * a) * a) * a;
  t *= t;
  return sign(x) * (1.0 - 1.0 / (t * t));
}
void main() {
  float scale = 0.70710678 / uSpot;
  float along = (erf(vPlace.x * scale) - erf((vPlace.x - vLength) * scale)) / (2.0 * vLength);
  float across = exp(-vPlace.y * vPlace.y * scale * scale);
  outColor = vec4(vEnergy * along * across, 0.0, 0.0);
}`;

/** Draws nothing; the blending set up around it does the fading. */
export const NOTHING = `#version 300 es
precision highp float;
out vec4 outColor;
void main() {
  outColor = vec4(0.0);
}`;

/** The tube's face: glowing phosphor, which saturates, behind a dotted scale. */
export const TUBE_FACE = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uPhosphor;
uniform vec4 uRect;
uniform bool uRuler;
uniform bool uSolid;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy - uRect.xy);
  vec2 glow = texelFetch(uPhosphor, p, 0).rg;
  float light = 1.0 - exp(-glow.r - 0.16 * glow.g);
  // Solid: the beam's core and its glow turn plain white, with just enough of an edge to stay smooth.
  if (uSolid) light = smoothstep(0.2, 0.65, light);
  int size = int(uRect.z);
  ivec2 c = p - size / 2;
  // Left, right, mono and side axes, as dots, and a ring at full scale.
  bool axis = (c.x == 0 || c.y == 0) && ((c.x + c.y) & 7) == 0;
  bool channel = abs(c.x) == abs(c.y) && (c.x & 7) == 0;
  float r = length(vec2(c));
  float full = 0.48 * float(size);
  bool ring = abs(r - full) < 0.6 && (int(floor(atan(float(c.y), float(c.x)) * full)) & 7) == 0;
  if (uRuler && (ring || ((axis || channel) && r < full))) light = max(light, 0.6);
  outColor = vec4(light);
}`;

/** Copies one texture into a rectangle, scaled. Used for fading trails and for placing them. */
export const COPY = `#version 300 es
precision highp float;
uniform sampler2D uSource;
uniform vec4 uRect;
uniform float uGain;
uniform float uLoss;
out vec4 outColor;
void main() {
  vec2 uv = (gl_FragCoord.xy - uRect.xy) / uRect.zw;
  outColor = vec4(clamp(texture(uSource, uv).r * uGain - uLoss, 0.0, 1.0));
}`;

/** Flat rectangles: x, y, width and height in pixels, and a brightness. */
export const BOXES_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aBox;
layout(location = 1) in float aLight;
uniform vec2 uSize;
flat out float vLight;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vLight = aLight;
  gl_Position = vec4((aBox.xy + aBox.zw * corner) / uSize * 2.0 - 1.0, 0.0, 1.0);
}`;

export const BOXES = `#version 300 es
precision highp float;
flat in float vLight;
out vec4 outColor;
void main() {
  outColor = vec4(vLight);
}`;

/** A 9-tap Gaussian in one direction. The target may be smaller than the source. */
export const GAUSS = `#version 300 es
precision highp float;
uniform sampler2D uSource;
uniform vec2 uSize;
uniform vec2 uDirection;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 texel = uDirection / uSize;
  float sum = texture(uSource, uv).r * 0.227027;
  sum += (texture(uSource, uv + texel * 1.384615).r + texture(uSource, uv - texel * 1.384615).r) * 0.316216;
  sum += (texture(uSource, uv + texel * 3.230769).r + texture(uSource, uv - texel * 3.230769).r) * 0.070270;
  outColor = vec4(sum);
}`;

/**
 * Adds the layers up. With dithering on, turns them into pure black and white, one decision per
 * retro pixel; with it off, shows them in smooth greys.
 */
export const DITHER = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uBackground;
uniform sampler2D uShapes;
uniform sampler2D uTight;
uniform sampler2D uWide;
uniform sampler2D uWords;
uniform bool uWorded;
uniform vec2 uSize;
uniform float uPixel;
uniform float uOpacity;
uniform float uBloom;
uniform float uSwell;
uniform float uStrength;
uniform int uPattern;
uniform bool uDither;
uniform bool uClear;
uniform float uShadow;
uniform vec4 uQuiet[2];
out vec4 outColor;

/** Ordered dithering: a 2 by 2 matrix nested in itself, as many levels deep as asked. */
float bayer(ivec2 cell, int levels) {
  const int ORDER[4] = int[4](0, 2, 3, 1);
  int rank = 0;
  for (int level = 0; level < levels; level++) {
    ivec2 at = (cell >> level) & 1;
    rank = rank * 4 + ORDER[at.y * 2 + at.x];
  }
  return (float(rank) + 0.5) / float(1 << (2 * levels));
}

/** Interleaved gradient noise, as published by Jorge Jimenez. */
float noise(vec2 at) {
  return fract(52.9829189 * fract(dot(at, vec2(0.06711056, 0.00583715))));
}

/** How light a cell has to be to turn white, in the order of PATTERNS in settings.ts. */
float threshold(ivec2 cell) {
  if (uPattern == 1) return bayer(cell, 2);
  if (uPattern == 2) return bayer(cell, 1);
  // Which of the diagonals a cell is on, each way.
  ivec2 diagonal = ivec2(cell.x + cell.y, cell.x - cell.y + 60000) % 6;
  if (uPattern == 3) {
    // A printer's screen: round dots at 45 degrees that grow until they meet.
    vec2 wave = cos(vec2(diagonal) * 1.04719755);
    return clamp(0.5 - 0.25 * (wave.x + wave.y), 0.02, 0.98);
  }
  if (uPattern == 4) {
    const float ROWS[4] = float[4](0.125, 0.625, 0.875, 0.375);
    return ROWS[cell.y & 3];
  }
  if (uPattern == 5) {
    // One set of strokes thickens first, then the other crosses it.
    vec2 stroke = abs(vec2(diagonal) - 3.0) / 3.0;
    return clamp(min(stroke.x, 0.35 + 0.65 * stroke.y), 0.04, 0.96);
  }
  if (uPattern == 6) return clamp(noise(vec2(cell)), 0.01, 0.99);
  return bayer(cell, 3);
}

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy / uPixel);
  vec2 uv = (vec2(cell) + 0.5) / uSize;
  vec2 drawn = texelFetch(uShapes, cell, 0).rg;
  float shape = drawn.r;
  float tight = texture(uTight, uv).r;
  float wide = texture(uWide, uv).r;
  float background = texture(uBackground, uv).r;
  // Dithered, it needs deeper blacks between the highlights.
  if (uDither) background *= background;
  // Faint notes only read against near black, and the vectorscope's fine lines need some of that too.
  vec2 outside = max(uQuiet[0].xy - vec2(cell), vec2(cell) - uQuiet[0].xy - uQuiet[0].zw);
  background *= mix(0.12, 1.0, smoothstep(-0.02, 0.05, max(outside.x, outside.y) / uSize.y));
  float radius = length((vec2(cell) - uQuiet[1].xy) / max(uQuiet[1].zw, 1.0) - 0.5) * 2.0;
  background *= mix(0.3, 1.0, smoothstep(0.5, 1.05, radius));
  float glow = (tight * (0.35 + 0.4 * uSwell) + wide * (0.25 + 1.6 * uSwell)) * uBloom;
  if (drawn.g > drawn.r + 0.2) glow = 0.0;
  // The background gives way around the shapes so they stay readable, and around words even more.
  // The stronger the shadow, the further it reaches.
  float room = 1.0 - uShadow * smoothstep(0.0, mix(0.65, 0.12, uShadow), tight + wide);
  if (uWorded) room *= 1.0 - 0.9 * texture(uWords, uv).g;
  float light = max(shape, background * uOpacity * room + glow * 0.8);
  if (!uDither) {
    // Too fine to see, but it stops smooth gradients from forming bands.
    if (light < 1.0) light = clamp(light + (noise(gl_FragCoord.xy) - 0.5) / 255.0, 0.0, 1.0);
  } else {
    light = step(mix(0.5, threshold(cell), uStrength), light);
  }
  // Words stay out of the dithering, so that they can be read.
  if (uWorded) light = max(light, texelFetch(uWords, ivec2(gl_FragCoord.xy), 0).r);
  // Seen through, the shapes keep a soft shadow, or they would vanish above a white window.
  float shadow = uClear ? uShadow * smoothstep(0.02, 0.35, max(tight, wide)) : 1.0;
  outColor = vec4(vec3(light), max(light, shadow));
}`;
