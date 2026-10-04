/**
 * Shader code for painterly rendering:
 * - Toon-banded diffuse with 3 tonal steps
 * - Brush-stroke noise texture modulating band edges
 * - Soft, warm lighting
 */

export const paintlyVertexShader = `
  varying vec3 vNormal;
  varying vec3 vPosition;
  varying vec2 vUv;

  void main() {
    vNormal = normalize(normalMatrix * normal);
    vPosition = (modelMatrix * vec4(position, 1.0)).xyz;
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const paintlyFragmentShader = `
  uniform vec3 uColor;
  uniform vec3 uLightDir;
  uniform vec3 uLightColor;
  uniform vec3 uAmbientColor;
  uniform sampler2D uBrushStroke;
  uniform float uBrushScale;

  varying vec3 vNormal;
  varying vec3 vPosition;
  varying vec2 vUv;

  void main() {
    vec3 normal = normalize(vNormal);
    vec3 lightDir = normalize(uLightDir);

    // Simple Lambert diffuse
    float diffuse = max(dot(normal, lightDir), 0.0);

    // Sample brush stroke noise to modulate edges
    vec3 brushSample = texture2D(uBrushStroke, vUv * uBrushScale).rgb;
    float brushInfluence = brushSample.r * 0.15; // Subtle modulation (15%)

    // Apply brush influence to soften the bands
    diffuse += brushInfluence * 0.2 - 0.1;
    diffuse = clamp(diffuse, 0.0, 1.0);

    // Toon shading: 3 tonal steps
    float toonStep = step(0.33, diffuse) + step(0.67, diffuse);
    float bandedDiffuse = (floor(diffuse * 3.0) + 0.5) / 3.0;

    // Blend toon steps for softer edges
    bandedDiffuse = mix(bandedDiffuse, diffuse, 0.1);

    // Combine lighting
    vec3 lit = uAmbientColor + uLightColor * bandedDiffuse;
    vec3 finalColor = uColor * lit;

    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

/**
 * Generate a simple brush-stroke texture procedurally.
 * This is a 1:1 aspect ratio data texture with directional noise.
 */
export function generateBrushStrokeTexture(size: number = 256): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const seedX = Math.random() * 10000;
  const seedY = Math.random() * 10000;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;

      // Directional noise: blend x and y noise with bias toward y (vertical strokes)
      const nx = Math.sin((x + seedX) * 0.02 + (y + seedY) * 0.01) * 0.5 + 0.5;
      const ny = Math.sin((y + seedY) * 0.03 + (x + seedX) * 0.005) * 0.5 + 0.5;
      const noise = nx * 0.3 + ny * 0.7;

      // Add finer detail
      const detail = Math.sin((x + y) * 0.1) * 0.5 + 0.5;
      const combined = noise * 0.7 + detail * 0.3;

      // Store in R channel, replicate to G and B
      const value = Math.round(combined * 255);
      data[idx] = value;     // R
      data[idx + 1] = value; // G
      data[idx + 2] = value; // B
      data[idx + 3] = 255;   // A
    }
  }

  return data;
}

/**
 * Generate a paper grain texture for post-processing overlay.
 * Subtle, uniform noise for screen-space overlay.
 */
export function generateGrainTexture(size: number = 256): Uint8Array {
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Perlin-like noise simulation with multiple octaves
      const n1 = Math.sin((x * 0.01 + y * 0.01) * Math.PI) * 0.5 + 0.5;
      const n2 = Math.sin((x * 0.05 + y * 0.03) * Math.PI) * 0.5 + 0.5;
      const grain = n1 * 0.6 + n2 * 0.4;

      // Slight offset for each pixel to break up regularity
      const random = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const final = (grain * 0.8 + (random - Math.floor(random)) * 0.2) * 255;

      const value = Math.round(final);
      data[idx] = value;
      data[idx + 1] = value;
      data[idx + 2] = value;
      data[idx + 3] = 255;
    }
  }

  return data;
}

/**
 * Fragment shader for edge detection and ink outlines.
 * Uses depth and normal derivatives to find edges.
 */
export const outlineFragmentShader = `
  uniform sampler2D tDiffuse;
  uniform sampler2D tNormal;
  uniform sampler2D tDepth;
  uniform vec2 uResolution;
  uniform float uOutlineWidth;

  varying vec2 vUv;

  float getDepth(vec2 uv) {
    return texture2D(tDepth, uv).r;
  }

  vec3 getNormal(vec2 uv) {
    return texture2D(tNormal, uv).rgb * 2.0 - 1.0;
  }

  void main() {
    vec3 color = texture2D(tDiffuse, vUv).rgb;

    // Sample neighboring depths and normals
    vec2 texel = 1.0 / uResolution;
    float depth = getDepth(vUv);
    float depthN = getDepth(vUv + vec2(0.0, texel.y));
    float depthS = getDepth(vUv - vec2(0.0, texel.y));
    float depthE = getDepth(vUv + vec2(texel.x, 0.0));
    float depthW = getDepth(vUv - vec2(texel.x, 0.0));

    // Sobel edge detection on depth
    float dX = (depthE - depthW) * 0.5;
    float dY = (depthN - depthS) * 0.5;
    float edgeStrength = sqrt(dX * dX + dY * dY) * 4.0;

    // Normal-based edge detection
    vec3 normal = getNormal(vUv);
    vec3 normalN = getNormal(vUv + vec2(0.0, texel.y));
    vec3 normalE = getNormal(vUv + vec2(texel.x, 0.0));

    float normalEdge = distance(normal, normalN) + distance(normal, normalE);
    normalEdge = clamp(normalEdge, 0.0, 1.0);

    // Combine edge detection methods
    float edge = max(edgeStrength, normalEdge * 0.5);
    edge = smoothstep(0.1, 0.5, edge);

    // Blend edge color (warm brown ink) with scene
    vec3 edgeColor = vec3(0.235, 0.165, 0.125); // ge-ink
    color = mix(color, edgeColor, edge * 0.8);

    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * Fragment shader for grain overlay and color grading.
 */
export const grainFragmentShader = `
  uniform sampler2D tDiffuse;
  uniform sampler2D tGrain;
  uniform float uGrainStrength;
  uniform vec3 uColorGrade;

  varying vec2 vUv;

  void main() {
    vec3 color = texture2D(tDiffuse, vUv).rgb;

    // Add paper grain overlay
    float grain = texture2D(tGrain, vUv * 3.0).r;
    grain = grain * 2.0 - 1.0; // Remap to -1..1
    color += grain * uGrainStrength * 0.5;

    // Gentle color grading (slightly warm, slightly desaturated)
    vec3 graded = mix(color, color * uColorGrade, 0.15);

    gl_FragColor = vec4(graded, 1.0);
  }
`;
