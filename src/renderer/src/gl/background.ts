/**
 * The background: slow folds of light, with a ring spreading from a random place on every beat.
 * It only has to be smooth and grey, as the dithering gives it its texture. To change how it looks, replace
 * this shader; whatever it writes to red, from 0 to 1, is the brightness.
 *
 * uTime runs faster when there is more bass. uRipples are (x, y, age, strength), with x and y in the same
 * units as `p` and the age from 0 to 1. A strength of 0 means there is none.
 */
export const BACKGROUND = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform float uTime;
uniform vec4 uRipples[4];
out vec4 outColor;

void main() {
  // The height runs from -1 to 1, and the width as far as the shape of the window takes it.
  vec2 p = (2.0 * gl_FragCoord.xy - uResolution) / uResolution.y;

  float rings = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 ripple = uRipples[i];
    if (ripple.w <= 0.0) continue;
    float gap = distance(p, ripple.xy) - 2.4 * ripple.z;
    float left = 1.0 - ripple.z;
    rings += ripple.w * left * left * smoothstep(0.22, 0.0, abs(gap));
  }

  // Each round bends the plane along a turned copy of itself, which folds straight waves into cloth.
  vec2 q = p * 1.1;
  float t = uTime * 0.12;
  for (int i = 1; i <= 3; i++) {
    float n = float(i);
    q += 0.75 / n * sin(n * q.yx * vec2(1.3, 1.7) + t * vec2(1.0, -0.8) + n * vec2(1.9, 4.1));
    q = mat2(0.8, 0.6, -0.6, 0.8) * q;
  }
  float folds = 0.5 + 0.5 * sin(2.2 * q.x + 0.9 * q.y + t);
  // Broad patches of dark keep the folds from filling the whole picture evenly.
  float patches = 0.5 + 0.5 * sin(0.9 * p.x - 0.7 * p.y + 1.3 * sin(0.8 * p.y + t) - 0.6 * t);
  float light = mix(0.08, 1.0, folds * folds) * mix(0.35, 1.0, patches);
  outColor = vec4(clamp(light + 0.6 * rings, 0.0, 1.0));
}`;
