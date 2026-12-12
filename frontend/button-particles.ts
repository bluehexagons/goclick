import { motionPreference } from "./preferences.js";

// Distances and lifetimes stay short so successive clicks read as separate impacts.
type Palette = readonly [string, ...string[]];

interface Burst {
  jets: number;
  reach: number;
  lifetime: number;
  colors: Palette;
  style: "spark" | "dust" | "chip";
  gravity?: number;
  spray?: 1 | 2 | 3;
  ring?: boolean;
  glints?: boolean;
}

const gold = ["#ffbc44", "#ff8134", "#ffe18a"] as const;
const mint = ["#d5fff1", "#7ee9c0", "#43b998"] as const;
const violet = ["#f4e4ff", "#d4a7ff", "#a88aee"] as const;
const steel = ["#d1c5ad", "#9d9489", "#817f8b"] as const;
const bursts = {
  press: { jets: 4, spray: 2, reach: 32, lifetime: 190, colors: gold, style: "spark" },
  release: {
    jets: 8,
    spray: 3,
    reach: 83,
    lifetime: 440,
    glints: true,
    colors: gold,
    style: "spark",
  },
  heldRelease: {
    jets: 6,
    spray: 3,
    reach: 68,
    lifetime: 525,
    glints: true,
    colors: gold,
    style: "spark",
  },
  rebound: {
    jets: 9,
    spray: 3,
    reach: 106,
    lifetime: 510,
    glints: true,
    colors: gold,
    style: "spark",
  },
  unpowered: { jets: 5, reach: 24, lifetime: 350, colors: steel, style: "dust", gravity: 420 },
  hold: { jets: 5, reach: 21, lifetime: 340, colors: mint, style: "chip" },
  thought: { jets: 6, reach: 36, lifetime: 440, glints: true, colors: violet, style: "chip" },
  thoughtAward: {
    jets: 10,
    spray: 3,
    glints: true,
    reach: 92,
    lifetime: 570,
    colors: ["#ffffff", "#aaf1ff", "#a9b9ff"],
    style: "spark",
    gravity: 560,
  },
  fast: { jets: 5, reach: 26, lifetime: 220, colors: mint, style: "spark" },
  saved: { jets: 6, reach: 29, lifetime: 330, colors: ["#d3edff", "#74bfff"], style: "chip" },
  slow: { jets: 5, reach: 28, lifetime: 390, colors: violet, style: "chip", ring: true },
  error: {
    jets: 6,
    reach: 33,
    lifetime: 400,
    colors: ["#ffba9f", "#fc797b"],
    style: "chip",
    gravity: 810,
  },
  limited: {
    jets: 3,
    reach: 21,
    lifetime: 310,
    colors: ["#ffbf80", "#e5975d"],
    style: "chip",
    gravity: 640,
    ring: true,
  },
  boot: {
    jets: 6,
    spray: 3,
    reach: 61,
    lifetime: 430,
    glints: true,
    colors: mint,
    style: "spark",
  },
  drain: {
    jets: 5,
    reach: 16,
    lifetime: 480,
    colors: ["#f9bb82", "#b96d52"],
    style: "dust",
    gravity: 590,
  },
  loose: { jets: 5, reach: 33, lifetime: 290, colors: gold, style: "spark" },
  unplug: {
    jets: 6,
    spray: 3,
    reach: 84,
    lifetime: 480,
    glints: true,
    colors: gold,
    style: "spark",
  },
  dock: { jets: 4, reach: 19, lifetime: 330, colors: mint, style: "chip", ring: true },
  reconnect: {
    jets: 6,
    spray: 2,
    reach: 55,
    lifetime: 430,
    glints: true,
    colors: mint,
    style: "spark",
    ring: true,
  },
  slack: { jets: 5, reach: 21, lifetime: 400, colors: steel, style: "dust", gravity: 530 },
  tension: { jets: 5, reach: 26, lifetime: 260, colors: steel, style: "chip" },
} satisfies Record<string, Burst>;

export type ParticleEvent = keyof typeof bursts;

interface Point {
  x: number;
  y: number;
}

interface Source extends Point {
  rim?: (x: number, y: number) => Point;
  direction?: number;
  velocity?: Point;
}

// Allow several overlapping impacts. Retire stale particles if animation
// completion callbacks are delayed during sustained rapid clicks.
const maxParticles = 144;
const flightOffsets = [0, 0.07, 0.16, 0.28, 0.42, 0.57, 0.72, 0.86, 1];
type Shape = Burst["style"] | "glint";

// Sample the exact solution for linear drag and constant downward acceleration
// once at launch. The browser interpolates the flight without a simulation loop.
function flight(
  shape: Shape,
  vx: number,
  vy: number,
  gravity: number,
  lifetime: number,
  drag: number,
) {
  const heading = Math.atan2(vy, vx);
  const speed = Math.hypot(vx, vy);
  const spin = (Math.random() - 0.5) * 240;
  const peak = spin < 0 ? 0.16 : 0.42;
  const flare = shape === "glint";
  const dust = shape === "dust";
  const spark = shape === "spark";
  return flightOffsets.map((offset) => {
    const time = (offset * lifetime) / 1000;
    const decay = Math.exp(-drag * time);
    const drift = (1 - decay) / drag;
    const x = vx * drift;
    const y = vy * drift + (gravity * (time - drift)) / drag;
    const remaining = 1 - offset;
    let rotation = spin * (0.3 + drift * 2);
    let opacity = (1 - offset ** 3) * remaining ** 0.28;
    let width = 1 - offset * 0.48;
    let height = width;
    if (spark) {
      // Measure deflection relative to launch so a leftward arc crossing
      // ±180 degrees never interpolates through a full turn.
      const dropSpeed = gravity * drift;
      const bend = Math.atan2(
        Math.cos(heading) * dropSpeed,
        speed * decay + Math.sin(heading) * dropSpeed,
      );
      rotation = ((heading + bend) * 180) / Math.PI;
      const velocity = Math.hypot(vx * decay, vy * decay + dropSpeed);
      // Let the trail collapse to a pinprick at the apex of the arc.
      width = 0.15 + Math.min(1.45, velocity / 300) * remaining ** 0.5;
      height = 1 - offset * 0.38;
    } else if (flare) {
      const brightness = offset <= peak ? offset / peak : remaining / (1 - peak);
      opacity = brightness;
      width = height = brightness ** 1.5;
      rotation *= 0.32;
    } else if (dust) {
      opacity = 0.2 * remaining + 0.3 * Math.sin(Math.PI * offset) * remaining;
      width = height = 1 + offset * 0.32;
    }
    return {
      offset,
      opacity,
      transform: `translate(${x}px, ${y}px) rotate(${rotation}deg) scale(${width}, ${height})`,
    };
  });
}

export function createButtonParticles(stage: HTMLElement) {
  const layer = document.createElement("div");
  layer.className = "button-effects";
  layer.setAttribute("aria-hidden", "true");
  stage.append(layer);
  const active = new Map<HTMLElement, Animation>();

  function remove(node: HTMLElement) {
    const animation = active.get(node);
    if (!animation) return;
    active.delete(node);
    animation.cancel();
    node.remove();
  }

  function spawn(
    event: ParticleEvent,
    style: Shape | "ring",
    color: string,
    from: Point,
    size: number,
    frames: Keyframe[],
    lifetime: number,
  ) {
    const node = document.createElement("span");
    node.className = "button-particle";
    node.dataset.event = event;
    node.dataset.shape = style;
    node.style.setProperty("--particle-color", color);
    node.style.setProperty("--particle-size", `${size}px`);
    node.style.setProperty("left", `calc(50% + ${from.x}px)`);
    node.style.setProperty("top", `calc(50% + ${from.y}px)`);
    layer.append(node);
    const animation = node.animate(frames, { duration: lifetime });
    active.set(node, animation);
    const finish = () => remove(node);
    animation.finished.then(finish, finish);
  }

  function emit(event: ParticleEvent, { x, y, rim, direction, velocity }: Source) {
    if (motionPreference.matches || document.hidden || !stage.clientWidth || !stage.clientHeight)
      return;
    const {
      jets,
      reach,
      lifetime,
      colors,
      style,
      ring,
      glints,
      spray = 1,
      gravity = style === "spark" ? 1080 : 400,
    }: Burst = bursts[event];
    const limit = maxParticles - jets * spray - Number(Boolean(ring));
    while (active.size > limit) {
      const oldest = active.keys().next().value;
      if (!oldest) break;
      remove(oldest);
    }
    if (ring) {
      spawn(
        event,
        "ring",
        colors[0],
        { x, y },
        18,
        [
          { opacity: 0.45, transform: "scale(.5)", easing: "cubic-bezier(.13,.72,.3,1)" },
          { opacity: 0.22, transform: `scale(${reach / 15})`, offset: 0.35 },
          { opacity: 0, transform: `scale(${reach / 14})` },
        ],
        lifetime * 0.63,
      );
    }
    const aroundFace = rim && direction === undefined;
    const spread = direction === undefined ? Math.PI * 2 : Math.PI * 0.8;
    const start = direction === undefined ? Math.random() * spread : direction - spread / 2;
    // Each jet breaks into a fast leader, a thinner streak and a slower
    // ember. They leave the same point on the projected lip, then diverge.
    for (let jet = 0; jet < jets; jet++) {
      const bearing = start + (spread * (jet + 0.18 + Math.random() * 0.64)) / jets;
      // Distribute launch points around the wide face. A circular spread
      // crowds the top and bottom edges next to the progress and status text.
      const angle = aroundFace ? Math.atan2(Math.sin(bearing), Math.cos(bearing) * 1.7) : bearing;
      const from = rim?.(Math.cos(angle), Math.sin(angle)) ?? { x, y };
      const energy = 0.8 + Math.random() * 0.4;
      const side = Math.random() < 0.5 ? -1 : 1;
      for (let i = 0; i < spray; i++) {
        const fleck = i === 2 || (spray === 1 && jet % 3 === 0 && style === "spark");
        const glint = glints && jet % (spray === 1 ? 5 : 4) === 1 && i === spray - 1;
        const shape = glint ? "glint" : fleck ? "chip" : style;
        const duration = lifetime * (glint ? 1.18 : 0.8 + Math.random() * 0.32);
        const drag = 4.3 + Math.random() * 1.6;
        const scatter = i === 0 ? 0 : (i === 1 ? side : -side) * (0.12 + Math.random() * 0.39);
        const launch = angle + scatter;
        const distance = reach * energy * (i === 0 ? 1 : i === 1 ? 0.72 : 0.47);
        const impulse = (distance * drag) / (1 - Math.exp((-drag * lifetime) / 1000));
        const vx = Math.cos(launch) * impulse + (velocity?.x ?? 0);
        const vy = Math.sin(launch) * impulse * (aroundFace ? 0.72 : 1) + (velocity?.y ?? 0);
        const color = colors[(jet + i) % colors.length] ?? colors[0];
        const size = glint
          ? 11 + Math.random() * 6
          : (i === 0 ? 3.35 : 2.25) + Math.random() * 0.85;
        spawn(
          event,
          shape,
          color,
          from,
          size,
          flight(shape, vx, vy, gravity, duration, drag),
          duration,
        );
      }
    }
  }

  return {
    emit,
    clear() {
      for (const node of active.keys()) remove(node);
    },
  };
}
