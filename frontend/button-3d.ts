import { projectButtonLettering, projectButtonScene, thoughtWaveWidth } from "./button-geometry.js";
import { required } from "./dom.js";
import type { ButtonState, Renderer } from "./types.js";

// Stacked layers: authored albedo, emission mask, lettering, and translation inlays.
// Keep canvas painting and shader texel offsets tied to the same dimensions.
const ATLAS_WIDTH = 780;
const LAYER_HEIGHT = 432;
const ATLAS_LAYERS = 4;
const ATLAS_HEIGHT = LAYER_HEIGHT * ATLAS_LAYERS;
const MATERIAL_LAYER = 0;
const LETTERING_LAYER = 2;
const LABEL_FONT_SIZE = 114;
const LABEL_MAX_WIDTH = 560;
const GRAPHICS_RETRY_DELAY = 1000;

// A closed, beveled solid, rather than offset copies of the front face.
// World units match CSS pixels; projection matches the native button's
// perspective so its accessible hit surface follows the rendered face.
function createButtonRenderer(stage: HTMLElement, button: HTMLButtonElement): Renderer {
  const canvas = required<HTMLCanvasElement>(".button-scene", stage);
  let gl: WebGLRenderingContext | null = null;

  const vertexSource = `
    attribute vec3 position;
    attribute vec3 normal;
    attribute vec2 uv;
    attribute float face;
    uniform mat3 rotation;
    uniform vec3 translation;
    uniform vec2 viewport;
    uniform float scale;
    uniform float recession;
    uniform mediump float shadow;
    uniform vec2 origin;
    varying vec3 worldPosition;
    varying vec3 worldNormal;
    varying vec2 texCoord;
    varying float frontFace;
    void main() {
      if (shadow > .5) {
        // Full drawing-surface quad, reconstructed on the background plane.
        // Its bounds follow the projected shadow rather than a fixed world box.
        worldPosition = vec3((position.xy * viewport * .5 - origin) * (892. / 850.), -42.);
        worldNormal = vec3(0., 0., 1.);
        texCoord = uv;
        frontFace = 0.;
        gl_Position = vec4(position.x, -position.y, 0., 1.);
        return;
      }
      worldPosition = rotation * vec3(position.xy * scale, position.z - recession)
        + translation;
      worldNormal = rotation * normalize(vec3(normal.xy / scale, normal.z));
      texCoord = uv;
      frontFace = face;
      float distance = 850. - worldPosition.z;
      gl_Position = vec4((worldPosition.x * 1700. + origin.x * 2. * distance) / viewport.x,
        -(worldPosition.y * 1700. + origin.y * 2. * distance) / viewport.y,
        1.0010005 * distance - 2.0010005, distance);
    }`;
  const fragmentSource = `
    precision mediump float;
    uniform sampler2D surfaceAtlas;
    uniform mediump float shadow;
    uniform vec2 shadowCenter;
    uniform vec2 shadowSize;
    uniform float shadowBlur;
    uniform vec3 metalColor;
    uniform float copper;
    uniform float flash;
    uniform float response;
    uniform float responseProgress;
    uniform float holdLight;
    uniform vec4 thoughtLight;
    uniform float powerLight;
    uniform float readyLight;
    uniform vec3 responseColor;
    uniform vec4 letteringPose;
    uniform vec2 letteringAccent;
    uniform float letteringLight;
    uniform float letteringOpacity;
    uniform vec2 inkExtent;
    varying vec3 worldPosition;
    varying vec3 worldNormal;
    varying vec2 texCoord;
    varying float frontFace;
    void main() {
      if (shadow > .5) {
        vec2 q = abs(worldPosition.xy - shadowCenter) - shadowSize + vec2(24.);
        float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - 24.;
        float alpha = .42 * (1. - smoothstep(-shadowBlur, shadowBlur, d));
        gl_FragColor = vec4(.015, .018, .04, alpha);
        return;
      }
      vec3 n = normalize(worldNormal);
      // Scale before normalization: squared pixel distances overflow the
      // minimum mediump range on GPUs that use 16-bit fragment arithmetic.
      vec3 light = normalize(vec3(-.28, -.35, .5) - worldPosition * .001);
      vec3 view = normalize(vec3(0., 0., .85) - worldPosition * .001);
      float diffuse = max(dot(n, light), 0.);
      vec3 halfway = normalize(light + view);
      float specular = pow(max(dot(n, halfway), 0.), 64.);
      // A full-surface albedo and a separate authored emission mask share one
      // atlas with the lettering. Both are independent of the press material.
      vec4 material = texture2D(surfaceAtlas, vec2(texCoord.x, texCoord.y / ${ATLAS_LAYERS}.));
      vec3 copperMetal = vec3(.78, .36, .20);
      vec3 patina = vec3(.12, .26, .18);
      vec3 surface = mix(metalColor, copperMetal, copper);
      surface *= .65 + .7 * material.r;
      // The rolled edge picks up a strip of sky opposite the warm key.
      // Its darker side wall stays distinct from the brushed top.
      if (frontFace < .5) {
        float strip = smoothstep(.79, 1., dot(n, vec3(.48, .63, .61)));
        vec3 edgeMetal = surface * (.37 + .79 * diffuse);
        edgeMetal += vec3(1., .91, .73) * specular * .74;
        edgeMetal += vec3(.96, .85, .64) * strip * .33;
        gl_FragColor = vec4(edgeMetal, 1.);
        return;
      }
      vec3 gold = surface * (.46 + .74 * diffuse);
      vec3 reflected = reflect(-view, n);
      // GLSL pow is undefined for negative bases, even with exponent 2.
      float bandDistance = (reflected.y + reflected.x * .45 + .05) * 16.;
      float band = exp(-bandDistance * bandDistance);
      gold += vec3(1., .92, .79) * (specular * (.42 + .42 * copper) + band * (.09 + .19 * copper));
      float luminous = texture2D(surfaceAtlas, vec2(texCoord.x, (texCoord.y + 1.) / ${ATLAS_LAYERS}.)).a;
      float restingShade = (1. - readyLight) * (1. - copper);
      // Shade the existing recesses without replacing their material detail.
      gold *= 1. - .17 * luminous * restingShade;
      // Etched channels glow locally; the metal receives no blanket color wash.
      // Let the response travel from the inner terminals out to the rim.
      float pulseDistance = (abs(texCoord.x - .5) - .17 - responseProgress * .44) * 13.;
      float pulse = exp(-pulseDistance * pulseDistance);
      float energy = min(1.4, copper * .38 + flash * .65 + response * (.54 + .65 * pulse) + holdLight + powerLight);
      vec3 lightColor = response > 0. ? responseColor : vec3(.22, .72, .46);
      float lit = min(1., luminous * energy * 2.1);
      gold = mix(gold, lightColor * 1.3, lit);
      // Keep the halo colored as the hottest part of each trace approaches white.
      gold += vec3(.58, .64, .69) * lit * lit * min(1., energy) * .64;
      if (thoughtLight.x > 0. || thoughtLight.y > 0. || thoughtLight.w > 0.) {
        float distanceToWave = abs(length((texCoord - .5) * 2.) - thoughtLight.z);
        float thoughtWave = thoughtLight.y * max(0., 1. - distanceToWave / ${thoughtWaveWidth});
        gold = mix(gold, vec3(.58, .56, 1.), thoughtLight.x * .72 * luminous);
        gold = mix(gold, vec3(.75, .92, 1.), max(thoughtWave, thoughtLight.w * .6) * luminous);
        float inlays = texture2D(surfaceAtlas, vec2(texCoord.x, (texCoord.y + 3.) / ${ATLAS_LAYERS}. )).a;
        gold = mix(gold, vec3(.29, .61, 1.12), thoughtLight.x * inlays);
        gold = mix(gold, vec3(.85, 1.05, 1.14), max(thoughtWave, thoughtLight.w) * inlays);
      }
      vec3 bareFace = gold;
      // Move the inscription inside the face, independently of the solid.
      vec2 labelUV = (texCoord - vec2(.5, .5 + letteringPose.z)) / letteringPose.xy + .5;
      // Outside the glyphs even the bevel and extrusion are transparent.
      if (any(greaterThan(abs(labelUV - .5), inkExtent))) {
        gl_FragColor = vec4(gold, 1.);
        return;
      }
      labelUV = clamp(labelUV, vec2(0.), vec2(1.));
      vec2 textCoord = vec2(labelUV.x, (labelUV.y + ${LETTERING_LAYER}.) / ${ATLAS_LAYERS}.);
      vec4 text = texture2D(surfaceAtlas, textCoord);
      // Sample the mask's slope for a raised bevel, plus a short lower-right
      // extrusion. Relief remains visible at rest and follows the scene light.
      float left = texture2D(surfaceAtlas, textCoord - vec2(2. / ${ATLAS_WIDTH}., 0.)).a;
      float right = texture2D(surfaceAtlas, textCoord + vec2(2. / ${ATLAS_WIDTH}., 0.)).a;
      float above = texture2D(surfaceAtlas, textCoord - vec2(0., 2. / ${ATLAS_HEIGHT}.)).a;
      float below = texture2D(surfaceAtlas, textCoord + vec2(0., 2. / ${ATLAS_HEIGHT}.)).a;
      float extrusion = texture2D(surfaceAtlas, textCoord - vec2(4. / ${ATLAS_WIDTH}., 4. / ${ATLAS_HEIGHT}.)).a;
      vec3 bevelNormal = normalize(n + vec3((left - right) * 1.8, (above - below) * 1.8, 0.));
      float bevelLight = max(dot(bevelNormal, light), 0.);
      float bevelGlint = pow(max(dot(bevelNormal, halfway), 0.), 24.);
      vec3 inscription = mix(surface * vec3(.36, .30, .22), patina * .62, copper);
      inscription *= .55 + .65 * bevelLight;
      inscription += vec3(.95, .75, .35) * bevelGlint * .32;
      inscription *= 1. - .10 * restingShade;
      inscription = mix(inscription, lightColor * .55, letteringPose.w * .7);
      // A soft, moving reflection rather than a white patch across the word.
      float sheenDistance = (labelUV.x - letteringAccent.y) * 5.;
      float sheen = exp(-sheenDistance * sheenDistance);
      inscription += vec3(.55, .42, .2) * sheen * letteringAccent.x * .38;
      // The core emits light on press, independently of the dark metal's
      // diffuse lighting. A little bevel shading keeps the illuminated relief.
      vec3 emissionColor = mix(vec3(1., .95, .72), mix(vec3(1.), lightColor, .3), min(response, 1.));
      inscription = mix(inscription, emissionColor * (.83 + .17 * bevelLight), letteringLight);
      float rim = max(max(left, right), max(above, below)) * (1. - text.a);
      gold = mix(gold, vec3(.14, .085, .025), extrusion * (1. - text.a) * .9);
      gold = mix(gold, vec3(.32, .21, .07), rim * .65);
      gold += emissionColor * rim * letteringLight * .22;
      gold = mix(gold, inscription, text.a);
      // Upper-left edge catches light, with a darker lower-right shoulder.
      float edge = (below - above + right - left) * .5;
      gold += vec3(.95, .77, .39) * max(edge, 0.) * .42 * text.a;
      gold -= vec3(.12, .09, .035) * max(-edge, 0.) * text.a;
      gold = mix(bareFace, gold, letteringOpacity);
      gl_FragColor = vec4(gold, 1.);
    }`;

  function shader(gl: WebGLRenderingContext, type: number, source: string) {
    const item = gl.createShader(type);
    if (!item) throw new Error("Button shader allocation failed");
    try {
      gl.shaderSource(item, source);
      gl.compileShader(item);
      if (!gl.getShaderParameter(item, gl.COMPILE_STATUS))
        throw new Error("Button shader could not compile");
      return item;
    } catch (error) {
      gl.deleteShader(item);
      throw error;
    }
  }
  const uniformNames = [
    "rotation",
    "translation",
    "viewport",
    "origin",
    "scale",
    "recession",
    "shadow",
    "shadowCenter",
    "shadowSize",
    "shadowBlur",
    "surfaceAtlas",
    "metalColor",
    "copper",
    "flash",
    "response",
    "responseProgress",
    "holdLight",
    "thoughtLight",
    "powerLight",
    "readyLight",
    "responseColor",
    "letteringPose",
    "letteringAccent",
    "letteringLight",
    "letteringOpacity",
    "inkExtent",
  ] as const;
  type Resources = {
    program: WebGLProgram;
    buffer: WebGLBuffer;
    texture: WebGLTexture;
    uniforms: Record<(typeof uniformNames)[number], WebGLUniformLocation | null>;
  };
  let resources: Resources | null = null;
  type Point = { p: [number, number, number]; n: [number, number] };

  const vertices: number[] = [];
  const rings = [
    // Quarter-circle from the face to the wall, with shared normals across
    // the two arcs. Preserve the original outer dimensions and press depth.
    { inset: 6, z: 18 },
    { inset: 6 - 6 * Math.SQRT1_2, z: 12 + 6 * Math.SQRT1_2 },
    { inset: 0, z: 12 },
    { inset: 0, z: -12 },
    { inset: 4, z: -16 },
  ];
  function contour({ inset, z }: { inset: number; z: number }): Point[] {
    const radius = 28 - inset,
      halfWidth = 130 - inset,
      halfHeight = 72 - inset;
    const points: Point[] = [];
    for (const [cx, cy, angle] of [
      [halfWidth - radius, -halfHeight + radius, -90],
      [halfWidth - radius, halfHeight - radius, 0],
      [-halfWidth + radius, halfHeight - radius, 90],
      [-halfWidth + radius, -halfHeight + radius, 180],
    ] as const) {
      for (let step = 0; step <= 12; step++) {
        const a = ((angle + step * 7.5) * Math.PI) / 180;
        const nx = Math.cos(a),
          ny = Math.sin(a);
        points.push({ p: [cx + radius * nx, cy + radius * ny, z], n: [nx, ny] });
      }
    }
    return points;
  }
  function vertex(point: readonly number[], normal: readonly number[], front = 0) {
    vertices.push(...point, ...normal, (point[0]! + 130) / 260, (point[1]! + 72) / 144, front);
  }
  const contours = rings.map(contour),
    count = contours[0]!.length;
  for (let i = 0; i < count; i++) {
    const next = (i + 1) % count;
    vertex([0, 0, 18], [0, 0, 1], 1);
    vertex(contours[0]![i]!.p, [0, 0, 1], 1);
    vertex(contours[0]![next]!.p, [0, 0, 1], 1);
    vertex([0, 0, -16], [0, 0, -1]);
    vertex(contours.at(-1)![next]!.p, [0, 0, -1]);
    vertex(contours.at(-1)![i]!.p, [0, 0, -1]);
    for (let ring = 0; ring < rings.length - 1; ring++) {
      function normal(point: Point) {
        if (ring < 2) {
          const z = (point.p[2] - 12) / 6;
          const side = Math.sqrt(Math.max(0, 1 - z * z));
          return [point.n[0] * side, point.n[1] * side, z];
        }
        return [point.n[0], point.n[1], ring === 2 ? 0 : -1];
      }
      const a = contours[ring]![i]!,
        b = contours[ring + 1]![i]!;
      const c = contours[ring + 1]![next]!,
        d = contours[ring]![next]!;
      vertex(a.p, normal(a));
      vertex(b.p, normal(b));
      vertex(c.p, normal(c));
      vertex(a.p, normal(a));
      vertex(c.p, normal(c));
      vertex(d.p, normal(d));
    }
  }
  const solidCount = vertices.length / 9;
  for (const point of [
    [-1, -1, 0],
    [1, -1, 0],
    [1, 1, 0],
    [-1, -1, 0],
    [1, 1, 0],
    [-1, 1, 0],
  ]) {
    vertex(point, [0, 0, 1]);
  }
  const layerCanvas = document.createElement("canvas");
  let layerContext: CanvasRenderingContext2D | null = null;
  const layers: (HTMLImageElement | undefined)[] = [];
  const dirtyLayers = new Set<number>();
  const lettering = required(".button-label", button);
  let paintedText = "";
  let inkWidth = 1,
    inkHeight = 1;
  let paintedDirection: CanvasDirection = "ltr";
  function layerCanvasLost() {
    return layerContext?.isContextLost?.() ?? false;
  }
  function paintLettering(context: CanvasRenderingContext2D) {
    paintedText = lettering.textContent;
    paintedDirection = lettering.dir === "rtl" ? "rtl" : "ltr";
    context.direction = paintedDirection;
    context.font = `700 ${LABEL_FONT_SIZE}px system-ui, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = "#fff";
    let metrics = context.measureText(paintedText);
    // Keep long translations inside the flat face rather than the bevel.
    if (metrics.width > LABEL_MAX_WIDTH) {
      context.font = `700 ${(LABEL_FONT_SIZE * LABEL_MAX_WIDTH) / metrics.width}px system-ui, sans-serif`;
      metrics = context.measureText(paintedText);
    }
    // Pad the actual ink for the four-texel extrusion, filtering and rounding.
    inkWidth =
      (Math.max(metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxRight) + 8) / ATLAS_WIDTH ||
      1;
    inkHeight =
      (Math.max(metrics.actualBoundingBoxAscent, metrics.actualBoundingBoxDescent) + 14) /
        LAYER_HEIGHT || 1;
    context.fillText(paintedText, ATLAS_WIDTH / 2, LAYER_HEIGHT / 2 + 6);
  }
  function uploadLayer(gl: WebGLRenderingContext, layer: number) {
    layerContext ??= layerCanvas.getContext("2d");
    if (!layerContext || layerCanvasLost()) throw new Error("Button atlas canvas unavailable");
    if (layerCanvas.width !== ATLAS_WIDTH) layerCanvas.width = ATLAS_WIDTH;
    if (layerCanvas.height !== LAYER_HEIGHT) layerCanvas.height = LAYER_HEIGHT;
    layerContext.clearRect(0, 0, ATLAS_WIDTH, LAYER_HEIGHT);
    if (layer === LETTERING_LAYER) {
      paintLettering(layerContext);
    } else {
      if (layer === MATERIAL_LAYER) {
        layerContext.fillStyle = "#808080";
        layerContext.fillRect(0, 0, ATLAS_WIDTH, LAYER_HEIGHT);
      }
      const image = layers[layer];
      if (image) layerContext.drawImage(image, 0, 0, ATLAS_WIDTH, LAYER_HEIGHT);
    }
    if (layerCanvasLost()) throw new Error("Button atlas canvas was lost during painting");
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      layer * LAYER_HEIGHT,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      layerCanvas,
    );
  }
  function initialize(gl: WebGLRenderingContext): Resources | null {
    let program: WebGLProgram | null = null,
      vertex: WebGLShader | null = null,
      fragment: WebGLShader | null = null,
      buffer: WebGLBuffer | null = null,
      texture: WebGLTexture | null = null;
    try {
      program = gl.createProgram();
      if (!program) throw new Error("Button program allocation failed");
      vertex = shader(gl, gl.VERTEX_SHADER, vertexSource);
      fragment = shader(gl, gl.FRAGMENT_SHADER, fragmentSource);
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error("Button renderer could not link");

      buffer = gl.createBuffer();
      if (!buffer) throw new Error("Button buffer allocation failed");
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
      gl.useProgram(program);
      for (const [name, size, offset] of [
        ["position", 3, 0],
        ["normal", 3, 3],
        ["uv", 2, 6],
        ["face", 1, 8],
      ] as const) {
        const location = gl.getAttribLocation(program, name);
        if (location < 0) throw new Error("Button attribute unavailable");
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, 36, offset * 4);
      }
      const uniforms = Object.fromEntries(
        uniformNames.map((name) => [name, gl.getUniformLocation(program!, name)]),
      ) as Resources["uniforms"];
      texture = gl.createTexture();
      if (!texture) throw new Error("Button texture allocation failed");
      gl.bindTexture(gl.TEXTURE_2D, texture);
      // Empty mask layers stay transparent until their images arrive.
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        ATLAS_WIDTH,
        ATLAS_HEIGHT,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      dirtyLayers.add(MATERIAL_LAYER);
      dirtyLayers.add(LETTERING_LAYER);
      layers.forEach((_, layer) => dirtyLayers.add(layer));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(uniforms.surfaceAtlas, 0);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.frontFace(gl.CW);
      gl.clearColor(0, 0, 0, 0);

      if (gl.getError() !== gl.NO_ERROR) throw new Error("Button graphics setup failed");
      return { program, buffer, texture, uniforms };
    } catch {
      if (program) {
        gl.useProgram(null);
        gl.deleteProgram(program);
      }
      if (buffer) gl.deleteBuffer(buffer);
      if (texture) gl.deleteTexture(texture);
      return null;
    } finally {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
    }
  }
  let state: ButtonState = {
    x: 0,
    y: 0,
    rx: 0,
    ry: 0,
    press: 0,
    copper: 0,
    pop: 0,
    flash: 0,
    response: 0,
    responseProgress: 0,
    responseColor: [0.38, 0.84, 0.8],
  };
  let retryTimer = 0;
  let canRetry = false;
  let previousFrame: { width: number; height: number } | undefined;
  function cancelRetry() {
    if (retryTimer) window.clearTimeout(retryTimer);
    retryTimer = 0;
  }
  function visible() {
    return !document.hidden && stage.clientWidth > 0 && stage.clientHeight > 0;
  }
  function resizeCanvas(width: number, height: number) {
    // Shrink before growing the other dimension to avoid a larger temporary buffer.
    if (height < canvas.height) canvas.height = height;
    if (width !== canvas.width) canvas.width = width;
    if (height > canvas.height) canvas.height = height;
  }
  // Measure only animation ticks, in units of a 60 Hz frame. A single
  // late frame (e.g. shader startup) should not change rendering quality.
  let samples = 0;
  let late = 0;
  let motionLimit = 2;
  let sharpenTimer = 0;
  let lastTick = 0;
  function animationRatio(elapsedFrames: number) {
    const native = Math.min(window.devicePixelRatio || 1, 2);
    // Scroll and texture updates can draw between ticks. Keep the same
    // buffer until the animation actually settles.
    if (!elapsedFrames) return sharpenTimer ? Math.min(native, motionLimit) : native;
    const now = performance.now();
    if (now - lastTick > 10_000) {
      samples = late = 0;
      motionLimit = 2;
    }
    lastTick = now;
    if (sharpenTimer) window.clearTimeout(sharpenTimer);
    sharpenTimer = 0;
    if (elapsedFrames > 1.35) late++;
    if (++samples === 8) {
      if (late >= 4) motionLimit = Math.min(native, motionLimit) > 1 ? 1 : 0.75;
      samples = late = 0;
    }
    if (motionLimit < native) {
      sharpenTimer = window.setTimeout(() => {
        sharpenTimer = 0;
        draw();
      }, 250);
    }
    return Math.min(native, motionLimit);
  }
  function suspend() {
    window.clearTimeout(sharpenTimer);
    sharpenTimer = samples = late = 0;
    motionLimit = 2;
    cancelRetry();
    stage.classList.remove("is-rendered");
    if (gl && resources && !gl.isContextLost()) {
      gl.useProgram(null);
      gl.deleteProgram(resources.program);
      gl.deleteBuffer(resources.buffer);
      gl.deleteTexture(resources.texture);
    }
    resources = null;
    dirtyLayers.clear();
    previousFrame = undefined;
    if (gl) resizeCanvas(1, 1);
    if (!layerCanvasLost()) {
      if (layerCanvas.width !== 1) layerCanvas.width = 1;
      if (layerCanvas.height !== 1) layerCanvas.height = 1;
    }
  }
  function graphicsFailed() {
    suspend();
    // A lost context needs its browser restoration event. Give other transient
    // failures one retry per activation without retrying on every draw.
    if (!canRetry || gl?.isContextLost() || layerCanvasLost()) return;
    canRetry = false;
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      rebuild();
    }, GRAPHICS_RETRY_DELAY);
  }
  function resume() {
    cancelRetry();
    canRetry = true;
    rebuild();
  }
  function rebuild() {
    if (!visible() || layerCanvasLost() || gl?.isContextLost()) return;
    if (!resources) {
      try {
        gl ??= canvas.getContext("webgl", {
          alpha: true,
          antialias: true,
          premultipliedAlpha: true,
        });
        if (!gl) throw new Error("Button WebGL context unavailable");
        resources = initialize(gl);
        if (!resources) throw new Error("Button graphics initialization failed");
      } catch {
        graphicsFailed();
        return;
      }
    }
    draw();
  }
  function draw(next: ButtonState = state, buttonWidth?: number, elapsedFrames = 0) {
    state = { ...next };
    if (!gl || !resources || !visible()) return;
    try {
      if (gl.isContextLost()) {
        suspend();
        return;
      }
      const direction = lettering.dir === "rtl" ? "rtl" : "ltr";
      if (paintedText !== lettering.textContent || paintedDirection !== direction)
        dirtyLayers.add(LETTERING_LAYER);
      if (dirtyLayers.size) {
        for (const layer of dirtyLayers) uploadLayer(gl, layer);
        dirtyLayers.clear();
        if (gl.getError() !== gl.NO_ERROR) throw new Error("Button atlas update failed");
      }
      const ratio = animationRatio(elapsedFrames);
      if (!render(gl, resources.uniforms, buttonWidth ?? button.offsetWidth, ratio))
        throw new Error("Button frame unavailable");
      stage.classList.add("is-rendered");
    } catch {
      graphicsFailed();
    }
  }
  function render(
    gl: WebGLRenderingContext,
    uniforms: Resources["uniforms"],
    buttonWidth: number,
    pixelRatio: number,
  ) {
    const root = document.documentElement;
    if (!root.clientWidth || !root.clientHeight) return false;
    const bounds = stage.getBoundingClientRect();
    const scene = projectButtonScene(
      state,
      buttonWidth,
      bounds,
      { width: root.clientWidth, height: root.clientHeight },
      previousFrame,
    );
    previousFrame = scene.frame;
    canvas.style.left = `${scene.frame.left - bounds.left}px`;
    canvas.style.top = `${scene.frame.top - bounds.top}px`;
    canvas.style.width = `${scene.frame.width}px`;
    canvas.style.height = `${scene.frame.height}px`;
    const width = scene.frame.width,
      height = scene.frame.height;
    const pixelWidth = Math.round(width * pixelRatio),
      pixelHeight = Math.round(height * pixelRatio);
    const resized = canvas.width !== pixelWidth || canvas.height !== pixelHeight;
    if (resized) resizeCanvas(pixelWidth, pixelHeight);
    // A browser under memory pressure may allocate a smaller drawing buffer.
    const { drawingBufferWidth, drawingBufferHeight } = gl;
    if (!drawingBufferWidth || !drawingBufferHeight) return false;
    gl.viewport(0, 0, drawingBufferWidth, drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2f(uniforms.viewport, width, height);
    gl.uniform2f(uniforms.origin, scene.originX, scene.originY);
    // A disconnected button keeps its metal finish but loses the warm backlight.
    if (state.powered === false) gl.uniform3f(uniforms.metalColor, 0.76, 0.65, 0.45);
    else gl.uniform3f(uniforms.metalColor, 1, 0.76, 0.23);
    gl.uniform1f(uniforms.copper, Math.max(0, Math.min(1, state.copper)));
    gl.uniform1f(uniforms.flash, state.flash || 0);
    gl.uniform1f(uniforms.response, state.response || 0);
    gl.uniform1f(uniforms.responseProgress, state.responseProgress || 0);
    gl.uniform1f(uniforms.holdLight, state.holdLight ?? 0);
    gl.uniform4f(
      uniforms.thoughtLight,
      state.thoughtLight?.glow ?? 0,
      state.thoughtLight?.wave ?? 0,
      state.thoughtLight?.radius ?? 0,
      state.thoughtAwardLight ?? 0,
    );
    gl.uniform1f(uniforms.powerLight, (state.drainLight ?? 0) + (state.bootLight ?? 0));
    gl.uniform1f(uniforms.readyLight, state.readyLight ?? 0);
    gl.uniform3f(uniforms.responseColor, ...(state.responseColor || [0.38, 0.84, 0.8]));
    const letterPose = projectButtonLettering(state);
    gl.uniform4f(
      uniforms.letteringPose,
      letterPose.scaleX,
      letterPose.scaleY,
      letterPose.shiftY,
      letterPose.ink,
    );
    gl.uniform2f(uniforms.letteringAccent, letterPose.charge, letterPose.sheen);
    gl.uniform1f(uniforms.letteringLight, letterPose.light);
    gl.uniform2f(uniforms.inkExtent, inkWidth, inkHeight);
    gl.uniform1f(uniforms.letteringOpacity, state.labelOpacity ?? 1);
    gl.uniformMatrix3fv(uniforms.rotation, false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniform3f(uniforms.translation, 0, 0, 0);
    gl.uniform1f(uniforms.scale, 1);
    gl.uniform1f(uniforms.shadow, 1);
    gl.uniform1f(uniforms.recession, 0);
    gl.uniform2f(uniforms.shadowCenter, scene.shadow.x, scene.shadow.y);
    gl.uniform2f(uniforms.shadowSize, scene.shadow.halfWidth, scene.shadow.halfHeight);
    gl.uniform1f(uniforms.shadowBlur, scene.shadow.blur);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // A translucent shadow is a background pass, never an occluding surface.
    gl.depthMask(false);
    gl.drawArrays(gl.TRIANGLES, solidCount, 6);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.uniformMatrix3fv(uniforms.rotation, false, scene.rotation);
    gl.uniform3f(uniforms.translation, scene.x, scene.y, scene.lift);
    gl.uniform1f(uniforms.recession, scene.recession);
    gl.uniform1f(uniforms.scale, scene.scale);
    gl.uniform1f(uniforms.shadow, 0);
    gl.drawArrays(gl.TRIANGLES, 0, solidCount);
    return !gl.isContextLost() && (!resized || gl.getError() === gl.NO_ERROR);
  }
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    suspend();
  });
  canvas.addEventListener("webglcontextrestored", resume);
  layerCanvas.addEventListener("contextrestored", () => {
    // A previously uploaded texture survives an isolated loss of the 2D canvas.
    if (resources) return;
    if (visible()) resume();
    else suspend();
  });
  const sources = [
    [MATERIAL_LAYER, "./button-material.svg"],
    [1, "./button-glow.svg"],
    [3, "./button-thought.svg"],
  ] as const;
  for (const [layer, source] of sources) {
    const image = new Image();
    image.onload = () => {
      layers[layer] = image;
      dirtyLayers.add(layer);
      draw();
    };
    image.src = source;
  }
  // A scrolled stage has a new screen-space origin even if its pose is idle.
  window.addEventListener("scroll", () => draw(), { passive: true });
  return { draw, resume, suspend };
}

export { createButtonRenderer };
