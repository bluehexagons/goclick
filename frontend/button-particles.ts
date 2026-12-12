import { motionPreference } from "./preferences.js";

// Distances and lifetimes stay short so successive clicks read as separate impacts.
type Palette = readonly [string, ...string[]];

interface Burst {
  count: number;
  reach: number;
  lifetime: number;
  colors: Palette;
  style: "spark" | "dust" | "chip";
  fall?: number;
  ring?: boolean;
  glints?: boolean;
}

const gold = ["#fff0b0", "#ffca64", "#ec9560"] as const;
const mint = ["#d5fff1", "#7ee9c0", "#43b998"] as const;
const violet = ["#f4e4ff", "#d4a7ff", "#a88aee"] as const;
const steel = ["#d1c5ad", "#9d9489", "#817f8b"] as const;
const bursts = {
  press: { count: 6, reach: 29, lifetime: 180, colors: gold, style: "spark" },
  release: {
    count: 15,
    reach: 60,
    lifetime: 340,
    glints: true,
    colors: gold,
    style: "spark",
    fall: 12,
  },
  heldRelease: {
    count: 11,
    reach: 50,
    lifetime: 420,
    glints: true,
    colors: gold,
    style: "chip",
    fall: 28,
  },
  rebound: { count: 21, reach: 78, lifetime: 425, glints: true, colors: gold, style: "spark" },
  unpowered: { count: 5, reach: 24, lifetime: 350, colors: steel, style: "dust", fall: 17 },
  hold: { count: 5, reach: 21, lifetime: 340, colors: mint, style: "chip" },
  thought: { count: 6, reach: 36, lifetime: 440, glints: true, colors: violet, style: "chip" },
  thoughtAward: {
    count: 24,
    glints: true,
    reach: 70,
    lifetime: 570,
    colors: ["#ffffff", "#aaf1ff", "#a9b9ff"],
    style: "spark",
    fall: 12,
  },
  fast: { count: 5, reach: 26, lifetime: 220, colors: mint, style: "spark" },
  saved: { count: 6, reach: 29, lifetime: 330, colors: ["#d3edff", "#74bfff"], style: "chip" },
  slow: { count: 5, reach: 28, lifetime: 390, colors: violet, style: "chip", ring: true },
  error: {
    count: 6,
    reach: 33,
    lifetime: 400,
    colors: ["#ffba9f", "#fc797b"],
    style: "chip",
    fall: 31,
  },
  limited: {
    count: 3,
    reach: 21,
    lifetime: 310,
    colors: ["#ffbf80", "#e5975d"],
    style: "chip",
    fall: 13,
    ring: true,
  },
  boot: { count: 14, reach: 47, lifetime: 430, glints: true, colors: mint, style: "spark" },
  drain: {
    count: 5,
    reach: 16,
    lifetime: 480,
    colors: ["#f9bb82", "#b96d52"],
    style: "dust",
    fall: 37,
  },
  loose: { count: 5, reach: 33, lifetime: 290, colors: gold, style: "spark" },
  unplug: {
    count: 16,
    reach: 67,
    lifetime: 480,
    glints: true,
    colors: gold,
    style: "spark",
    fall: 24,
  },
  dock: { count: 4, reach: 19, lifetime: 330, colors: mint, style: "chip", ring: true },
  reconnect: {
    count: 12,
    reach: 49,
    lifetime: 430,
    glints: true,
    colors: mint,
    style: "spark",
    ring: true,
  },
  slack: { count: 5, reach: 21, lifetime: 400, colors: steel, style: "dust", fall: 26 },
  tension: { count: 5, reach: 26, lifetime: 260, colors: steel, style: "chip" },
} satisfies Record<string, Burst>;

export type ParticleEvent = keyof typeof bursts;

interface Point {
  x: number;
  y: number;
}

interface Source extends Point {
  rim?: (x: number, y: number) => Point;
  direction?: number;
}

// Allow several overlapping impacts. Retire stale particles if animation
// completion callbacks are delayed during sustained rapid clicks.
const maxParticles = 144;
const particleFrameOffsets = [0, 0.16, 0.38, 0.68, 1];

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
    style: Burst["style"] | "ring" | "glint",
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

  function emit(event: ParticleEvent, { x, y, rim, direction }: Source) {
    if (motionPreference.matches || document.hidden || !stage.clientWidth || !stage.clientHeight)
      return;
    const { count, reach, lifetime, colors, style, ring, glints, fall = 0 }: Burst = bursts[event];
    const limit = maxParticles - count - Number(Boolean(ring));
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
    const spread = direction === undefined ? Math.PI * 2 : Math.PI * 0.8;
    const start = direction === undefined ? Math.random() * spread : direction - spread / 2;
    for (let i = 0; i < count; i++) {
      const angle = start + (spread * (i + 0.2 + Math.random() * 0.6)) / count;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const distance = reach * (0.55 + Math.random() * 0.55);
      const travelX = dx * distance;
      const travelY = dy * distance;
      const rotation = (angle * 180) / Math.PI;
      const from = rim?.(dx, dy) ?? { x, y };
      const color = colors[i % colors.length] ?? colors[0];
      // Let a few hot flecks catch the light after the fast streaks pass.
      if (glints && i % 5 === 2) {
        const spin = Math.random() * 40 - 20;
        const peak = 0.24 + Math.random() * 0.18;
        const flare = (offset: number, scale: number, opacity: number) => {
          const drift = 1 - (1 - offset) ** 3;
          const rise = travelY * drift + fall * offset ** 2;
          return {
            offset,
            opacity,
            transform: `translate(${travelX * drift}px, ${rise}px) rotate(${spin + offset * 55}deg) scale(${scale})`,
          };
        };
        spawn(
          event,
          "glint",
          color,
          from,
          13 + Math.random() * 9,
          [flare(0, 0.15, 0), flare(peak, 1, 1), flare(peak + 0.22, 0.58, 0.74), flare(1, 0, 0)],
          lifetime * 1.28,
        );
        continue;
      }
      const shape = style === "spark" && i % 3 === 0 ? "chip" : style;
      const turn = shape === "chip" ? (Math.random() - 0.5) * 150 : 0;
      const size = shape === "spark" ? 2.6 + Math.random() : 2.4 + Math.random() * 2;
      const dust = shape === "dust";
      const spark = shape === "spark";
      const drop = fall + (shape === "chip" ? 10 : 0);
      spawn(
        event,
        shape,
        color,
        from,
        size,
        particleFrameOffsets.map((offset) => {
          // The initial push loses speed while gravity keeps building.
          const drift = 1 - (1 - offset) ** (spark ? 4 : dust ? 1.5 : 2.6);
          const rise = travelY * drift + drop * offset ** 2;
          const remaining = 1 - offset;
          const opacity = dust
            ? 0.2 * remaining + 0.3 * Math.sin(Math.PI * offset) * remaining
            : 0.98 * (1 - offset ** 1.4) * remaining ** (spark ? 0.45 : 0.34);
          const width = spark
            ? 0.15 + 1.2 * remaining ** 1.5
            : dust
              ? 1 + offset * 0.32
              : 1 - offset * 0.58;
          // As each spark slows, its trail follows the tangent of the falling arc.
          const speed = distance * 4 * remaining ** 3;
          const gravity = 2 * drop * offset;
          const bend = spark
            ? (Math.atan2(dx * gravity, speed + dy * gravity) * 180) / Math.PI
            : turn * drift;
          const height = spark ? 0.52 + 0.48 * remaining : width;
          return {
            offset,
            opacity,
            transform: `translate(${travelX * drift}px, ${rise}px) rotate(${rotation + bend}deg) scale(${width}, ${height})`,
          };
        }),
        lifetime * (0.82 + Math.random() * 0.32),
      );
    }
  }

  return {
    emit,
    clear() {
      for (const node of active.keys()) remove(node);
    },
  };
}
