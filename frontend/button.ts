import { motionPreference } from "./preferences.js";
import {
  createPlugPullTracker,
  createPlugSwing,
  fadeThoughtLight,
  holdBeat,
  holdLighting,
  outletSockets,
  outletScaleFor,
  plugTransitionDuration,
  powerDrainDuration,
  powerDrainLighting,
  projectButtonLettering,
  projectButtonPose,
  projectButtonPower,
  reducedThoughtAwardDuration,
  thoughtAwardDuration,
  thoughtAwardLighting,
  thoughtHoldDuration,
  thoughtLighting,
  thoughtReleaseDuration,
  thoughtSettleDuration,
  thoughtWaveWidth,
} from "./button-geometry.js";
import type { OutletSocket, PlugState } from "./button-geometry.js";
import { createButtonRenderer } from "./button-3d.js";
import { createButtonParticles } from "./button-particles.js";
import type { ParticleEvent } from "./button-particles.js";
import { required } from "./dom.js";
import { clickSound } from "./sound.js";
import { powerBootDuration, powerBootLighting, powerBootSteps } from "./power-sequence.js";
import { currentLanguage, message } from "./i18n.js";
import { buttonAchievementBits } from "./types.js";
import type {
  ButtonController,
  ButtonInteraction,
  ButtonResponseEffect,
  ButtonState,
  ResponseState,
  Renderer,
} from "./types.js";

// Holds never auto-score; cancelled/outside releases never activate the button.
const PRESS_ATTACK_MS = 24;
const PRESS_START_DEPTH = 0.7;
const PRESS_START_COMPRESSION = -0.033;
const PRESS_FLASH_PEAK_MS = 30;
const QUICK_TAP_MS = 90;
const TAP_RELEASE_MS = 70;
const HOLD_RELEASE_MS = 110;
const DRAG_COAST_MS = 48;
const LABEL_REVEAL_MS = 180;
const PLUG_DWELL_MS = 3000;
const PLUG_SEAT_MS = 200;
const PLUG_BOOT_DELAY_MS = 145;
const RESET_BOOT_DELAY_MS = 46;
const CORD_MODE_MS = 260;
const THOUGHT_ECHO_MS = 550;
const BOOT_PARTICLE_MS = powerBootSteps.at(-1)!.at;
const responseTiming = {
  fast: { duration: 185, attack: 0, strength: 0.8 },
  saved: { duration: 295, attack: 30, strength: 0.88 },
  slow: { duration: 480, attack: 85, strength: 0.94 },
  error: { duration: 420, attack: 0, strength: 1 },
  limited: { duration: 250, attack: 0, strength: 0.85 },
};
const tactileButtons = new Map<HTMLButtonElement, ButtonController>();
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-tactile-button]")) {
  const maybeStage = button.closest<HTMLElement>(".button-stage");
  if (!maybeStage) throw new Error("Tactile button needs a stage");
  const stage: HTMLElement = maybeStage;
  const rig = required(".button-rig", stage);
  rig.style.setProperty("--thought-wave-width", `${thoughtWaveWidth * 100}%`);
  const label = required(".button-label", button);
  let releaseSound: ButtonController["releaseSound"];
  let labelText = label.textContent;
  let labelDirection = label.dir;
  let labelChangedAt: number | null = null;
  const power = stage.querySelector<SVGSVGElement>(".button-power");
  const outletPicture = power?.querySelector<SVGGElement>(".power-outlet");
  const cords = power?.querySelectorAll<SVGPathElement>(".power-cord");
  const plug = power?.querySelector<SVGGElement>(".power-plug");
  const plugControl = stage.querySelector<HTMLButtonElement>(".plug-control");
  const outletControl = stage.querySelector<HTMLButtonElement>(".outlet-control");
  const outletOverlay = stage.querySelector<SVGSVGElement>(".outlet-power-overlay");
  const plugEdge = stage.querySelector<SVGRectElement>(".plug-edge");
  const gameButton = button.id === "click-button";
  const thoughtStatus = gameButton ? stage.querySelector<HTMLElement>(".thought-status") : null;
  const plugPulls = createPlugPullTracker();
  const plugSwing = createPlugSwing();
  let plugState: PlugState = "seated";
  let cordSlack = false;
  let slackChange: { from: number; startedAt: number } | null = null;
  let plugStartedAt: number | null = null;
  let looseBeforeDetach = 1;
  let outletTripped = false;
  let drainStartedAt: number | null = null;
  let bootStartedAt: number | null = null;
  let bootParticlesPlayed = false;
  let booted = false;
  let outletContact: { id: number; x: number; y: number } | null = null;
  let socket: OutletSocket = "bottom";
  let outletScale = 1;
  const socketY = (which: OutletSocket) => outletSockets[which] * outletScale;
  let docking: {
    socket: OutletSocket;
    x: number;
    y: number;
    angle: number;
    startedAt: number;
  } | null = null;
  let dockWhileParked = false;
  let dockTimer = 0;
  let plugTap: { id: number; x: number; y: number } | null = null;
  let seating: { x: number; y: number; angle: number; startedAt: number } | null = null;
  let plugPosition = { x: 0, y: 0 };
  const readout = gameButton ? document.querySelector<HTMLElement>(".game-readout") : null;
  let readoutOffset = 0;
  let readoutOpacity = 1;
  const particles = createButtonParticles(stage);
  const reducedMotion = motionPreference;
  const keys = ["x", "y", "rx", "ry", "pop"] as const;
  const current: ButtonState = {
    x: 0,
    y: 0,
    rx: 0,
    ry: 0,
    press: 0,
    labelCharge: 0,
    labelPhase: 0,
    copper: 0,
    pop: 0,
    flash: 0,
    response: 0,
    responseProgress: 0,
    responseColor: [0.35, 0.67, 0.94],
  };
  const target = { ...current },
    velocity = { ...current };
  let renderer: Renderer | null = null;
  let stageWasVisible = false;
  let setupFrame = 0,
    frame = 0,
    lastFrame = 0;
  const pointers = new Map<
    number,
    {
      x: number;
      y: number;
      startX: number;
      startY: number;
      vx: number;
      vy: number;
      movedAt: number;
    }
  >();
  let dragFromX = 0,
    dragFromY = 0;
  let dragOriginX = 0,
    dragOriginY = 0;
  let coastUntil = 0;
  let coastFromX = 0,
    coastFromY = 0;
  let activeKey: string | null = null;
  let mouseGrip: number | null = null;
  let mouseOver = false;
  let hoverPoint: { x: number; y: number } | null = null;
  let readiness = 0;
  let activatingRelease = false;
  let releaseAchievements = 0;
  let thoughtHold: { language: string; timer: number } | null = null;
  let thoughtRelease: { startedAt: number; glow: number } | null = null;
  let thoughtAwardedAt: number | null = null;
  let thoughtAwardTimer = 0;
  let thoughtEcho: HTMLElement | null = null;
  let thoughtEchoTimer = 0;
  let pressedAt = 0,
    pressFrom = 0,
    releasedAt: number | null = null,
    releaseDepth = 0,
    releaseCopper = 0,
    releaseDuration = TAP_RELEASE_MS,
    holdTimer = 0,
    beatTimer = 0,
    phase: "idle" | "pressed" | "held" = "idle";
  let responsePulse:
    | ((typeof responseTiming)[keyof typeof responseTiming] & {
        startedAt: number;
      })
    | null = null;
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

  // Cooldown keeps the control physically enabled for tactile feedback.
  const clickBlocked = () => button.getAttribute("aria-disabled") === "true";

  function emitFace(event: ParticleEvent, direction?: number) {
    if (reducedMotion.matches) return;
    const pose = projectButtonPose(current, button.offsetWidth);
    // Inherit a fraction of the moving lip's velocity (measured per 60 Hz
    // step) while keeping fast swipes from sweeping the entire spray away.
    const carry = (60 * 0.25) / Math.max(1, Math.hypot(velocity.x, velocity.y) / 8);
    particles.emit(event, {
      velocity: { x: velocity.x * carry, y: velocity.y * carry },
      x: current.x,
      y: current.y,
      pose,
      direction,
    });
  }

  function readyTarget() {
    return Number(
      !button.disabled &&
        !document.hidden &&
        ((buttonStaysPut() ? isOverParkedButton() : mouseOver) ||
          (document.activeElement === button &&
            document.documentElement.dataset.focusInput === "keyboard" &&
            document.hasFocus())),
    );
  }

  function plugProgress(time: number) {
    if (plugState === "seated" || plugStartedAt === null) return 1;
    return clamp((time - plugStartedAt) / plugTransitionDuration[plugState], 0, 1);
  }

  function buttonStaysPut() {
    return plugState === "unplugged" || cordSlack;
  }

  function isOverParkedButton(rect = stage.getBoundingClientRect()) {
    if (!hoverPoint || !rect.width || !rect.height) return false;
    // The face can rotate away from the cursor. Use its level footprint so
    // crossing a transformed edge cannot turn the tilt itself on and off.
    const x = hoverPoint.x - (rect.left + rect.width / 2 + current.x);
    const y = hoverPoint.y - (rect.top + rect.height / 2 + current.y);
    return Math.abs(x) <= button.offsetWidth / 2 && Math.abs(y) <= button.offsetHeight / 2;
  }

  function cordSlackAmount(time: number) {
    const destination = cordSlack ? 1 : 0;
    if (!slackChange) return destination;
    const { from, startedAt } = slackChange;
    const progress = clamp((time - startedAt) / CORD_MODE_MS, 0, 1);
    if (progress === 1) slackChange = null;
    return destination + (from - destination) * (1 - progress) ** 2;
  }

  function alignPlug(cable: ReturnType<typeof projectButtonPower> | null, time: number) {
    if (!power) return;
    const nextSocket = cable?.dockSocket;
    const previous = docking;
    const next =
      cable && nextSocket
        ? {
            socket: nextSocket,
            x: cable.startX,
            y: cable.startY,
            angle: cable.plugAngle,
            startedAt: previous?.socket === nextSocket ? previous.startedAt : time,
          }
        : null;
    docking = next;
    if (next?.socket === previous?.socket) return;
    window.clearTimeout(dockTimer);
    plugTap = null;
    if (plugControl) {
      const key = next ? "reconnectPlug" : "cordSlack";
      const label = message(key);
      plugControl.setAttribute("data-i18n-aria-label", key);
      plugControl.setAttribute("data-i18n-title", key);
      plugControl.setAttribute("aria-label", label);
      plugControl.setAttribute("title", label);
      if (next) plugControl.removeAttribute("aria-pressed");
      else plugControl.setAttribute("aria-pressed", String(cordSlack));
    }
    if (next) {
      power.dataset.dock = next.socket;
      particles.emit("dock", { x: 0, y: socketY(next.socket) });
      dockTimer = window.setTimeout(reconnectPlug, PLUG_DWELL_MS);
    } else delete power.dataset.dock;
  }

  function bootIfVisible() {
    if (
      !gameButton ||
      !power ||
      booted ||
      document.hidden ||
      !stage.clientWidth ||
      !stage.clientHeight
    )
      return;
    booted = true;
    if (current.powered === false) return;
    clickSound.hardware("boot");
    if (!reducedMotion.matches) {
      bootStartedAt = performance.now();
      bootParticlesPlayed = false;
      animate();
    }
  }

  function updatePower(time: number, bootDelay = 0) {
    const powered = !outletTripped && plugState !== "unplugged";
    if ((current.powered !== false) === powered) return false;
    current.powered = powered;
    stage.classList.toggle("is-unpowered", !powered);
    clickSound.setPowered(powered);
    if (powered) {
      drainStartedAt = null;
      bootStartedAt = reducedMotion.matches ? null : time + bootDelay;
      bootParticlesPlayed = false;
      if (phase !== "idle") {
        current.copper = 1;
        current.labelCharge = reducedMotion.matches ? 0 : 1;
        scheduleHoldBeat();
      }
    } else {
      bootStartedAt = null;
      drainStartedAt = reducedMotion.matches ? null : time;
      releaseCopper = 0;
      current.copper = current.flash = current.holdLight = current.labelCharge = 0;
      clearResponse();
      particles.clear();
      emitFace("drain");
      window.clearTimeout(beatTimer);
    }
    return powered;
  }

  function reconnectPlug(gesture = false) {
    if (
      !power ||
      !docking ||
      (!pointers.size && !dockWhileParked) ||
      button.disabled ||
      document.hidden ||
      !stage.clientWidth ||
      !stage.clientHeight
    )
      return;
    const { socket: nextSocket, x, y, angle } = docking;
    const restoreFocus = plugControl && document.activeElement === plugControl;
    const time = performance.now();
    alignPlug(null, time);
    dockWhileParked = false;
    socket = nextSocket;
    seating = reducedMotion.matches ? null : { x, y, angle, startedAt: time };
    plugState = power.dataset.plug = "seated";
    plugStartedAt = null;
    plugPulls.reseat();
    if (outletControl) outletControl.disabled = false;
    const poweredOn = updatePower(time, PLUG_BOOT_DELAY_MS);
    particles.emit("reconnect", { x: 0, y: socketY(nextSocket) });
    clickSound.hardware("plug-in", {
      gesture,
      bootDelay: poweredOn ? PLUG_BOOT_DELAY_MS : undefined,
    });
    if (pointers.size) {
      // Start measuring fresh tugs here while preserving the dragged position.
      dragFromX = target.x;
      dragFromY = target.y;
      aimPointers();
    } else {
      if (!buttonStaysPut()) target.x = target.y = 0;
      animate();
    }
    if (!reducedMotion.matches) paint();
    if (restoreFocus) button.focus({ preventScroll: true });
    button.dispatchEvent(
      new CustomEvent<ButtonInteraction>("button-interaction", {
        detail: { interaction: "reconnect", socket: nextSocket },
      }),
    );
  }

  function activatePlug() {
    if (
      plugState !== "unplugged" ||
      !plugControl ||
      plugControl.hidden ||
      button.disabled ||
      document.hidden
    )
      return;
    if (docking) {
      reconnectPlug(true);
      return;
    }
    const startedAt = performance.now();
    const from = cordSlackAmount(startedAt);
    cordSlack = !cordSlack;
    clickSound.hardware(cordSlack ? "cord-slack" : "cord-tension", { gesture: true });
    particles.emit(cordSlack ? "slack" : "tension", {
      ...plugPosition,
      direction: cordSlack ? Math.PI / 2 : -Math.PI / 2,
    });
    slackChange = reducedMotion.matches ? null : { from, startedAt };
    plugControl.setAttribute("aria-pressed", String(cordSlack));
    animate();
  }

  function paint(time = performance.now(), dt = 0) {
    if (seating && time - seating.startedAt >= PLUG_SEAT_MS) seating = null;
    if (bootStartedAt !== null && time - bootStartedAt >= powerBootDuration) bootStartedAt = null;
    const progress = plugProgress(time);
    current.drainLight = drainStartedAt === null ? 0 : powerDrainLighting(time - drainStartedAt);
    current.bootLight = bootStartedAt === null ? 0 : powerBootLighting(time - bootStartedAt);
    if (reducedMotion.matches) readiness = readyTarget();
    // Bring the hover or focus finish back along the copper release curve.
    current.readyLight = readiness * (1 - Math.max(current.press, current.copper));
    const labelProgress =
      labelChangedAt === null ? 1 : clamp((time - labelChangedAt) / LABEL_REVEAL_MS, 0, 1);
    if (labelProgress === 1) labelChangedAt = null;
    current.labelOpacity = 1 - 0.68 * (1 - labelProgress) ** 2;
    current.reducedMotion = reducedMotion.matches;
    if (thoughtRelease && time - thoughtRelease.startedAt >= thoughtReleaseDuration)
      thoughtRelease = null;
    current.thoughtLight = undefined;
    if (!clickBlocked()) {
      if (thoughtHold)
        current.thoughtLight = thoughtLighting(time - pressedAt, reducedMotion.matches);
      else if (thoughtRelease) {
        const fade = fadeThoughtLight(time - thoughtRelease.startedAt, thoughtReleaseDuration);
        current.thoughtLight = { glow: thoughtRelease.glow * fade, wave: 0 };
      }
    }
    const { glow: thoughtGlow, wave, radius = 0 } = current.thoughtLight ?? { glow: 0, wave: 0 };
    const awardElapsed = thoughtAwardedAt === null ? Infinity : time - thoughtAwardedAt;
    if (awardElapsed >= thoughtAwardDuration) thoughtAwardedAt = null;
    const award = reducedMotion.matches
      ? { flash: Number(thoughtAwardedAt !== null), afterglow: 0 }
      : thoughtAwardLighting(awardElapsed);
    const inlayGlow = Math.max(thoughtGlow, award.afterglow);
    current.thoughtLight = { glow: inlayGlow, wave, radius };
    current.thoughtAwardLight = award.flash;
    // Read layout together before updating the canvas, cord, and CSS pose.
    const width = button.offsetWidth;
    const height = button.offsetHeight;
    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    renderer?.draw(current, width);

    rig.style.setProperty("--ready-light", current.readyLight.toFixed(3));
    rig.style.setProperty("--label-opacity", current.labelOpacity.toFixed(3));
    if ((outletControl || outletPicture) && width > 0) {
      const scale = outletScaleFor(width, outletControl ? 370 : 260);
      if (scale !== outletScale) {
        outletScale = scale;
        stage.style.setProperty("--outlet-scale", String(scale));
        outletPicture?.setAttribute("transform", `scale(${scale})`);
        outletOverlay?.setAttribute(
          "viewBox",
          `${-30 * scale} ${-58 * scale} ${60 * scale} ${116 * scale}`,
        );
      }
    }
    const cable =
      power && stageWidth && stageHeight
        ? projectButtonPower(current, width, plugState, {
            progress,
            looseBeforeDetach,
            hangAngle: plugSwing.angle,
            socketY: outletControl ? socketY(socket) : 0,
            hardwareScale: outletScale,
            slack: cordSlackAmount(time),
            dockAssist:
              gameButton &&
              plugState === "unplugged" &&
              progress === 1 &&
              (pointers.size > 0 || dockWhileParked) &&
              !button.disabled &&
              !document.hidden,
            seating: seating
              ? {
                  ...seating,
                  remaining: (1 - clamp((time - seating.startedAt) / PLUG_SEAT_MS, 0, 1)) ** 2,
                }
              : undefined,
          })
        : null;
    if (power && cable) {
      plugPosition = { x: cable.startX, y: cable.startY };
      stage.style.setProperty("--cord-scale", cable.thickness.toFixed(3));
      const viewBox = `${-stageWidth / 2} ${-stageHeight / 2} ${stageWidth} ${stageHeight}`;
      if (power.getAttribute("viewBox") !== viewBox) power.setAttribute("viewBox", viewBox);
      for (const cord of cords ?? []) cord.setAttribute("d", cable.cord);
      plug?.setAttribute("transform", cable.plugTransform);
      plugEdge?.setAttribute("transform", cable.plugEdgeTransform);
    }
    if (plugControl) {
      const available = !!cable && plugState === "unplugged" && progress === 1 && !button.disabled;
      if (plugControl.hidden === available) plugControl.hidden = !available;
      if (available) {
        plugControl.style.setProperty("--plug-x", `${cable.startX}px`);
        plugControl.style.setProperty("--plug-y", `${cable.startY}px`);
      }
    }
    if (gameButton && plugState === "unplugged") alignPlug(cable, time);
    if (docking || seating) {
      stage.dataset.contact = docking?.socket ?? socket;
      const charge = docking ? clamp((time - docking.startedAt) / PLUG_DWELL_MS, 0, 1) : 0;
      const light = docking
        ? reducedMotion.matches
          ? 0.48
          : 0.3 + 0.7 * (0.25 * charge + 0.75 * charge ** 3)
        : (1 - clamp((time - seating!.startedAt) / PLUG_SEAT_MS, 0, 1)) ** 2;
      stage.style.setProperty("--contact-light", light.toFixed(3));
    } else if (stage.dataset.contact) {
      delete stage.dataset.contact;
      stage.style.setProperty("--contact-light", "0");
    }
    rig.style.setProperty("--thought-glow", inlayGlow.toFixed(3));
    rig.style.setProperty("--thought-wave", wave.toFixed(3));
    rig.style.setProperty("--thought-award-light", award.flash.toFixed(3));
    rig.style.setProperty("--thought-radius", `${(radius * 100).toFixed(1)}%`);
    const lettering = projectButtonLettering(current);
    rig.style.setProperty("--label-scale-x", lettering.scaleX.toFixed(3));
    rig.style.setProperty("--label-scale-y", lettering.scaleY.toFixed(3));
    rig.style.setProperty("--label-shift", `${(lettering.shiftY * height).toFixed(3)}px`);
    rig.style.setProperty("--label-ink", lettering.ink.toFixed(3));
    rig.style.setProperty("--label-charge", lettering.charge.toFixed(3));
    rig.style.setProperty("--label-light", lettering.light.toFixed(3));
    const pose = projectButtonPose(current, width);
    rig.style.setProperty("--shift-x", `${pose.x.toFixed(3)}px`);
    rig.style.setProperty("--shift-y", `${pose.y.toFixed(3)}px`);
    rig.style.setProperty("--lift", `${pose.lift.toFixed(3)}px`);
    rig.style.setProperty("--tilt-x", `${current.rx.toFixed(3)}deg`);
    rig.style.setProperty("--tilt-y", `${current.ry.toFixed(3)}deg`);
    rig.style.setProperty("--press", String(current.press));
    rig.style.setProperty("--copper", current.copper.toFixed(3));
    rig.style.setProperty("--button-pop", (1 + clamp(current.pop, -0.065, 0.1)).toFixed(3));
    const glow = Math.min(
      1.4,
      current.copper * 0.38 +
        current.flash * 0.65 +
        current.response * 0.8 +
        (current.holdLight ?? 0) +
        current.drainLight +
        current.bootLight,
    );
    rig.style.setProperty("--glow-intensity", glow.toFixed(3));
    const glowColor = current.response > 0 ? current.responseColor : [0.22, 0.72, 0.46];
    rig.style.setProperty(
      "--glow-color",
      `rgb(${glowColor.map((value) => Math.round(value * 255)).join(" ")})`,
    );
    const readoutMoving = readout && (dt > 0 || reducedMotion.matches) && moveReadout(readout, dt);
    return readoutMoving;
  }
  function moveReadout(readout: HTMLElement, dt: number) {
    let offset = 0;
    if (Math.abs(current.y) > 8) {
      const face = button.getBoundingClientRect();
      const text = readout.getBoundingClientRect();
      const top = text.top - readoutOffset;
      const bottom = text.bottom - readoutOffset;
      const clearance = 22;
      if (face.bottom + clearance > top && face.top - clearance < bottom) {
        const below = Math.ceil(face.bottom + clearance - top);
        const above = Math.floor(face.top - clearance - bottom);
        offset = bottom + below <= window.innerHeight - 8 ? below : Math.max(8 - top, above);
      }
    }
    const distance = offset - readoutOffset;
    const reduce = reducedMotion.matches;
    const nextOffset =
      reduce || Math.abs(distance) < 0.5
        ? offset
        : readoutOffset + distance * (1 - Math.exp(-0.2 * dt));
    const shade = reduce ? 1 : 1 - 0.65 * clamp(Math.abs(distance) / 90, 0, 1);
    const nextOpacity =
      reduce || Math.abs(shade - readoutOpacity) < 0.005
        ? shade
        : readoutOpacity + (shade - readoutOpacity) * (1 - Math.exp(-0.42 * dt));
    if (readoutOffset !== nextOffset) {
      readoutOffset = nextOffset;
      readout.style.setProperty("--readout-offset", `${nextOffset}px`);
    }
    if (readoutOpacity !== nextOpacity) {
      readoutOpacity = nextOpacity;
      readout.style.setProperty("--readout-opacity", nextOpacity.toFixed(3));
    }
    return nextOffset !== offset || nextOpacity !== 1;
  }
  function tick(time: number) {
    const elapsedFrames = lastFrame ? (time - lastFrame) / (1000 / 60) : 1;
    const dt = clamp(elapsedFrames, 0.25, 2);
    lastFrame = time;
    if (
      bootStartedAt !== null &&
      time - bootStartedAt >= BOOT_PARTICLE_MS &&
      !bootParticlesPlayed
    ) {
      bootParticlesPlayed = true;
      if (time - bootStartedAt < powerBootDuration) emitFace("boot");
    }
    let moving = false;
    const ready = readyTarget();
    readiness += (ready - readiness) * (1 - Math.exp(-0.28 * dt));
    if (Math.abs(ready - readiness) > 0.005) moving = true;
    else readiness = ready;
    current.flash *= Math.pow(0.68, dt);
    if (phase !== "idle" && !reducedMotion.matches) {
      const elapsed = Math.max(0, time - pressedAt);
      const progress = clamp(elapsed / PRESS_ATTACK_MS, 0, 1);
      current.press = 1 - (1 - pressFrom) * (1 - progress) ** 2;
      if (progress < 1) moving = true;
      if (current.powered !== false) {
        const blocked = clickBlocked();
        current.labelPhase = elapsed / 1000;
        if (gameButton) current.holdLight = blocked ? 0 : holdLighting(elapsed);
        // Sweep the highlight to its peak as the face sinks, then let it fade.
        if (!blocked) {
          const rise = clamp(elapsed / PRESS_FLASH_PEAK_MS, 0, 1);
          const fall = clamp((elapsed - PRESS_FLASH_PEAK_MS) / 100, 0, 1);
          current.flash = Math.max(current.flash, (0.45 + 0.5 * rise) * (1 - fall) ** 2);
        }
        moving = true;
      }
    }
    if (releasedAt !== null) {
      const progress = clamp((time - releasedAt) / releaseDuration, 0, 1);
      const returnAmount = (1 - progress) ** 2;
      current.press = releaseDepth * returnAmount;
      current.copper = releaseCopper * returnAmount;
      current.labelCharge = releaseCopper ? returnAmount : 0;
      if (progress < 1) moving = true;
      else releasedAt = null;
    }
    aimTilt();
    // Catch up after a slow frame without taking an unstable spring step.
    const motionTime = clamp(elapsedFrames, 0.25, 12);
    const steps = Math.ceil(motionTime);
    const step = motionTime / steps;
    for (const key of keys) {
      const positionAxis = key === "x" || key === "y";
      const coasting = time < coastUntil && positionAxis;
      const from = key === "x" ? coastFromX : coastFromY;
      const springTarget = coasting
        ? target[key] + (from - target[key]) * ((coastUntil - time) / DRAG_COAST_MS)
        : target[key];
      if (pointers.size && positionAxis) {
        // Follow with a short, frame-rate-independent lag. While held, never
        // carry velocity through the pointer's destination or on a reversal.
        const movement = (target[key] - current[key]) * (1 - Math.exp(-0.63 * motionTime));
        current[key] += movement;
        velocity[key] = movement / motionTime;
      } else {
        const stiffness = coasting ? 0.04 : positionAxis ? 0.34 : 0.27;
        const damping = (coasting ? 0.79 : 0.57) ** step;
        for (let i = 0; i < steps; i++) {
          velocity[key] =
            (velocity[key] + (springTarget - current[key]) * stiffness * step) * damping;
          current[key] += velocity[key] * step;
        }
      }
      if (Math.abs(target[key] - current[key]) > 0.002 || Math.abs(velocity[key]) > 0.002)
        moving = true;
      else {
        current[key] = target[key];
        velocity[key] = 0;
      }
    }
    if (current.flash > 0.005) moving = true;
    else current.flash = 0;
    if (responsePulse) {
      const { startedAt, attack, duration, strength } = responsePulse;
      const elapsed = Math.max(0, time - startedAt);
      current.responseProgress = clamp(elapsed / duration, 0, 1);
      const rise = attack ? 0.45 + 0.55 * clamp(elapsed / attack, 0, 1) : 1;
      const tail = clamp((elapsed - attack) / (duration - attack), 0, 1);
      current.response = strength * rise * (1 - tail) ** 1.4;
      if (current.responseProgress < 1) moving = true;
      else responsePulse = null;
    }
    const animatingPower =
      plugProgress(time) < 1 ||
      (drainStartedAt !== null && time - drainStartedAt < powerDrainDuration);
    const swinging =
      plugState === "unplugged" &&
      !reducedMotion.matches &&
      plugSwing.step(current.x, button.offsetWidth, dt);
    const readoutMoving = paint(time, dt);
    frame =
      (moving ||
        animatingPower ||
        thoughtRelease ||
        thoughtAwardedAt !== null ||
        (thoughtHold && time - pressedAt < thoughtHoldDuration + thoughtSettleDuration) ||
        bootStartedAt !== null ||
        labelChangedAt !== null ||
        swinging ||
        docking ||
        seating ||
        slackChange ||
        readoutMoving) &&
      !document.hidden
        ? requestAnimationFrame(tick)
        : 0;
    if (!frame) lastFrame = 0;
  }
  function animate() {
    if (reducedMotion.matches) {
      for (const key of keys) {
        // Deliberate drag follows the pointer directly in reduced motion.
        // Pointer tracking, tilt, springs, and release animation remain suppressed.
        current[key] =
          (pointers.size || buttonStaysPut()) && (key === "x" || key === "y") ? target[key] : 0;
        velocity[key] = 0;
      }
      current.flash = 0;
      current.labelCharge = 0;
      plugSwing.reset(current.x);
      paint();
      return;
    }
    if (!frame && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function setPhase(next: "idle" | "pressed" | "held") {
    if (phase === next) return;
    phase = next;
    button.classList.toggle("is-pressed", phase !== "idle");
    stage.classList.toggle("is-pressed", phase !== "idle");
    stage.classList.toggle("is-held", phase === "held");
    button.dispatchEvent(new CustomEvent("buttonstate", { detail: phase }));
  }
  function scheduleHoldBeat() {
    if (!gameButton || current.powered === false) return;
    const elapsed = performance.now() - pressedAt;
    let nextBeat = (Math.floor(elapsed / holdBeat) + 1) * holdBeat;
    const onBeat = () => {
      if (phase === "idle" || button.disabled || document.hidden || current.powered === false)
        return;
      const elapsed = performance.now() - pressedAt;
      if (elapsed >= nextBeat) {
        clickSound.play("hold");
        if (!thoughtHold && !clickBlocked()) emitFace("hold");
        nextBeat = (Math.floor(elapsed / holdBeat) + 1) * holdBeat;
      }
      beatTimer = window.setTimeout(onBeat, Math.max(1, nextBeat - elapsed));
    };
    beatTimer = window.setTimeout(onBeat, nextBeat - elapsed);
  }
  function isSurpriseLabel() {
    return gameButton && Boolean(label.lang) && label.lang !== currentLanguage();
  }

  function announceThought(ready = false) {
    if (!thoughtStatus) return;
    const text = isSurpriseLabel() ? message(ready ? "thoughtReady" : "thoughtAvailable") : "";
    if (thoughtStatus.textContent !== text) thoughtStatus.textContent = text;
  }

  function startThoughtHold() {
    if (!isSurpriseLabel() || clickBlocked()) return;
    const timer = window.setTimeout(() => {
      if (clickBlocked()) return;
      announceThought(true);
      animate();
    }, thoughtHoldDuration);
    thoughtHold = { language: label.lang, timer };
  }

  function clearThoughtHold() {
    if (!thoughtHold) return;
    window.clearTimeout(thoughtHold.timer);
    thoughtHold = null;
    announceThought();
  }

  function thoughtAchievement() {
    return thoughtHold &&
      thoughtHold.language === label.lang &&
      isSurpriseLabel() &&
      performance.now() - pressedAt >= thoughtHoldDuration
      ? buttonAchievementBits.holdThatThought
      : 0;
  }

  function awardThought() {
    if (document.hidden || !stage.clientWidth || !stage.clientHeight) return;
    thoughtAwardedAt = performance.now();
    thoughtRelease = null;
    emitFace("thoughtAward");
    if (!reducedMotion.matches) paint();
    animate();
    if (reducedMotion.matches) {
      window.clearTimeout(thoughtAwardTimer);
      thoughtAwardTimer = window.setTimeout(() => {
        thoughtAwardedAt = null;
        paint();
      }, reducedThoughtAwardDuration);
    }
  }

  function clearThoughtEcho() {
    window.clearTimeout(thoughtEchoTimer);
    thoughtEcho?.remove();
    thoughtEcho = null;
  }

  function echoSurpriseLabel(releaseBounds?: DOMRect) {
    if (!isSurpriseLabel()) return;
    clearThoughtEcho();
    const anchor = releaseBounds ?? button.getBoundingClientRect();
    const bounds = stage.getBoundingClientRect();
    const echo = document.createElement("span");
    echo.className = "thought-echo";
    echo.setAttribute("aria-hidden", "true");
    echo.lang = label.lang;
    echo.dir = label.dir;
    echo.textContent = label.textContent;
    echo.style.setProperty("--thought-duration", `${THOUGHT_ECHO_MS}ms`);
    stage.append(echo);
    const edge = echo.offsetWidth / 2 + 8;
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const x = clamp(anchor.left + anchor.width / 2, edge, viewportWidth - edge);
    const y = clamp(
      anchor.top + anchor.height * 0.2,
      echo.offsetHeight + 32,
      window.innerHeight - 8,
    );
    echo.style.setProperty("left", `${x - bounds.left}px`);
    echo.style.setProperty("top", `${y - bounds.top}px`);
    if (!clickBlocked())
      particles.emit("thought", {
        x: x - bounds.left - bounds.width / 2,
        y: y - bounds.top - bounds.height / 2,
        direction: -Math.PI / 2,
      });
    thoughtEcho = echo;
    thoughtEchoTimer = window.setTimeout(clearThoughtEcho, THOUGHT_ECHO_MS);
  }

  function begin() {
    if (gameButton) clickSound.play("press");
    window.clearTimeout(holdTimer);
    clearResponse();
    coastUntil = 0;
    pressedAt = performance.now();
    thoughtRelease = null;
    startThoughtHold();
    releasedAt = null;
    pressFrom = Math.max(PRESS_START_DEPTH, current.press);
    current.press = reducedMotion.matches ? 1 : pressFrom;
    current.copper = current.powered === false ? 0 : 1;
    current.labelCharge = reducedMotion.matches ? 0 : current.copper;
    current.holdLight = 0;
    current.labelPhase = 0;
    target.pop = reducedMotion.matches ? 0 : -0.045;
    // Give both the travel and the silhouette an immediate strike. At a steep
    // tilt, the projected depth is constrained by contact with the surface.
    if (!reducedMotion.matches) current.pop = Math.min(PRESS_START_COMPRESSION, current.pop);
    velocity.pop = Math.min(0, velocity.pop);
    current.flash = 0;
    setPhase("pressed");
    if (reducedMotion.matches) animate();
    else showStrike(true);
    holdTimer = window.setTimeout(() => setPhase("held"), 180);
    scheduleHoldBeat();
  }
  function aimHover() {
    if (hoverPoint && !button.disabled && !buttonStaysPut() && !reducedMotion.matches) {
      const rect = stage.getBoundingClientRect();
      if (rect.width && rect.height) {
        const nx = ((hoverPoint.x - rect.left) / rect.width) * 2 - 1;
        const ny = ((hoverPoint.y - rect.top) / rect.height) * 2 - 1;
        const near = mouseOver || (Math.abs(nx) <= 1 && Math.abs(ny) <= 1);
        target.x = near ? clamp(nx, -1, 1) * 4 : 0;
        target.y = near ? clamp(ny, -1, 1) * 4 : 0;
      }
    }
    animate();
  }
  function refreshHover() {
    mouseOver =
      hoverPoint !== null && document.elementFromPoint(hoverPoint.x, hoverPoint.y) === button;
    aimHover();
  }
  function aimTilt() {
    target.rx = target.ry = 0;
    if (button.disabled || reducedMotion.matches) return;
    const point = pointers.size
      ? mouseGrip === null
        ? null
        : pointers.get(mouseGrip)
      : hoverPoint;
    if (!point) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const parked = buttonStaysPut();
    if (!pointers.size) {
      const overStage =
        point.x >= rect.left &&
        point.x <= rect.right &&
        point.y >= rect.top &&
        point.y <= rect.bottom;
      if (parked ? !isOverParkedButton(rect) : !mouseOver && !overStage) return;
    }
    // Use the drag destination while grabbed so tracking lag cannot twist the
    // grip. Otherwise follow the moving face, including while it springs home.
    const center = pointers.size ? target : current;
    const x = point.x - (rect.left + rect.width / 2 + center.x);
    const y = point.y - (rect.top + rect.height / 2 + center.y);
    const halfWidth = (parked ? button.offsetWidth : rect.width) / 2;
    const halfHeight = (parked ? button.offsetHeight : rect.height) / 2;
    const tilt = 1 - 0.28 * current.press;
    target.rx = -clamp(y / halfHeight, -1, 1) * 16 * tilt;
    target.ry = clamp(x / halfWidth, -1, 1) * 22 * tilt;
  }
  function release(cancelled = false) {
    const time = performance.now();
    thoughtRelease =
      !cancelled && !reducedMotion.matches && thoughtAchievement()
        ? { startedAt: time, glow: thoughtLighting(time - pressedAt, false).glow }
        : null;
    clearThoughtHold();
    plugPulls.endPull();
    if (cancelled && gameButton) clickSound.cancelPending();
    activeKey = null;
    window.clearTimeout(holdTimer);
    window.clearTimeout(beatTimer);
    current.holdLight = 0;
    const wasPressed = phase !== "idle";
    const quick = performance.now() - pressedAt < QUICK_TAP_MS;
    releaseDepth = wasPressed && !cancelled && !reducedMotion.matches ? current.press : 0;
    current.press = releaseDepth;
    if (cancelled) current.labelCharge = 0;
    target.pop = 0;
    if (!releaseDepth) current.pop = velocity.pop = 0;
    // Even a tap between frames gets a brief copper trace, without holding the
    // button down. A new press replaces this fade synchronously.
    releaseDuration = quick ? TAP_RELEASE_MS : HOLD_RELEASE_MS;
    releaseCopper =
      wasPressed && !cancelled && !reducedMotion.matches && current.powered !== false
        ? quick
          ? 0.72
          : 1
        : 0;
    current.copper = releaseCopper;
    releasedAt = releaseDepth ? performance.now() : null;
    current.flash = 0;
    setPhase("idle");
    paintFallbackStrike();
    animate();
  }
  function keepParkedButtonInView() {
    const stageRect = stage.getBoundingClientRect();
    if (!stageRect.width || !stageRect.height) return false;
    // In immersion, keep the parked face on screen as the stage recenters.
    const margin = 16;
    const immersed = document.documentElement.dataset.immersion !== undefined;
    const insetX = immersed
      ? Math.min(window.innerWidth / 2, button.offsetWidth / 2 + margin)
      : margin;
    const insetY = immersed
      ? Math.min(window.innerHeight / 2, button.offsetHeight / 2 + margin)
      : margin;
    const x = stageRect.left + stageRect.width / 2;
    const y = stageRect.top + stageRect.height / 2;
    const nextX = clamp(target.x, insetX - x, window.innerWidth - insetX - x);
    const nextY = clamp(target.y, insetY - y, window.innerHeight - insetY - y);
    if (nextX === target.x && nextY === target.y) return false;
    target.x = nextX;
    target.y = nextY;
    return true;
  }
  function reset(cancelled = true) {
    if (cancelled) {
      thoughtAwardedAt = null;
      window.clearTimeout(thoughtAwardTimer);
      clearThoughtEcho();
      particles.clear();
    }
    dockWhileParked = false;
    outletContact = null;
    plugTap = null;
    clearResponse();
    const captured = [...pointers.keys()];
    pointers.clear();
    mouseGrip = null;
    for (const id of captured) if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
    release(cancelled);
    releasedAt = null;
    coastUntil = 0;
    current.copper = 0;
    // Reset also interrupts an in-progress release after the pointer leaves.
    // Its lettering must return to rest when that release clock is cancelled.
    current.labelCharge = 0;
    current.labelPhase = 0;
    if (!buttonStaysPut()) target.x = target.y = 0;
    target.rx = target.ry = 0;
    animate();
  }
  function clearResponse() {
    responsePulse = null;
    current.response = 0;
    current.responseProgress = 0;
    current.responseColor = [1, 0.78, 0.32];
    delete stage.dataset.response;
  }
  function respond(
    state: ResponseState,
    { milliseconds = 0, origin, affectFace = true }: ButtonResponseEffect = {},
  ) {
    const powered = current.powered !== false;
    const warning = state === "limited" || state === "error";
    // Ordinary saves already light the inlays. Leave the lettering clear
    // and keep only late or failed responses at their original location.
    if ((state === "slow" && powered) || warning) {
      const point = origin
        ? { x: origin.x * stage.clientWidth, y: origin.y * stage.clientHeight }
        : { x: current.x, y: current.y };
      particles.emit(state, {
        ...point,
        direction: warning ? Math.PI / 2 : undefined,
      });
    }
    if (!powered || !affectFace) return;
    current.responseColor =
      state === "error"
        ? [1, 0.49, 0.47]
        : state === "slow"
          ? [0.64, 0.54, 1]
          : state === "limited"
            ? [1, 0.58, 0.26]
            : state === "pending"
              ? [1, 0.78, 0.32]
              : state === "fast"
                ? [0.38, 0.8, 0.65]
                : [0.35, 0.67, 0.94];
    stage.dataset.response = state;
    const timing = state === "pending" ? null : responseTiming[state];
    responsePulse =
      timing && !reducedMotion.matches
        ? {
            ...timing,
            duration: timing.duration + (state === "slow" ? clamp(milliseconds * 0.12, 0, 140) : 0),
            startedAt: performance.now(),
          }
        : null;
    current.responseProgress = reducedMotion.matches ? 0.5 : 0;
    // With reduced motion, keep a quiet static tint until the next interaction.
    current.response = responsePulse
      ? responsePulse.strength * (responsePulse.attack ? 0.45 : 1)
      : state === "pending"
        ? 0.18
        : 0.22;
    paintFallbackStrike();
    animate();
  }
  function aimPointers(trackPull = false) {
    const points = [...pointers.values()];
    const clientX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const clientY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    if (!trackPull) {
      // A finger landing or lifting changes the average without moving the drag.
      dragOriginX = clientX - (target.x - dragFromX);
      dragOriginY = clientY - (target.y - dragFromY);
    }
    // Pointer capture keeps the drag following the gesture outside the stage.
    const pulledX = clientX - dragOriginX;
    const pulledY = clientY - dragOriginY;
    target.x = dragFromX + pulledX;
    target.y = dragFromY + pulledY;
    if (trackPull && gameButton && power && !seating) {
      const nextPlug = plugPulls.pull(pulledX, pulledY, button.offsetWidth);
      if (nextPlug) {
        const now = performance.now();
        if (nextPlug === "unplugged") {
          looseBeforeDetach = plugProgress(now);
          plugSwing.reset(current.x);
        }
        plugState = nextPlug;
        plugStartedAt = reducedMotion.matches ? null : now;
        power.dataset.plug = nextPlug;
        if (nextPlug === "loose") {
          clickSound.hardware("plug-loose");
        } else {
          outletContact = null;
          if (outletControl) outletControl.disabled = true;
          updatePower(now);
          clickSound.hardware("unplug");
        }
        particles.emit(nextPlug === "loose" ? "loose" : "unplug", {
          ...plugPosition,
          direction: Math.atan2(pulledY, pulledX),
        });
      }
    }
    animate();
  }
  // A release, flash and save response can arrive before the same repaint.
  // Let tick submit their combined WebGL state once. CSS-only presses still
  // take effect immediately, and reduced motion paints directly in animate().
  function paintFallbackStrike() {
    if (!reducedMotion.matches && !stage.classList.contains("is-rendered")) paint();
  }
  function showStrike(press = false) {
    if (reducedMotion.matches) return;
    const quick = press || releaseDuration === TAP_RELEASE_MS;

    if (!press && phase === "idle") {
      velocity.pop = quick ? 0.053 : 0.018;
    }
    if (clickBlocked()) {
      if (press) paintFallbackStrike();
    } else if (current.powered !== false) {
      current.flash = press ? 0.45 : quick ? 0.85 : 0.55;
      paintFallbackStrike();
      const rebound = !press && (releaseAchievements & buttonAchievementBits.rebound) !== 0;
      if (rebound) {
        // Shed sparks from the trailing edge as the spring snaps back.
        emitFace("rebound", Math.atan2(target.y, target.x));
      } else {
        emitFace(press ? "press" : quick ? "release" : "heldRelease");
      }
    } else {
      if (press) paintFallbackStrike();
      else emitFace("unpowered", Math.PI / 2);
    }
    animate();
  }

  function activateRelease(earned: number, pointer?: { event: PointerEvent; bounds: DOMRect }) {
    releaseAchievements = earned;
    activatingRelease = true;
    try {
      if (!clickBlocked()) echoSurpriseLabel(pointer?.bounds);
      // Preserve the releasing pointer's coordinates, even for non-primary
      // fingers. One controlled activation per release; native clicks are suppressed.
      const event = pointer?.event;
      if (event)
        button.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: event.clientX,
            clientY: event.clientY,
            detail: 1,
          }),
        );
      else button.click();
    } finally {
      activatingRelease = false;
      releaseAchievements = 0;
    }
  }
  function pressOutlet() {
    if (!outletControl || plugState === "unplugged" || document.hidden) return;
    outletTripped = !outletTripped;
    const cue = outletTripped ? "test" : "reset";
    outletControl.setAttribute("aria-pressed", String(outletTripped));
    outletControl.dataset.press = cue;
    const poweredOn = updatePower(performance.now(), RESET_BOOT_DELAY_MS);
    clickSound.hardware(cue, {
      gesture: true,
      bootDelay: poweredOn ? RESET_BOOT_DELAY_MS : undefined,
    });
    if (!reducedMotion.matches) paint();
    animate();
    if (!outletTripped)
      button.dispatchEvent(
        new CustomEvent<ButtonInteraction>("button-interaction", {
          detail: { interaction: "reset" },
        }),
      );
  }
  if (outletControl) {
    let lastPressWasContact = false;
    outletControl.addEventListener("click", (event) => {
      if (
        event.detail === 0 ||
        event.pointerType === "mouse" ||
        (!event.pointerType && !lastPressWasContact)
      )
        pressOutlet();
    });
    // Finish direct contact on release. A synthesized click can miss the outlet
    // when it falls behind the face, or be omitted for a second finger.
    outletControl.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      lastPressWasContact = event.pointerType === "touch" || event.pointerType === "pen";
      if (!lastPressWasContact || outletContact) return;
      event.preventDefault();
      outletControl.setPointerCapture(event.pointerId);
      outletContact = { id: event.pointerId, x: event.clientX, y: event.clientY };
    });
    outletControl.addEventListener("pointermove", (event) => {
      if (
        event.pointerId === outletContact?.id &&
        Math.hypot(event.clientX - outletContact.x, event.clientY - outletContact.y) > 12
      )
        outletContact = null;
    });
    outletControl.addEventListener("pointerup", (event) => {
      if (event.pointerId !== outletContact?.id) return;
      const tapped =
        Math.hypot(event.clientX - outletContact.x, event.clientY - outletContact.y) <= 12;
      outletContact = null;
      if (!tapped) return;
      if (event.isPrimary) outletControl.focus({ preventScroll: true });
      pressOutlet();
    });
    const cancelOutletContact = (event: PointerEvent) => {
      if (event.pointerId === outletContact?.id) outletContact = null;
    };
    outletControl.addEventListener("pointercancel", cancelOutletContact);
    outletControl.addEventListener("lostpointercapture", cancelOutletContact);
  }
  if (plugControl) {
    plugControl.addEventListener("click", (event) => {
      if (event.detail === 0) activatePlug();
    });
    plugControl.addEventListener("pointerdown", (event) => {
      if (plugControl.hidden || plugTap || event.button !== 0 || pointers.has(event.pointerId))
        return;
      event.preventDefault();
      plugControl.setPointerCapture(event.pointerId);
      plugTap = { id: event.pointerId, x: event.clientX, y: event.clientY };
    });
    function movedOffPlug(event: PointerEvent) {
      return !!plugTap && Math.hypot(event.clientX - plugTap.x, event.clientY - plugTap.y) > 12;
    }
    plugControl.addEventListener("pointermove", (event) => {
      if (plugTap?.id === event.pointerId && movedOffPlug(event)) plugTap = null;
    });
    plugControl.addEventListener("pointerup", (event) => {
      if (plugTap?.id !== event.pointerId) return;
      const tapped = !movedOffPlug(event);
      plugTap = null;
      if (tapped) activatePlug();
    });
    const cancelTap = (event: PointerEvent) => {
      if (plugTap?.id === event.pointerId) plugTap = null;
    };
    plugControl.addEventListener("pointercancel", cancelTap);
    plugControl.addEventListener("lostpointercapture", cancelTap);
    // A parked button can extend outside its stage. Keep tracking the mouse
    // when the moving face loses the native hit, including across that edge.
    window.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse" || !buttonStaysPut() || pointers.size) return;
      const rect = stage.getBoundingClientRect();
      const wasOver = isOverParkedButton(rect);
      hoverPoint = { x: event.clientX, y: event.clientY };
      if (!button.disabled && (wasOver || isOverParkedButton(rect))) animate();
    });
    document.documentElement.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "mouse" || !buttonStaysPut() || mouseGrip !== null) return;
      hoverPoint = null;
      mouseOver = false;
      animate();
    });
  }
  stage.addEventListener("pointermove", (event) => {
    const point = pointers.get(event.pointerId);
    const stageHover = event.pointerType === "mouse" && !buttonStaysPut();
    if (stageHover || (point && event.pointerType === "mouse"))
      hoverPoint = { x: event.clientX, y: event.clientY };
    if (button.disabled) return;
    if (point) {
      const now = performance.now(),
        elapsed = now - point.movedAt;
      const dt = clamp(elapsed, 8, 50);
      point.vx = elapsed > 80 ? 0 : point.vx * 0.35 + ((event.clientX - point.x) / dt) * 0.65;
      point.vy = elapsed > 80 ? 0 : point.vy * 0.35 + ((event.clientY - point.y) / dt) * 0.65;
      point.movedAt = now;
      point.x = event.clientX;
      point.y = event.clientY;
      aimPointers(true);
    } else if (!pointers.size && stageHover) aimHover();
  });
  stage.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "mouse" || mouseGrip !== null || buttonStaysPut()) return;
    hoverPoint = null;
    if (!pointers.size) {
      target.x = target.y = 0;
      if (activeKey === null && performance.now() >= coastUntil) {
        reset(false);
        return;
      }
    }
    animate();
  });
  button.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "mouse") return;
    hoverPoint = { x: event.clientX, y: event.clientY };
    mouseOver = true;
    if (!pointers.size && !button.disabled) aimHover();
    else animate();
  });
  button.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "mouse") return;
    mouseOver = false;
    if (!buttonStaysPut()) animate();
  });
  button.addEventListener("pointerdown", (event) => {
    if (gameButton && event.pointerType === "mouse" && event.button === 1) event.preventDefault();
    if (
      button.disabled ||
      event.button !== 0 ||
      activeKey !== null ||
      pointers.has(event.pointerId)
    )
      return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    button.focus({ preventScroll: true });
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      vx: 0,
      vy: 0,
      movedAt: performance.now(),
    });
    if (event.pointerType === "mouse") {
      mouseGrip = event.pointerId;
      hoverPoint = { x: event.clientX, y: event.clientY };
    }
    if (pointers.size === 1) {
      dragFromX = target.x = current.x;
      dragFromY = target.y = current.y;
      velocity.x = velocity.y = 0;
      begin();
    } else {
      // A translated hold belongs to one continuous pointer or key gesture.
      clearThoughtHold();
      if (gameButton) clickSound.play("press");
    }
    button.setPointerCapture(event.pointerId);
    aimPointers();
  });
  function endPointer(event: PointerEvent, cancelled = false) {
    if (!pointers.has(event.pointerId)) return;
    const rect = button.getBoundingClientRect();
    const slop = event.pointerType === "touch" ? 24 : 12;
    const near = (dx: number, dy: number) =>
      event.clientX >= rect.left + dx - slop &&
      event.clientX <= rect.right + dx + slop &&
      event.clientY >= rect.top + dy - slop &&
      event.clientY <= rect.bottom + dy + slop;
    // The release may beat the last frame of the spring. Accept the painted
    // face and the face at the most recent drag target.
    const inViewport =
      event.clientX >= 0 &&
      event.clientX < window.innerWidth &&
      event.clientY >= 0 &&
      event.clientY < window.innerHeight;
    const inside = inViewport && (near(0, 0) || near(target.x - current.x, target.y - current.y));
    if (event.pointerId === mouseGrip) {
      mouseGrip = null;
      hoverPoint = !cancelled && inViewport ? { x: event.clientX, y: event.clientY } : null;
      if (!hoverPoint) mouseOver = false;
    }
    const point = pointers.get(event.pointerId)!;
    const lastPointer = pointers.size === 1;
    let earned = lastPointer ? thoughtAchievement() : 0;
    if (gameButton && lastPointer && plugState === "seated" && !buttonStaysPut()) {
      const pull = Math.max(48, button.offsetWidth * 0.25);
      // The drag origin follows changes in finger count, just like the face.
      const moved = Math.hypot(target.x - dragFromX, target.y - dragFromY);
      const released = Math.hypot(event.clientX - dragOriginX, event.clientY - dragOriginY);
      if (moved >= pull && released >= pull) earned |= buttonAchievementBits.rebound;
    }
    // A cancelled finger can be independent of another one still holding the
    // button. Neither cancellation nor an outside release may replay its press
    // after a delayed audio unlock.
    if ((cancelled || !inside) && pointers.size > 1 && gameButton) clickSound.cancelPending();
    pointers.delete(event.pointerId);
    if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
    if (!pointers.size) {
      if (buttonStaysPut()) {
        dockWhileParked = plugState === "unplugged" && !cancelled && inside;
        keepParkedButtonInView();
        velocity.x = velocity.y = 0;
      }
      release(cancelled || !inside);
    } else aimPointers();
    if (!cancelled && inside && !button.disabled) activateRelease(earned, { event, bounds: rect });
    if (pointers.size) return;
    if (buttonStaysPut()) {
      refreshHover();
      return;
    }
    if (
      !cancelled &&
      inside &&
      !reducedMotion.matches &&
      performance.now() - point.movedAt < 70 &&
      Math.hypot(event.clientX - point.startX, event.clientY - point.startY) >= 14 &&
      Math.hypot(point.vx, point.vy) >= 0.12
    ) {
      coastUntil = performance.now() + DRAG_COAST_MS;
      coastFromX = current.x;
      coastFromY = current.y;
      velocity.x = clamp(point.vx * 9, -13, 13);
      velocity.y = clamp(point.vy * 9, -13, 13);
    }
    target.x = target.y = 0;
    refreshHover();
  }
  button.addEventListener("pointerup", (event) => endPointer(event));
  button.addEventListener("pointercancel", (event) => endPointer(event, true));
  button.addEventListener("lostpointercapture", (event) => endPointer(event, true));
  button.addEventListener("dragstart", (event) => event.preventDefault());
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  button.addEventListener("auxclick", (event) => {
    if (gameButton && !button.disabled && (event.button === 1 || event.button === 2))
      event.preventDefault();
  });
  button.addEventListener("keydown", (event) => {
    if (button.disabled || (event.key !== " " && event.key !== "Enter")) return;
    event.preventDefault();
    if (event.repeat || activeKey !== null || pointers.size) return;
    window.getSelection()?.removeAllRanges();
    activeKey = event.key;
    begin();
  });
  button.addEventListener("keyup", (event) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (event.key !== activeKey) return;
    const earned = thoughtAchievement();
    release();
    if (!button.disabled) activateRelease(earned);
  });
  button.addEventListener("focus", animate);
  button.addEventListener("blur", () => {
    if (activeKey !== null) reset();
    else animate();
  });
  button.addEventListener("click", (event) => {
    if (!activatingRelease && (event.detail > 0 || event.pointerType)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (button.disabled) return;
    if (event.detail === 0 && !activatingRelease) {
      begin();
      release();
    }
    if (gameButton) releaseSound = clickSound.play("release");
    if (!activatingRelease) echoSurpriseLabel();
    showStrike();
  });
  new MutationObserver(() => {
    if (button.disabled) reset();
    else {
      if (plugState === "unplugged") paint();
      refreshHover();
    }
  }).observe(button, { attributes: true, attributeFilter: ["disabled"] });
  // Update the lighting on input changes and keep parked hardware reachable
  // when immersion moves the stage without necessarily resizing it.
  new MutationObserver((changes) => {
    const shifted = changes.some(({ attributeName }) => attributeName === "data-immersion");
    const moved = shifted && buttonStaysPut() && !pointers.size && keepParkedButtonInView();
    if (moved || document.activeElement === button) animate();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-focus-input", "data-immersion"],
  });
  new MutationObserver(() => {
    if (thoughtHold && (!isSurpriseLabel() || thoughtHold.language !== label.lang))
      clearThoughtHold();
    announceThought(!!thoughtHold && performance.now() - pressedAt >= thoughtHoldDuration);
    if (label.textContent !== labelText || label.dir !== labelDirection) {
      labelText = label.textContent;
      labelDirection = label.dir;
      labelChangedAt =
        !reducedMotion.matches && !document.hidden && stage.clientWidth && stage.clientHeight
          ? performance.now()
          : null;
    }
    // Draw the new text immediately, including when no frame loop is running.
    paint();
    if (labelChangedAt !== null) animate();
  }).observe(label, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["lang", "dir"],
  });
  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) {
      labelChangedAt = null;
      plugStartedAt = null;
      drainStartedAt = null;
      bootStartedAt = null;
      seating = null;
      slackChange = null;
    }
    reset();
    if (!reducedMotion.matches) refreshHover();
  });
  window.addEventListener("focus", () => {
    if (document.activeElement === button) animate();
  });
  window.addEventListener("blur", () => {
    hoverPoint = null;
    mouseOver = false;
    reset();
  });
  window.addEventListener("resize", () => {
    if (buttonStaysPut()) keepParkedButtonInView();
    reset();
    refreshHover();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      labelChangedAt = null;
      hoverPoint = null;
      mouseOver = false;
      plugStartedAt = null;
      drainStartedAt = null;
      bootStartedAt = null;
      seating = null;
      plugSwing.reset(current.x);
      reset();
    } else {
      scheduleRenderer();
      bootIfVisible();
      if (document.activeElement === button) animate();
    }
  });

  // The CSS button is usable immediately. Compile graphics only for a visible
  // stage, after its first paint; hidden login/game buttons do no startup work.
  function scheduleRenderer() {
    if (setupFrame || document.hidden || !stage.clientWidth || !stage.clientHeight) return;
    setupFrame = requestAnimationFrame(() => {
      setupFrame = 0;
      if (document.hidden || !stage.clientWidth || !stage.clientHeight) return;
      renderer ??= createButtonRenderer(stage, button);
      renderer.resume();
      bootIfVisible();
      paint();
    });
  }
  new ResizeObserver(() => {
    if (buttonStaysPut() && !pointers.size && keepParkedButtonInView()) animate();
    const visible = stage.clientWidth > 0 && stage.clientHeight > 0;
    if (visible && (!stageWasVisible || !renderer)) {
      scheduleRenderer();
    } else {
      if (!visible) renderer?.suspend();
      bootIfVisible();
      paint();
    }
    stageWasVisible = visible;
  }).observe(stage);
  tactileButtons.set(button, {
    get releaseSound() {
      return releaseSound;
    },
    get clickAchievements() {
      return (
        releaseAchievements |
        (cordSlack ? buttonAchievementBits.slackClick : 0) |
        (plugState === "unplugged" ? buttonAchievementBits.offGrid : 0)
      );
    },
    awardThought,
    reset,
    respond,
  });
}

export { tactileButtons };
