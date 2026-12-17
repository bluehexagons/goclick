"use strict";

// Run in a fresh isolated page. Clipboard checks write only this test's local
// stats and observe that write completing; they never read the clipboard.
module.exports = async function checkInteraction(page, baseURL) {
  const ensure = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const selection = () => page.evaluate(() => window.getSelection().toString());
  await page.goto(baseURL);
  const origin = await page.evaluate(() => location.origin);
  await page.locator("#home-view").waitFor({ state: "visible" });
  const title = await page.locator(".home h1").boundingBox();
  await page.mouse.move(title.x + 5, title.y + 15);
  await page.mouse.down();
  await page.mouse.move(title.x + title.width - 5, title.y + 15, { steps: 8 });
  await page.mouse.up();
  ensure((await selection()) === "", "Dragging over interface text must not select it");
  ensure(
    await page
      .locator(".brand")
      .evaluate((element) => !element.draggable && !element.querySelector("img").draggable),
    "Brand links and images must not be draggable",
  );
  ensure(
    await page
      .locator(".brand")
      .evaluate(
        (element) =>
          !element.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true })),
      ),
    "Native page drag must be cancelled",
  );

  await page.locator("#guest-click-button").click();
  const clickCount = page.locator("#click-count");
  await clickCount.filter({ hasText: /^1$/ }).waitFor();
  ensure(
    await page.locator("#game-view .button-effects").evaluate((layer) => {
      const stage = layer.parentElement;
      const face = getComputedStyle(stage.querySelector(".button-face"));
      const canvas = getComputedStyle(stage.querySelector(".button-scene"));
      const debris = getComputedStyle(layer);
      return (
        debris.perspective === face.perspective &&
        Number(debris.zIndex) < Math.min(Number(canvas.zIndex), Number(face.zIndex)) &&
        debris.pointerEvents === "none"
      );
    }),
    "Debris must share the camera and stay behind the WebGL and fallback buttons",
  );
  ensure(
    await page.locator("#game-view .button-feedback-effects").evaluate((layer) => {
      const stage = layer.parentElement;
      const feedback = getComputedStyle(layer);
      const aboveButton = [".button-face", ".button-scene", ".button-power"].every(
        (selector) =>
          Number(feedback.zIndex) > Number(getComputedStyle(stage.querySelector(selector)).zIndex),
      );
      return aboveButton && feedback.pointerEvents === "none";
    }),
    "Response particles must appear above the button without intercepting input",
  );
  const button = await page.locator("#click-button").boundingBox();
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.down();
  await page.mouse.move(button.x + button.width / 2 + 25, button.y + button.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector("#click-count").textContent === "2");
  ensure((await selection()) === "", "Gameplay dragging must not select the page");

  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text) => {
      await write(text);
      window.copiedStats = text;
    };
  });
  await page.locator("#share-stats").click();
  ensure(
    (await page.evaluate(() => window.copiedStats)) === undefined,
    "Opening Share must leave the clipboard alone",
  );
  await page.locator("#copy-share-text").click();
  await page.locator("#share-status").getByText("Stats copied.", { exact: true }).waitFor();
  const copied = await page.evaluate(() => window.copiedStats);
  ensure(
    copied ===
      `Go Click · Offline\nLocal clicks: 2\nUTC streaks: 1 day · 1 week · 1 month · 1 year\nPlay: ${origin}`,
    "Share must copy the displayed local stats",
  );
  await page.locator("#close-share").click();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await page.locator("#share-stats").click();
  await page.locator("#share-dialog").waitFor({ state: "visible" });
  await page.locator("#copy-share-text").click();
  ensure(
    await page
      .locator("#share-text")
      .evaluate(
        (field) =>
          field.readOnly &&
          field.selectionStart === 0 &&
          field.selectionEnd === field.value.length &&
          getComputedStyle(field).userSelect === "text",
      ),
    "Blocked clipboard access must offer a copyable, selected snapshot",
  );
  await page.locator("#close-share").click();

  await page.locator("#enter-immersion").click();
  const pageSize = () =>
    page.evaluate(() => {
      const { scrollWidth, scrollHeight } = document.scrollingElement;
      return `${scrollWidth}x${scrollHeight}`;
    });
  const restingSize = await pageSize();
  const face = await page.locator("#click-button").boundingBox();
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.mouse.move(face.x + face.width / 2, face.y + face.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(width - 3, height - 3, { steps: 6 });
    await page.waitForFunction(() => {
      const face = document.querySelector("#click-button").getBoundingClientRect();
      return face.right > innerWidth && face.bottom > innerHeight;
    });
    ensure((await pageSize()) === restingSize, "Dragging past the edges must not grow the page");
  } finally {
    await page.mouse.up();
  }
  await page.locator("#leave-immersion").click();

  await page.locator("#options-button").click();
  await page.locator("#technical-notes summary").click();
  await page
    .locator(".technical-grid p")
    .first()
    .dblclick({ position: { x: 12, y: 10 } });
  ensure((await selection()).length > 0, "Technical help must remain copyable");
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.locator("#simulated-ping").selectOption("800");
  await page.locator("#close-options").click();

  const beforeSlowClick = Number(await clickCount.textContent());
  const feedbackLayer = page.locator("#game-view .button-feedback-effects");
  await feedbackLayer.evaluate((layer) => {
    const observer = new MutationObserver((records) => {
      const sawRing = records.some((record) =>
        Array.from(record.addedNodes).some(
          (node) =>
            node instanceof Element && node.matches('[data-event="slow"][data-shape="ring"]'),
        ),
      );
      if (sawRing) {
        layer.dataset.sawSlowRing = "";
        observer.disconnect();
      }
    });
    observer.observe(layer, { childList: true });
  });
  await page.locator("#click-button").press("Space");
  await clickCount.filter({ hasText: String(beforeSlowClick + 1) }).waitFor();
  await feedbackLayer.and(page.locator("[data-saw-slow-ring]")).waitFor({ state: "attached" });

  await page.locator("#leave-local").click();
  await page.locator('#guest-nav [data-view="login"]').click();
  await page.locator("#login-identifier").fill("example_player");
  await page.keyboard.press("ControlOrMeta+A");
  ensure(
    await page
      .locator("#login-identifier")
      .evaluate((field) => field.selectionStart === 0 && field.selectionEnd === field.value.length),
    "Normal field selection must remain available",
  );
  ensure(
    await page
      .locator("#login-identifier")
      .evaluate((field) =>
        field.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true })),
      ),
    "Editing text drags must remain available",
  );
  return {
    browser: await page.evaluate(() => navigator.userAgent),
    origin,
    noAccidentalSelection: true,
    nativeDragsBlocked: true,
    gameplayDrag: true,
    dragKeepsPageSize: true,
    clipboardWrite: true,
    manualCopy: true,
    helpAndFieldSelection: true,
  };
};
