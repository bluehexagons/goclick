"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frontend } = require("./frontend.cjs");
const { projectButtonScene: project } = frontend({}).load("button-geometry");
const idle = { x: 0, y: 0, rx: 0, ry: 0, press: 0, pop: 0 };
const stage = { left: 300, top: 200, width: 680, height: 290 };
const viewport = { width: 1600, height: 1000 };

test("debris follows the tilted side wall around the straight edges and corners", () => {
  const { buttonSeam, projectButtonPoint, groundZ } = frontend({}).load("button-geometry");
  for (const state of [idle, { ...idle, rx: 13, ry: -18, press: 1, x: 90, y: -20 }]) {
    const pose = project(state, 420, stage, viewport);
    const diagonal = 28 * Math.SQRT1_2;
    for (const [x, y] of [
      [130, 0],
      [0, -72],
      [-130, 30],
      [102, 72],
      [-102 - diagonal, -44 - diagonal],
    ]) {
      const length = Math.hypot(x, y);
      const point = buttonSeam(pose, x / length, y / length);
      assert.ok(point.z > groundZ);
      const scale = 850 / (850 - point.z);
      if (x === -130) assert.ok(Math.abs(Math.cos(point.normal) + 1) < 0.001);
      if (y === -72) assert.ok(Math.abs(Math.sin(point.normal) + 1) < 0.001);
      const expected = projectButtonPoint(
        pose,
        x * pose.scale,
        y * pose.scale,
        -4 - pose.recession,
      );
      assert.ok(Math.hypot(point.x * scale - expected.x, point.y * scale - expected.y) < 0.001);
    }
  }
});

test("the wall outlet stays fixed while the cable follows the button's rear attachment", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  const rest = projectButtonPower(idle, 420);
  const dragged = projectButtonPower({ ...idle, x: 180, y: 90, rx: 16, ry: 22 }, 420);
  assert.equal(dragged.startX, rest.startX);
  assert.equal(dragged.startY, rest.startY);
  assert.ok(dragged.endX > rest.endX + 100);
  assert.ok(dragged.endY > rest.endY + 50);
  assert.ok(dragged.cord.endsWith(`${dragged.endX} ${dragged.endY}`));
  const pressed = projectButtonPower({ ...idle, press: 1 }, 420);
  assert.notEqual(pressed.endX, rest.endX, "Press depth changes the rear projection");
  const mobile = projectButtonPower(idle, 228);
  for (const [width, cable] of [
    [228, mobile],
    [420, rest],
  ]) {
    assert.ok(Math.abs(cable.startX) + 30 < width / 2 - 20);
    assert.ok(58 < (width * 144) / 260 / 2);
    assert.ok(
      cable.endY + cable.sag + 6 < (width * 144) / 260 / 2,
      "The relaxed cable stays hidden underneath the face",
    );
  }
});

test("a nearly vertical slack cable bows to the side instead of folding down its own length", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  const cable = projectButtonPower({ ...idle, x: 57, y: 100 }, 420);
  const [, control] = cable.cord.split(" C ");
  const [first, second] = control.split(", ").map((point) => Number(point.split(" ")[0]));
  assert.ok(Math.abs(cable.endX) < 2);
  assert.ok(first < -10 && second < -10);
});

test("pulling takes up cable slack before stretching and thinning its jacket", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  for (const width of [228, 260, 420]) {
    const rest = projectButtonPower(idle, width);
    const pulled = projectButtonPower({ ...idle, x: width * 0.4 }, width);
    const far = projectButtonPower({ ...idle, x: width * 1.5 }, width);
    assert.ok(rest.sag > pulled.sag);
    assert.equal(rest.thickness, 1);
    assert.equal(far.sag, 0, "The cable becomes straight beyond its natural length");
    assert.ok(far.thickness < pulled.thickness && far.thickness >= 0.55);
    assert.ok(Number.isFinite(far.endX) && Number.isFinite(far.endY));
  }
});

function containsShadow(scene, bounds, screen) {
  const factor = 850 / 892;
  const x = bounds.left + bounds.width / 2 + scene.shadow.x * factor;
  const y = bounds.top + bounds.height / 2 + scene.shadow.y * factor;
  const halfX = (scene.shadow.halfWidth + scene.shadow.blur) * factor;
  const halfY = (scene.shadow.halfHeight + scene.shadow.blur) * factor;
  assert.ok(scene.frame.left <= Math.max(0, x - halfX));
  assert.ok(scene.frame.top <= Math.max(0, y - halfY));
  assert.ok(scene.frame.left + scene.frame.width >= Math.min(screen.width, x + halfX));
  assert.ok(scene.frame.top + scene.frame.height >= Math.min(screen.height, y + halfY));
}

test("large tilted and dragged buttons retain the full soft shadow beyond the old fixed plane", () => {
  for (const pose of [
    idle,
    { ...idle, x: 230, y: 120, rx: -16, ry: 22, press: 1, pop: 0.065 },
    { ...idle, x: -280, y: -110, rx: 16, ry: -22, pop: 0.1 },
  ]) {
    for (const width of [260, 420, 620])
      containsShadow(project(pose, width, stage, viewport), stage, viewport);
  }
  const scene = project({ ...idle, x: 250, y: 160, rx: 16, ry: 22 }, 620, stage, viewport);
  assert.ok(scene.frame.height > stage.height);
  assert.ok(scene.shadow.x + scene.shadow.halfWidth + scene.shadow.blur > 230);
});

test("rendering clips only at the viewport and preserves the stage's camera origin", () => {
  const small = { left: 14, top: 130, width: 292, height: 290 },
    screen = { width: 320, height: 680 };
  for (const x of [-220, 0, 220]) {
    const scene = project({ ...idle, x, y: 100, rx: 16, ry: 22 }, 260, small, screen);
    containsShadow(scene, small, screen);
    assert.ok(scene.frame.left >= 0 && scene.frame.top >= 0);
    assert.ok(scene.frame.left + scene.frame.width <= screen.width);
    assert.ok(scene.frame.top + scene.frame.height <= screen.height);
    assert.equal(
      scene.frame.left + scene.frame.width / 2 + scene.originX,
      small.left + small.width / 2,
    );
    assert.equal(
      scene.frame.top + scene.frame.height / 2 + scene.originY,
      small.top + small.height / 2,
    );
  }
});

test("nearby drags across a framebuffer bucket boundary reuse the larger frame", () => {
  const stage = { left: 14, top: 130, width: 292, height: 290 };
  const viewport = { width: 320, height: 680 };
  let frame = project({ ...idle, x: 120 }, 260, stage, viewport).frame;
  assert.equal(frame.width, 256);
  assert.equal(project({ ...idle, x: 140 }, 260, stage, viewport).frame.width, 192);
  for (const x of [140, 120, 140, 120]) {
    const scene = project({ ...idle, x }, 260, stage, viewport, frame);
    frame = scene.frame;
    assert.equal(frame.width, 256);
    assert.equal(frame.left + frame.width / 2 + scene.originX, stage.left + stage.width / 2);
    containsShadow(scene, stage, viewport);
  }

  const far = project({ ...idle, x: 225 }, 260, stage, viewport, frame);
  assert.equal(far.frame.width, 128, "Shrink when the button needs much less space");
  const narrowed = project(idle, 260, stage, { ...viewport, width: 160 }, frame);
  assert.equal(narrowed.frame.width, 160, "The framebuffer still fits the viewport");
  assert.equal(project({ ...idle, x: 120 }, 260, stage, viewport, far.frame).frame.width, 256);
});

test("perspective never amplifies screen translation, even for large tilted pressed buttons", () => {
  for (const width of [260, 420, 620])
    for (const pose of [
      idle,
      { ...idle, rx: -16, ry: 22, press: 1, pop: -0.045 },
      { ...idle, rx: 16, ry: -22, press: 0, pop: 0.1 },
    ])
      for (const [x, y] of [
        [0, 0],
        [20, -10],
        [-400, 230],
        [700, 120],
      ]) {
        const scene = project({ ...pose, x, y }, width, stage, viewport);
        const front = 18 - scene.recession;
        const depth = scene.lift + scene.cx * scene.cy * front;
        const factor = 850 / (850 - depth);
        const screenX = (scene.x + scene.sy * front) * factor;
        const screenY = (scene.y - scene.sx * scene.cy * front) * factor;
        assert.ok(Math.abs(screenX - x) < 1e-9);
        assert.ok(Math.abs(screenY - y) < 1e-9);
        containsShadow(scene, stage, viewport);
      }
});

test("lettering grows while held and never undershoots its normal size during release", () => {
  const { projectButtonLettering } = frontend({}).load("button-geometry");
  const state = { ...idle, flash: 0, response: 0, labelCharge: 0 };
  const resting = projectButtonLettering(state);
  assert.equal(resting.scaleX, 1);
  assert.equal(resting.scaleY, 1);
  const held = projectButtonLettering({ ...state, press: 1, pop: -0.045, labelCharge: 1 });
  // Growth remains visible even with the solid's 4.5% press compression.
  assert.ok(held.scaleX * 0.955 > 1.15);
  assert.equal(held.scaleY, held.scaleX);
  assert.ok(held.ink > 0 && held.charge === 1);
  for (const charge of [1, 0.8, 0.2, 0]) {
    const released = projectButtonLettering({ ...state, pop: -0.02, labelCharge: charge });
    assert.ok(released.scaleX >= 1 && released.scaleX <= held.scaleX);
    assert.equal(released.scaleY, released.scaleX);
  }
  const peak = projectButtonLettering({ ...state, labelCharge: 10, response: 1 });
  assert.ok(peak.scaleX <= 1.22 && peak.ink <= 0.55);
});

test("reduced motion keeps lettering still while retaining a quiet acknowledgement tint", () => {
  const { projectButtonLettering } = frontend({}).load("button-geometry");
  const state = { ...idle, reducedMotion: true, press: 1, pop: 0.1, flash: 1, response: 0 };
  assert.deepEqual(
    { ...projectButtonLettering(state) },
    { scaleX: 1, scaleY: 1, shiftY: 0, ink: 0, light: 0.3, charge: 0, sheen: 1.35 },
  );
  const acknowledged = projectButtonLettering({ ...state, response: 0.22 });
  assert.equal(acknowledged.scaleX, 1);
  assert.equal(acknowledged.scaleY, 1);
  assert.equal(acknowledged.shiftY, 0);
  assert.ok(acknowledged.ink > 0 && acknowledged.ink < 0.15);
});

test("held reflections keep moving without changing text size, and reduced motion freezes the reflection", () => {
  const { projectButtonLettering } = frontend({}).load("button-geometry");
  const state = { ...idle, press: 1, labelCharge: 1, response: 0, flash: 0 };
  const first = projectButtonLettering({ ...state, labelPhase: 0 });
  const later = projectButtonLettering({ ...state, labelPhase: 0.5 });
  assert.notEqual(first.sheen, later.sheen);
  assert.equal(first.scaleX, later.scaleX);
  assert.equal(first.scaleY, later.scaleY);
  assert.equal(
    projectButtonLettering({ ...state, reducedMotion: true, labelPhase: 0 }).sheen,
    projectButtonLettering({ ...state, reducedMotion: true, labelPhase: 0.5 }).sheen,
  );
});

test("the lettering lights immediately on press, stays lit through a hold, and fades with release", () => {
  const { projectButtonLettering } = frontend({}).load("button-geometry");
  const state = { ...idle, response: 0, flash: 0, labelCharge: 0 };
  assert.equal(projectButtonLettering(state).light, 0);
  const held = { ...state, press: 1, labelCharge: 1 };
  assert.equal(projectButtonLettering(held).light, 1);
  assert.equal(projectButtonLettering({ ...held, labelPhase: 5 }).light, 1);
  assert.equal(projectButtonLettering({ ...state, labelCharge: 0.25 }).light, 0.25);
  assert.ok(projectButtonLettering({ ...state, response: 1 }).light > 0.5);
  const reduced = projectButtonLettering({ ...held, reducedMotion: true });
  assert.ok(reduced.light > 0 && reduced.light <= 0.3);
  assert.equal(reduced.scaleX, 1);
});

test("the loose plug tips toward the pull with its back over the socket and cord on its face", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  const seated = projectButtonPower(idle, 420);
  assert.equal(seated.plugTransform, "translate(0 29)");
  assert.ok(seated.cord.startsWith("M 0 29 "));
  for (const [x, y] of [
    [260, 0],
    [-260, 0],
    [0, -260],
    [-180, 180],
  ]) {
    const cable = projectButtonPower({ ...idle, x, y }, 420, "loose");
    const [frontX, frontY] = cable.plugTransform
      .match(/^translate\(([^)]+)\)/)[1]
      .split(" ")
      .map(Number);
    const [a, b, c, d] = cable.plugTransform
      .match(/matrix\(([^)]+)\)/)[1]
      .split(" ")
      .map(Number);
    const [backX, backY] = cable.plugEdgeTransform
      .match(/translate\(([^)]+)\)/)[1]
      .split(" ")
      .map(Number);
    assert.ok(cable.cord.startsWith(`M ${frontX} ${frontY} `));
    const frontOffsetY = frontY - seated.startY;
    assert.ok(frontX * x + frontOffsetY * y > 0, "The plug's front moves toward the pull");
    assert.ok(Math.abs(frontX + a * backX + c * backY) < 1e-9);
    assert.ok(Math.abs(frontOffsetY + b * backX + d * backY) < 1e-9);
    assert.ok(Math.hypot(a * x + c * y, b * x + d * y) < Math.hypot(x, y));
    assert.ok(Math.abs(Math.hypot(-a * y + c * x, -b * y + d * x) - Math.hypot(x, y)) < 1e-9);
  }
});

test("the disconnected plug moves with the button and hangs below its attachment", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  for (const x of [-210, 0, 210]) {
    const cable = projectButtonPower({ ...idle, x, y: 140 }, 420, "unplugged");
    const [, plugX, plugY] = cable.cord.split(" ").map(Number);
    assert.equal(plugX, cable.endX);
    assert.ok(plugY - cable.endY > 140);
    assert.match(cable.plugTransform, /rotate\(180\)/);
  }
});

test("a dangling cord ignores the button's press depth and rebound", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  const resting = { ...idle, x: 180, y: -90 };
  for (const width of [228, 420]) {
    for (const slack of [0, 1]) {
      const options = { hangAngle: 0.28, slack };
      const cable = projectButtonPower(resting, width, "unplugged", options);
      for (const [press, pop] of [
        [1, -0.045],
        [0, 0.065],
      ]) {
        assert.deepEqual(
          projectButtonPower({ ...resting, press, pop }, width, "unplugged", options),
          cable,
        );
      }
    }
  }
});

test("socket attraction pulls in a near miss while leaving the button and far plug free", () => {
  const { outletSockets, projectButtonPower } = frontend({}).load("button-geometry");
  for (const hardwareScale of [0.6, 1]) {
    const width = 370 * hardwareScale;
    const projectPlug = (state, dockAssist) =>
      projectButtonPower(state, width, "unplugged", { hardwareScale, dockAssist });
    const rest = projectPlug(idle, false);
    for (const [socket, y] of Object.entries(outletSockets)) {
      const near = {
        ...idle,
        x: 23 * hardwareScale - rest.startX,
        y: y * hardwareScale - rest.startY,
      };
      const free = projectPlug(near, false);
      const attracted = projectPlug(near, true);
      assert.ok(free.startX > 18 * hardwareScale);
      assert.ok(attracted.startX < free.startX);
      assert.equal(attracted.dockSocket, socket);
      assert.equal(attracted.endX, free.endX);
      assert.equal(attracted.endY, free.endY);
      assert.ok(attracted.cord.startsWith(`M ${attracted.startX} ${attracted.startY} `));
      const far = { ...near, x: near.x + 50 };
      assert.deepEqual(projectPlug(far, true), projectPlug(far, false));
    }
  }
});

test("a plugged-in slack cord sags at a distance without stretching", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  const pulled = { ...idle, x: 330, y: 100 };
  const tension = projectButtonPower(pulled, 420);
  const slack = projectButtonPower(pulled, 420, "seated", { slack: 1 });
  assert.equal(tension.sag, 0);
  assert.ok(tension.thickness < 1);
  assert.ok(slack.sag > 40);
  assert.equal(slack.thickness, 1);
  assert.equal(slack.plugTransform, tension.plugTransform);
});

test("plug transitions keep the cord attached from the socket to the hanging pose", () => {
  const { projectButtonPower } = frontend({}).load("button-geometry");
  const pulled = { ...idle, x: -250, y: 50, press: 1, pop: -0.045 };
  const cordOrigin = (cable) => cable.cord.split(" ").slice(1, 3).map(Number);
  assert.deepEqual(cordOrigin(projectButtonPower(pulled, 420, "loose", { progress: 0 })), [0, 29]);
  const loosening = projectButtonPower(pulled, 420, "loose", { progress: 0.4 });
  const disconnecting = projectButtonPower(pulled, 420, "unplugged", {
    progress: 0,
    looseBeforeDetach: 0.4,
  });
  assert.equal(disconnecting.cord, loosening.cord);
  const [swingX, swingY] = cordOrigin(
    projectButtonPower(pulled, 420, "unplugged", { progress: 0.3 }),
  );
  const hanging = projectButtonPower(pulled, 420, "unplugged", { hangAngle: 0.3 });
  const [hangX, hangY] = cordOrigin(hanging);
  assert.ok(hangX < swingX && swingX < 0);
  assert.ok(0 < swingY && swingY < hangY);
  const reconnecting = projectButtonPower(pulled, 420, "seated", {
    seating: { x: hangX, y: hangY, angle: hanging.plugAngle, remaining: 1 },
  });
  assert.equal(reconnecting.cord, hanging.cord);
  assert.equal(reconnecting.thickness, hanging.thickness);
});

test("the plug settles onto the center of either socket with only its remaining tilt", () => {
  const { outletSockets, projectButtonPower } = frontend({}).load("button-geometry");
  assert.equal(outletSockets.top, -outletSockets.bottom);
  for (const socketY of Object.values(outletSockets)) {
    const seated = projectButtonPower(idle, 420, "seated", { socketY });
    assert.equal(seated.plugTransform, `translate(0 ${socketY})`);
    assert.equal(seated.startY, socketY);
    for (const tilt of [-30, 0, 30]) {
      const start = { x: 10, y: seated.startY + 8, angle: 180 + tilt };
      for (const remaining of [1, 0.5, 0]) {
        const cable = projectButtonPower(idle, 420, "seated", {
          socketY,
          seating: { ...start, remaining },
        });
        const rotation = Number(cable.plugTransform.match(/rotate\(([^)]+)\)/)[1]);
        assert.equal(rotation, tilt * remaining || 0);
        assert.equal(cable.startX, start.x * remaining);
        assert.equal(cable.startY, seated.startY + 8 * remaining);
      }
    }
  }
});

test("the dangling plug lags, overshoots, and settles with its axis aligned to the cord", () => {
  const { createPlugSwing, projectButtonPower } = frontend({}).load("button-geometry");
  for (const dt of [0.5, 1, 2]) {
    const swing = createPlugSwing();
    swing.reset(0);
    assert.equal(swing.step(180, 420, dt), true);
    assert.ok(swing.angle < 0);
    const cable = projectButtonPower({ ...idle, x: 180 }, 420, "unplugged", {
      hangAngle: swing.angle,
    });
    const [, x, y] = cable.cord.split(" ").map(Number);
    const angle = Math.atan2(x - cable.endX, y - cable.endY);
    const rotation = Number(cable.plugTransform.match(/rotate\(([^)]+)\)/)[1]);
    assert.ok(x < cable.endX && y > cable.endY);
    assert.ok(Math.abs(Math.hypot(x - cable.endX, y - cable.endY) - 148.8) < 1e-9);
    assert.ok(Math.abs(rotation - (180 - (angle * 180) / Math.PI)) < 1e-9);
    assert.equal(cable.sag, 0);

    let overshot = false;
    for (let time = 0; time < 180; time += dt) {
      swing.step(180, 420, dt);
      overshot ||= swing.angle > 0;
      assert.ok(Math.abs(swing.angle) <= 0.55);
    }
    assert.equal(overshot, true);
    assert.equal(swing.step(180, 420, dt), false);
    assert.equal(swing.angle, 0);
  }
});
