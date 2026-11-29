"use strict";

// Run with a fresh isolated Playwright page. All scored actions use local play;
// this check creates no account and sends no online clicks.
async function checkLanguage(page, baseURL) {
  const ensure = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url());
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(baseURL);
  await page.locator("#home-view").waitFor({ state: "visible" });
  requests.length = 0;
  const selector = page.locator("#language-setting");
  const menu = page.locator("#language-menu");
  const selectedName = page.locator("#language-name");
  const codes = await menu.locator("button").evaluateAll((options) => options.map((o) => o.value));
  ensure(codes.length === 13, "Expected thirteen languages");
  ensure(codes.includes("zh-Hant") && codes.includes("bn"), "Missing new language options");
  await selector.press("ArrowDown");
  ensure(
    (await menu.locator(":focus").getAttribute("value")) === "en",
    "ArrowDown did not open the menu",
  );
  await page.keyboard.press("End");
  ensure(
    (await menu.locator(":focus").getAttribute("value")) === "de",
    "End did not focus the last language",
  );
  await page.keyboard.press("f");
  ensure(
    (await menu.locator(":focus").getAttribute("value")) === "fr",
    "Typeahead did not find Français",
  );
  await page.keyboard.press("Enter");
  ensure((await selectedName.getAttribute("lang")) === "fr", "Enter did not select Français");
  ensure(
    await selector.evaluate((button) => button === document.activeElement),
    "Selection lost focus",
  );
  await selector.press("Space");
  await page.keyboard.press("Escape");
  ensure(await menu.isHidden(), "Escape did not close the menu");
  ensure(
    await selector.evaluate((button) => button === document.activeElement),
    "Escape lost focus",
  );
  await selector.press("Space");
  await page.keyboard.press("Tab");
  ensure(await menu.isHidden(), "Tab did not close the menu");
  ensure(
    await selector.evaluate((button) => button !== document.activeElement),
    "Tab did not move on",
  );
  await selector.click();
  await page.locator(".site-header").click({ position: { x: 1, y: 1 } });
  ensure(await menu.isHidden(), "Clicking outside did not close the menu");
  ensure(
    await page.locator("#guest-nav").getByRole("button", { name: "Se connecter" }).isVisible(),
    "Signed-out navigation lost the selected language",
  );
  ensure(
    (await page.locator("#auth-view").getAttribute("lang")) === "en",
    "English account forms are missing their language",
  );

  async function checkHeader(width, allowToolbarWrap = false) {
    const header = await page.locator(".site-header").evaluate((element) => {
      const brand = element.querySelector(".header-brand").getBoundingClientRect();
      const controls = element.querySelector(".header-actions").getBoundingClientRect();
      const targets = [...element.querySelectorAll("a, button")].filter(
        (target) => target.getClientRects().length,
      );
      return {
        aligned: Math.abs(brand.top + brand.height / 2 - (controls.top + controls.height / 2)) < 1,
        fits: targets.every((target) => {
          const rect = target.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth;
        }),
      };
    });
    ensure(header.fits, `Header controls overflow at ${width}px`);
    ensure(allowToolbarWrap || header.aligned, `Header toolbar wraps at ${width}px`);
  }
  async function choose(code) {
    await selector.click();
    await menu.locator(`button[value="${code}"]`).click();
  }
  const headerWidths = [820, 601, 521, 520, 430, 375, 320];
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of headerWidths) {
    await page.setViewportSize({ width, height: 900 });
    await checkHeader(width);
    ensure(
      await page.locator("#guest-nav [data-view=signup]").isVisible(),
      `Create account is hidden at ${width}px`,
    );
  }
  const guestRows = await page.locator(".header-navigation").evaluate((navigation) => {
    const controls = [...navigation.querySelectorAll("#open-achievements, #guest-nav button")];
    const rects = controls.map((control) => control.getBoundingClientRect());
    return (
      Math.max(...rects.map((rect) => rect.top)) < Math.min(...rects.map((rect) => rect.bottom))
    );
  });
  ensure(guestRows, "French guest navigation wraps to an extra row at 320px");

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const width of [320, 521, 550, 601]) {
    await page.setViewportSize({ width, height: 400 });
    await checkHeader(width, true);
    await selector.press("ArrowDown");
    const menuFits = await menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    });
    ensure(menuFits, `Language menu overflows with larger text at ${width}px`);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("font-size");
  });
  await page.emulateMedia({ reducedMotion: null });
  await page.getByRole("button", { name: "Jouer hors ligne" }).click();
  await page.locator("#game-view").waitFor({ state: "visible" });

  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const code of codes) {
      await choose(code);
      await checkHeader(width);
      await selector.click();
      const layout = await menu.evaluate((menu) => {
        const trigger = document.querySelector("#language-setting");
        const triggerBounds = trigger.getBoundingClientRect();
        const toolbarBounds = trigger.closest(".header-actions").getBoundingClientRect();
        const menuBounds = menu.getBoundingClientRect();
        const compact =
          getComputedStyle(trigger.closest(".language-selector")).position === "static";
        const selected = menu.querySelector('[aria-checked="true"]');
        const labelX = trigger.querySelector("bdi").getBoundingClientRect().left;
        const flagX = trigger.querySelector("svg").getBoundingClientRect().left;
        return {
          aligned: compact
            ? Math.abs(toolbarBounds.right - menuBounds.right) < 1
            : Math.abs(triggerBounds.left - menuBounds.left) < 1 &&
              Math.abs(triggerBounds.right - menuBounds.right) < 1 &&
              [...menu.querySelectorAll("button")].every(
                (row) =>
                  Math.abs(row.querySelector("bdi").getBoundingClientRect().left - labelX) < 1 &&
                  Math.abs(row.querySelector("svg").getBoundingClientRect().left - flagX) < 1,
              ),
          fits: menuBounds.left >= 0 && menuBounds.right <= innerWidth,
          selected: selected?.value,
          flag: trigger.querySelector("use").getAttribute("href"),
          selectedFlag: selected?.querySelector("use").getAttribute("href"),
          flagsRender: [...menu.querySelectorAll("use")].every((icon) => icon.getBBox().width > 0),
        };
      });
      ensure(layout.aligned && layout.fits, `${code} at ${width}: menu alignment or overflow`);
      ensure(
        layout.selected === code && layout.flag === layout.selectedFlag,
        `${code}: wrong selection`,
      );
      ensure(layout.flagsRender, "One or more flags failed to render");
      await page.keyboard.press("Escape");
      const state = await page.evaluate(() => {
        const game = document.querySelector("#game-view");
        const visibleControls = [
          "#language-setting",
          "#leave-local",
          "#options-button",
          "#share-stats",
          "#refresh-counter",
        ];
        return {
          lang: game.lang,
          dir: game.dir,
          action: document.querySelector("#click-button").getAttribute("aria-label"),
          buttonLang: document.querySelector(".game .button-label").lang,
          refreshTitle: document.querySelector("#refresh-counter").title,
          refreshIcon: !!document.querySelector("#refresh-counter svg use"),
          overflow: document.documentElement.scrollWidth > innerWidth,
          controlsFit: visibleControls.every((selector) => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth;
          }),
        };
      });
      ensure(state.lang === code && state.buttonLang === code, `${code}: locale not applied`);
      ensure(state.dir === (code === "ar" ? "rtl" : "ltr"), `${code}: wrong direction`);
      ensure(
        state.action && state.refreshTitle && state.refreshIcon,
        `${code}: missing accessible control`,
      );
      ensure(!state.overflow && state.controlsFit, `${code} at ${width}: horizontal overflow`);
      await page.locator("#options-button").click();
      const options = await page.locator("#options-dialog").evaluate((dialog) => {
        const volume = dialog.querySelector("#sound-volume");
        const percent = new Intl.NumberFormat(dialog.lang, { style: "percent" }).format(
          volume.valueAsNumber / 100,
        );
        const ping = new Intl.NumberFormat(dialog.lang, { style: "unit", unit: "millisecond" });
        return {
          lang: dialog.lang,
          dir: dialog.dir,
          overflow: dialog.scrollWidth > dialog.clientWidth,
          profileCount: dialog.querySelector("#sound-profile").options.length,
          profileDescription: !!dialog.querySelector("#sound-profile-description").textContent,
          volumeLocalized:
            dialog.querySelector("#sound-volume-value").textContent === percent &&
            volume.getAttribute("aria-valuetext") === percent,
          pingLocalized: dialog
            .querySelector('#simulated-ping option[value="50"]')
            .textContent.replace(/\s/g, "")
            .includes(ping.format(50).replace(/\s/g, "")),
          notesLang: dialog.querySelector(".technical-grid").lang,
        };
      });
      ensure(
        options.lang === code && options.dir === state.dir,
        `${code}: Options language or direction`,
      );
      ensure(!options.overflow, `${code} at ${width}: Options horizontal overflow`);
      ensure(
        options.profileCount === 6 && options.profileDescription,
        `${code}: missing sound profile`,
      );
      ensure(
        options.volumeLocalized && options.pingLocalized,
        `${code}: Options numbers not localized`,
      );
      ensure(options.notesLang === "en", "English notes are missing their language");
      await page.locator("#close-options").click();
    }
  }
  await choose("ar");
  await page.evaluate(() => {
    window.originalRandom = Math.random;
    Math.random = () => 0.99;
  });
  await page.locator("#click-button").focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(
    () =>
      document.querySelector("#click-count").textContent === new Intl.NumberFormat("ar").format(2),
  );
  // Force the surprise branch while keeping the scoring/input path unchanged.
  await page.evaluate(() => {
    Math.random = () => 0;
  });
  await page.keyboard.press("Enter");
  ensure(
    (await page.locator(".game .button-label").getAttribute("lang")) !== "ar",
    "Button did not switch languages",
  );
  ensure(
    (await selectedName.getAttribute("lang")) === "ar",
    "Button surprise changed selected UI language",
  );
  ensure(
    (await page.locator("#click-button").getAttribute("lang")) === "ar",
    "Accessible action lost its UI language",
  );
  // Even another forced surprise must restore the chosen language on this click.
  await page.keyboard.press("Enter");
  ensure(
    (await page.locator(".game .button-label").getAttribute("lang")) === "ar",
    "The next click did not restore the selected language",
  );
  await page.evaluate(() => {
    Math.random = window.originalRandom;
  });
  await page.waitForFunction(
    () =>
      document.querySelector("#click-count").textContent === new Intl.NumberFormat("ar").format(4),
  );
  await page.locator("#share-stats").click();
  await page.locator("#share-dialog").waitFor({ state: "visible" });
  const shared = await page.locator("#share-text").inputValue();
  ensure(
    shared.includes("النقرات المحلية") && shared.includes("UTC"),
    "Shared stats not translated",
  );
  ensure(
    (await page.locator("#share-dialog").getAttribute("dir")) === "rtl",
    "Share direction not applied",
  );
  await page.locator("#close-share").click();
  await page.reload();
  await page.locator("#game-view").waitFor({ state: "visible" });
  ensure((await selectedName.getAttribute("lang")) === "ar", "Language did not survive reload");
  ensure(
    (await page.locator("#click-count").textContent()) === new Intl.NumberFormat("ar").format(4),
    "Save changed on reload",
  );
  await page.locator("#open-achievements").click();
  const achievements = page.locator("#achievement-view");
  ensure((await achievements.getAttribute("dir")) === "rtl", "Achievements direction not applied");
  ensure(
    (await page.locator("#achievement-all").textContent()).trim() === "الكل",
    "All filter is not translated",
  );
  ensure(
    await achievements.getByRole("checkbox", { name: "إظهار شروط الإنجازات المقفلة" }).isVisible(),
    "Achievement checkbox is missing its translated name",
  );
  const reveal = achievements.getByRole("checkbox", { name: "إظهار شروط الإنجازات المقفلة" });
  const locked = achievements.locator(".achievement-card:not(.earned)");
  const descriptions = locked.locator(".achievement-description");
  const hints = await descriptions.allTextContents();
  ensure(hints.length > 0, "Expected locked achievements to check");
  ensure(
    (await locked.locator(".achievement-card-progress").count()) === 0,
    "Locked targets leaked",
  );
  await reveal.check();
  ensure(
    await achievements
      .locator(".achievement-description")
      .evaluateAll(
        (requirements) =>
          requirements.length === document.querySelector("#achievement-meter").max &&
          requirements.every((rule) => rule.lang === "ar"),
      ),
    "One or more exact requirements reverted to English",
  );
  ensure(
    (await locked.locator(".achievement-card-progress").count()) === hints.length,
    "Reveal did not show the targets",
  );
  await reveal.uncheck();
  const restored = await descriptions.allTextContents();
  ensure(
    restored.length === hints.length &&
      restored.every((hint, index) => hint === hints[index]) &&
      (await locked.locator(".achievement-card-progress").count()) === 0,
    "Hiding requirements did not restore the hints",
  );
  ensure(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "Arabic Achievements horizontal overflow",
  );
  ensure(requests.length === 0, "Language changes or local play sent account requests");
  ensure(errors.length === 0, `Browser errors: ${errors.join("; ")}`);
  return {
    languages: codes.length,
    widths: [1280, 320],
    localClicks: 4,
    accountRequests: requests.length,
    errors,
  };
}
module.exports = { checkLanguage };
