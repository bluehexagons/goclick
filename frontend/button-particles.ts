import {
  buttonSeam,
  groundZ,
  groundShadow,
  rotateButtonVector,
  type projectButtonPose,
} from "./button-geometry.js";
import { motionPreference } from "./preferences.js";

// Distances and lifetimes stay short so successive clicks read as separate impacts.
type Palette = readonly [string, ...string[]];

interface Burst {
  jets: number;
  reach: number;
  lifetime: number;
  colors: Palette;
  style: "spark" | "dust" | "chip";
  spray?: 1 | 2 | 3;
  ring?: boolean;
  foreground?: boolean;
}

const gold = ["#ffaf48", "#ed6a28", "#ffa336"] as const;
const mint = ["#d5fff1", "#7ee9c0", "#43b998"] as const;
const violet = ["#f4e4ff", "#d4a7ff", "#a88aee"] as const;
const steel = ["#d1c5ad", "#9d9489", "#817f8b"] as const;
const bursts = {
  press: { jets: 4, spray: 2, reach: 31, lifetime: 94, colors: gold, style: "spark" },
  release: { jets: 6, spray: 3, reach: 65, lifetime: 170, colors: gold, style: "spark" },
  heldRelease: { jets: 5, spray: 3, reach: 54, lifetime: 195, colors: gold, style: "spark" },
  rebound: { jets: 7, spray: 3, reach: 88, lifetime: 202, colors: gold, style: "spark" },
  unpowered: { jets: 5, reach: 22, lifetime: 245, colors: steel, style: "dust" },
  hold: { jets: 4, reach: 20, lifetime: 145, colors: mint, style: "chip" },
  thought: { jets: 5, reach: 28, lifetime: 190, colors: violet, style: "chip", foreground: true },
  thoughtAward: {
    jets: 8,
    spray: 3,
    reach: 75,
    lifetime: 215,
    colors: ["#bcddff", "#7dd6f7", "#a9b9ff"],
    style: "spark",
  },
  slow: {
    jets: 4,
    reach: 24,
    lifetime: 180,
    colors: violet,
    style: "chip",
    ring: true,
    foreground: true,
  },
  error: {
    jets: 5,
    reach: 31,
    lifetime: 210,
    colors: ["#ff9679", "#fc797b"],
    style: "chip",
    foreground: true,
  },
  limited: {
    jets: 3,
    reach: 20,
    lifetime: 175,
    colors: ["#ffbf80", "#e5975d"],
    style: "chip",
    ring: true,
    foreground: true,
  },
  boot: { jets: 6, spray: 3, reach: 53, lifetime: 181, colors: mint, style: "spark" },
  drain: { jets: 5, reach: 16, lifetime: 295, colors: ["#f9bb82", "#b96d52"], style: "dust" },
  loose: { jets: 5, reach: 31, lifetime: 124, colors: gold, style: "spark" },
  unplug: { jets: 6, spray: 3, reach: 75, lifetime: 195, colors: gold, style: "spark" },
  dock: { jets: 4, reach: 18, lifetime: 160, colors: mint, style: "chip", ring: true },
  reconnect: {
    jets: 6,
    spray: 2,
    reach: 47,
    lifetime: 172,
    colors: mint,
    style: "spark",
    ring: true,
  },
  slack: { jets: 5, reach: 21, lifetime: 244, colors: steel, style: "dust" },
  tension: { jets: 5, reach: 26, lifetime: 150, colors: steel, style: "chip" },
} satisfies Record<string, Burst>;

export type ParticleEvent = keyof typeof bursts;

interface Point {
  x: number;
  y: number;
}

interface Source extends Point {
  pose?: ReturnType<typeof projectButtonPose>;
  direction?: number;
  velocity?: Point;
}

// Allow several overlapping impacts. Retire stale particles if animation
// completion callbacks are delayed during sustained rapid clicks.
const maxParticles = 144;
type Shape = Burst["style"];
type Vector = Point & { z: number };

// The camera looks down the Z axis. Fragments fly out along the wall,
// strike the shadow plane and skip once, losing tangential speed on impact.
// Bake the contact and apex into the browser animation, even on slow frames.
export function debrisFlight(shape: Shape, from: Vector, velocity: Vector, lifetime: number) {
  const seconds = lifetime / 1000;
  const shadow: Keyframe[] = [];
  const chip = shape === "chip";
  const dust = shape === "dust";
  const gravity = 5600;
  const impactSpeed = Math.sqrt(velocity.z ** 2 + 2 * gravity * (from.z - groundZ));
  const contact = (velocity.z + impactSpeed) / gravity;
  const bounce = impactSpeed * (chip ? 0.33 : 0.18);
  const apex = contact + bounce / gravity;
  const rest = contact + (2 * bounce) / gravity;
  const samples = [0, 0.09, 0.22, 0.4, 0.63, 0.82, 1];
  for (const time of [contact, apex, rest]) {
    if (time > 0 && time < seconds) samples.push(time / seconds);
  }
  const drag = dust ? 5 : chip ? 9 : 14;
  const spin = (Math.random() < 0.5 ? -1 : 1) * (1150 + Math.random() * 1400);
  let heading = Math.atan2(velocity.y, velocity.x);
  const frames = samples
    .sort((a, b) => a - b)
    .map((offset) => {
      const t = seconds * offset;
      const after = Math.max(0, t - contact);
      const z =
        t < contact
          ? from.z + velocity.z * t - 0.5 * gravity * t * t
          : groundZ + Math.max(0, bounce * after - 0.5 * gravity * after * after);
      const vz = t < contact ? velocity.z - gravity * t : t < rest ? bounce - gravity * after : 0;
      const slip = 0.53;
      const decay = Math.exp(-drag * t);
      const before = Math.exp(-drag * Math.min(t, contact));
      const travel = (1 - before + slip * (before - decay)) / drag;
      const x = velocity.x * travel;
      const y = velocity.y * travel + 370 * t * t;
      const speed = decay * (t < contact ? 1 : slip);
      // Aim the streak along its perspective-projected velocity, including
      // the change of apparent direction when debris strikes the backplate.
      const vx = velocity.x * speed + ((from.x + x) * vz) / (850 - z);
      const vy = velocity.y * speed + 740 * t + ((from.y + y) * vz) / (850 - z);
      const turn = Math.atan2(vy, vx) - heading;
      heading += Math.atan2(Math.sin(turn), Math.cos(turn));
      const cool = 1 - offset;
      const rotation = (heading * 180) / Math.PI;
      const transform = `translate3d(${x}px, ${y}px, ${z}px)`;
      if (shape === "spark") {
        const length = 0.15 + Math.min(1.18, Math.hypot(vx, vy) / 605) * cool;
        return {
          offset,
          opacity: 0.85 * cool ** 0.92,
          transform: `${transform} rotate(${rotation}deg) scale(${length}, ${0.56 + cool * 0.44})`,
        };
      }
      const roll = spin * (t - after * 0.64);
      if (chip) {
        const hit = groundShadow(from.x + x, from.y + y, z);
        const softness = 1 + (z - groundZ) / 42;
        shadow.push({
          offset,
          opacity: (0.56 * cool) / softness,
          transform: `translate3d(${hit.x - from.x}px, ${hit.y - from.y}px, ${groundZ}px) scale(${softness})`,
        });
      }
      return {
        offset,
        opacity: dust ? 0.26 * cool : 0.78 * cool ** 0.8,
        transform: `${transform} rotate(${rotation + roll * 0.34}deg) rotateX(${dust ? 0 : roll}deg)`,
      };
    });
  return { frames, shadow };
}

export function createButtonParticles(stage: HTMLElement) {
  const debrisLayer = document.createElement("div");
  debrisLayer.className = "button-effects";
  debrisLayer.setAttribute("aria-hidden", "true");
  const feedbackLayer = document.createElement("div");
  feedbackLayer.className = "button-feedback-effects";
  feedbackLayer.setAttribute("aria-hidden", "true");
  stage.append(debrisLayer, feedbackLayer);
  const active = new Map<HTMLElement, Animation>();

  function remove(node: HTMLElement) {
    const animation = active.get(node);
    if (!animation) return;
    active.delete(node);
    animation.cancel();
    node.remove();
  }

  function spawn(
    layer: HTMLElement,
    event: ParticleEvent,
    style: Shape | "ring" | "shadow",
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

  function emit(event: ParticleEvent, { x, y, pose, direction, velocity }: Source) {
    if (motionPreference.matches || document.hidden || !stage.clientWidth || !stage.clientHeight)
      return;
    const {
      jets,
      reach,
      lifetime,
      colors,
      style,
      ring,
      spray = 1,
      foreground,
    }: Burst = bursts[event];
    const layer = foreground ? feedbackLayer : debrisLayer;
    const shadows = !foreground && (spray === 3 || style === "chip") ? jets : 0;
    const limit = maxParticles - jets * spray - shadows - Number(Boolean(ring));
    while (active.size > limit) {
      const oldest = active.keys().next().value;
      if (!oldest) break;
      remove(oldest);
    }
    if (ring) {
      spawn(
        layer,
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
    const aroundFace = pose && direction === undefined;
    const spread = direction === undefined ? Math.PI * 2 : Math.PI * 0.8;
    const start = direction === undefined ? Math.random() * spread : direction - spread / 2;
    for (let jet = 0; jet < jets; jet++) {
      const bearing = start + (spread * (jet + 0.08 + Math.random() * 0.84)) / jets;
      const angle = aroundFace ? Math.atan2(Math.sin(bearing), Math.cos(bearing) * 1.7) : bearing;
      const from = pose
        ? buttonSeam(pose, Math.cos(angle), Math.sin(angle))
        : { x, y, z: 0, normal: angle };
      const energy = 0.75 + Math.random() * 0.55;
      const launch = from.normal + (Math.random() - 0.5) * 0.94;
      for (let i = 0; i < spray; i++) {
        const shape = i === 2 ? "chip" : style;
        const duration = lifetime * (0.86 + Math.random() * 0.25) * (i === 2 ? 1.24 : 1);
        const scatter = launch + (Math.random() - 0.5) * (i === 0 ? 0.2 : 0.95);
        const impulse = reach * energy * (shape === "spark" ? 20 : 14) * (1 - i * 0.19);
        const dx = Math.cos(scatter) * impulse;
        const dy = Math.sin(scatter) * impulse * (aroundFace ? 0.78 : 1);
        const dz = -85 - Math.random() * 220;
        // Rotate the impulse with the actual tilted side wall.
        const v = pose ? rotateButtonVector(pose, dx, dy, dz) : { x: dx, y: dy, z: dz };
        v.x += velocity?.x ?? 0;
        v.y += velocity?.y ?? 0;
        const color = colors[(jet + i) % colors.length] ?? colors[0];
        const size = (shape === "spark" ? 2.15 : 3.25) + Math.random() * 0.8;
        const { frames, shadow } = debrisFlight(shape, from, v, duration);
        if (!foreground && shadow.length)
          spawn(debrisLayer, event, "shadow", "#000", from, size, shadow, duration);
        spawn(layer, event, shape, color, from, size, frames, duration);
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
