# Frontend development

The game and administration UI use dependency-free browser code. Strict
TypeScript in `frontend/` builds into two embedded JavaScript bundles; SVG,
HTML, and CSS live in `internal/webapp/web/`. Edit the source and run the
[README verification commands](../README.md#test) before restarting the server.
Go embeds these files at compilation, so refreshing the browser alone cannot
pick up changes in an already running binary.

## Source map

| Area | Source |
| --- | --- |
| Startup, navigation, and game state | `frontend/app.ts` |
| Pointer/keyboard input and feedback timing | `frontend/button.ts` |
| Shared solid projection and lettering pose | `frontend/button-geometry.ts` |
| WebGL solid, lighting, and texture atlas | `frontend/button-3d.ts` |
| Language preferences, formatting, and messages | `frontend/i18n.ts`, `frontend/messages.ts`, `frontend/option-messages.ts` |
| Sound, motion, and simulated ping preferences | `frontend/option-preferences.ts`, `frontend/preferences.ts` |
| Save and play mode coordination | `frontend/app.ts`, `frontend/local-game.ts` |
| Achievement rules and display | `frontend/achievements.ts`, `frontend/progress.ts`, `frontend/achievement-panel.ts` |
| Floating click feedback | `frontend/click-feedback.ts` |
| Procedural press, release, and response audio | `frontend/sound.ts` |
| Sound profiles, synthesis recipes, and variation curves | `frontend/sound-design.ts` |
| Sharing and clipboard feedback | `frontend/share.ts` |
| Administration | `frontend/admin.ts`, `internal/webapp/web/admin.html` |

`scripts/build-frontend.mjs` bundles the game and admin entry points separately
with esbuild. Test builds compile isolated modules from the same source.
`npm run check` covers types, lint, formatting, bundle freshness, and unit
regressions without installing a browser. Generated `app.js` and `admin.js` are
tracked release content; commit them alongside their TypeScript changes.
The browser and Go tests use `internal/store/testdata/achievement-badges.json`
to check that local and account play award the same achievement IDs.

## Interaction and appearance

The transparent native button supplies focus, keyboard activation, and pointer
capture. Its hit surface and the WebGL solid share the same projection. If
WebGL allocation, shader compilation, or texture upload fails, the CSS button
stays usable with the same material artwork and visible label. Graphics
initialize only for a visible button. A hidden view releases its graphics
resources. The renderer can retry when the view reopens, the tab returns to
the foreground, or the browser restores a lost graphics context. After a
setup or draw failure, the renderer can make one delayed retry while the view
stays visible before waiting for one of those events.

Press, release, and save feedback share the next WebGL animation frame. Scoring
and audio still run on input. The drawing buffer uses the same pixel density
at rest, during continuous drags, and through recoil (up to 2× device scale).
The renderer draws the solid first so depth testing can skip the shadow
behind the button.

A polished strip follows the curved bevel. A save lights it from the top
center down both sides. Light spills beyond the rim, following the tilt and
press depth. The solid and its shadow occlude debris as the button moves.
The engraved tracks and raised lettering are slightly shaded at rest. Mouse
hover or keyboard focus eases that shading away to reveal the original finish.
Reduced motion changes the shading immediately.
When the label changes language, the new lettering appears immediately and
fades to full opacity over 180 ms. Reduced motion skips the fade.
Holding a surprise translation sends two blue pulses through a dedicated pair of
engraved chevrons. The inlays brighten at two seconds to cue release. When the
saved click first unlocks Hold that Thought, the chevrons light up white-blue
and the rim throws sparks. Reduced motion uses steady levels of illumination,
and the release prompt is also announced to screen readers.
The button tilts toward the mouse, including after it has been unplugged or
parked with cord slack. A parked button uses its level footprint for hover
so a stationary cursor near an edge keeps the same tilt.
A mouse press keeps a shallower tilt at the grab point.
On release, tilt follows the mouse relative to the moving button.
Touch gestures preserve the stationary mouse position for when the gesture ends.

Press-down delivers most of the compression immediately and reaches full depth
in 24 ms. The highlight peaks just after the strike. The face changes to copper
immediately and raised lettering grows by 22% while held. Release rebounds from
the current depth and returns the lettering and finish in 70 ms for taps or
110 ms for deliberate presses. The button stays compressed until the last finger lifts.
Each new press interrupts the active rebound. Pointer cancellation, the mouse
leaving the stage after release, focus loss, and hiding the page reset transient
interaction state.

Mouse, touch, pen, Space, and Enter score once on release. Pointer releases have a small tolerance around the
button and its drag destination.
Each captured finger is independent; holding, repeated keydown events, and
cancelled/outside releases do not add clicks. Dragging can move the solid beyond
its layout stage. Auto motion follows the system preference. Reduced follows
deliberate drags directly and suppresses tilt, springs, particles, and flashes
while retaining quiet color feedback.

Sound is independently optional and off by default. The header speaker toggle
persists a boolean in `goclick.settings.v1` and synchronizes it across tabs.
Options offers Classic (metal switch), Blip (arcade pulses), Clack (short key
click), Clunk (muffled impact), Low beep (rounded sine tones), and
Soft chime (inharmonic glassy partials). Each profile defines its own press,
release, and save sound. A successful save plays a brief, quiet accent of the
same material or instrument. Releases decay quickly to leave room for a save
response arriving 30–70 ms later. Slow, error, and cooldown cues use the same
profile and have distinct shapes. The chosen `soundProfile` is stored alongside
the sound boolean; legacy or unknown choices fall back to Classic. Choosing a profile
never enables sound automatically. The master volume applies to all cues and
their room reflections. Legacy preferences start at full volume with room
reverb enabled. Both settings are saved in the same record and sync across tabs.
Options and the header share the same sound toggle. Preview schedules a
press and release, followed by the save sound 50 ms after release. Muting,
hiding, changing profiles, or starting another preview stops the sequence.
Release and reply share the press's audio-clock origin, so synthesis cost does
not add extra delay between the preview cues.
Closing Options, losing focus, or starting a real game press also cancels the
preview, including its scheduled release and reply. Cancelling only a preview
preserves genuine game-response sounds.

`sound-design.ts` renders short, faded PCM buffers without allocating an audio
device. Pitch follows overlapping slow sine curves; texture and duration follow
another smooth curve. A bounded activity value rises on presses and decays
exponentially over 900 ms, adding a little energy during rapid play. Randomness
seeds the curves once per visit, adds less than half a percent of pitch accent
per press, and supplies white noise for mechanical textures. Clack uses a
bright noise burst and Clunk uses a darker, longer one for both strokes.
Their feedback cues also use filtered noise, with a second tap for a
rejected click.
The plug and cord clicks also use noise-led attacks. Each cue's weighted
energy determines a single playback gain, matching comparable effects across
profiles while keeping releases and replies quieter. A peak ceiling leaves
headroom for overlapping cues. Release and reply sample the same continuous
curves as presses. Blip's pitch step follows each cue's direction, including
downward error/cooldown tones.
Room reverb shares a generated impulse response across gameplay and preview
convolvers. Starting a new preview or changing profiles clears both paths.
Closing Options cuts the preview tail independently of gameplay audio.
Online response sounds follow actual acknowledgements. Offline responses follow
the simulated ping setting, which defaults to around 50 ms. Cancelled/outside
releases, repeated keydowns, and suppressed native clicks produce no release sound.
Explicitly enabling sound prepares the audio device silently. When the game
button first appears, a remembered sound preference lets its boot tones play
if the browser allows autoplay. A blocked startup cue expires instead of
playing on a later click. Muting or hiding the page stops active voices,
discards sounds awaiting audio unlock, and requests suspension of the existing
audio context. A quick toggle during pending suspension still issues resume
within the user gesture, and a late unlock while muted or hidden requests
suspension again.
Device suspension or interruption discards active and scheduled voices so a
frozen audio clock cannot replay stale sounds on recovery. Closed contexts
release their graph; only a new gesture or opt-in creates a replacement.
Cancelling a gesture or losing focus also discards its pending audio; an unlock
delayed more than 150 ms never replays the old sound. Partial audio setup and
playback failures clean up their resources so a later gesture can retry.
While audio is blocked, startup, opt-in, press, and release or other gestures
each share one pending resume request. Only the latest cue can play on unlock.
Eight bounded voices keep rapid multi-touch play from building an audio queue.
Responses arriving within 80 ms share a cue instead of stacking
pings. Error/cooldown cues can override a success cue's window, and suppress
success pings for the rest of their own window. Physical press/release sounds
are never coalesced. Only successfully started replies consume this
window; muting, hiding, previews, and profile changes reset it. No replies are
queued for later playback, and all click saves and visual feedback still run.
Presses during an active cooldown give the limited cue without submitting a
request or adding progress, using the same coalescing as server rejections.
Unsupported or blocked audio leaves clicking usable. Motion preferences do not
mute sound.

Pending clicks remain separate from the confirmed total. Floating +1 labels
show request timing and acknowledgment: amber while pending, mint for fast
replies, blue for confirmation, violet for slower replies, red for failures,
and orange during a cooldown. Etched channels and lettering use the same
response colors. The Ping readout retains its last successful timing while the
status dot indicates pending requests or an error. Local play labels simulated
timings explicitly.

Sparks leave the side seam below the bevel, perpendicular to the wall
with some scatter and a share of the button’s momentum. A tap produces
a short burst of streaks (about 170 ms) and tumbling metal chips. The
chips cast shadows from the same light as the button and lose speed as
they bounce against the backplate. The browser interpolates 3D keyframes
under the same 850 px perspective as the button. The debris layer stays
behind both the WebGL and CSS versions of the button. Fast and saved
replies light the inlays without emitting more particles at the cursor.
Slow, failed, and throttled clicks show feedback above the face at the
original impact point, including on keyboard activation.

A saved +1 moves a few pixels and fades in place. Save failures stay at the impact point.
Fast saves give a short flash while slower replies build and fade more slowly.
The boot sequence sheds sparks on its final tone, and loss of power leaves
falling dust.

Keep keyboard focus visible and dialogs usable at 320 CSS pixels wide.
The large Click buttons use the engraved inlays for focus, with a system-color
outline in forced-colors mode. Other controls use close outlines for keyboard
focus, and focused text fields highlight their border for pointer users.
Preserve Arabic layout and language metadata when changing
the header or feedback; see the [localization guide](localization.md).

The decorative outlet and plug live in the stage’s inline SVG. The cord sits
behind both the WebGL solid and CSS fallback. `projectButtonPower()` keeps the
outlet hidden behind the resting button while projecting the cord’s other end
onto its rear. Dragging takes up slack, then stretches and thins the taut cord.
Repeated long pulls in different directions loosen the game button’s plug.
The plug rocks loose and leans toward the button, and the cord stays attached
to its grommet. Further long pulls snap it free. The plug trails the moving
button and settles beneath the cord’s attachment point after a short swing.
The button’s lights flicker and fade as it loses power, leaving a muted brass
finish. Its first appearance and each return of power run a short light
sequence timed to the boot tones.
TEST, RESET, and the plug movements have their own mechanical sounds under the
same sound setting. A tap on the dangling plug toggles cord slack. Holding the plug over either
socket for three seconds—or tapping it while aligned—reconnects it. Reduced motion applies the final pose and light
state immediately. The disconnected button still counts clicks. A refresh
reseats the plug and preserves the badge.

## Material authoring

The button uses three editable SVGs:

- [`button-material.svg`](../internal/webapp/web/button-material.svg) supplies
  neutral metal grain, irregular wear patches, clustered grit, horizontal
  brushing, small pits/scuffs, a machined rim, and engraved channels.
- [`button-glow.svg`](../internal/webapp/web/button-glow.svg) masks the ordinary
  light channels, including their soft halos. Save pulses travel outward from
  the inner terminals.
- [`button-thought.svg`](../internal/webapp/web/button-thought.svg) masks the
  translation inlays so a normal press leaves them dark.

All three use a 260 × 144 viewBox and a 780 × 432 image size. Keep the material
grayscale (`#808080` is neutral) and the glow mask white on transparent. Match
channel coordinates between files and keep the lettering area legible. The game
supplies gold/copper colors and press/response illumination. These are separate
layers, so material contrast should not depend on a particular response color.

Use different scales and distributions for wear, grit, and brushed stripes;
repeating a single noise field creates visible bands across the broad face.
The SVG's named layers keep each contribution editable. The renderer packs
material, both light masks, and lettering into a four-layer atlas. The CSS
fallback uses the same SVG assets, which let pointer input pass through.
[`background-grain.svg`](../internal/webapp/web/background-grain.svg) supplies
the quieter page texture through a soft-light blend.

Save served SVGs with presentation attributes such as `fill="#ffce7d"`, not
`style` attributes or `<style>` elements. The Content-Security-Policy blocks
inline styles, and Firefox applies that to sprites drawn through `<use>`, so a
styled glyph falls back to black. Editors such as Inkscape write `style` by
default; the Go frontend tests reject it.

## Local play and sharing

Offline play has one local save slot. Options can download/import a
`goclick-local` version 1 JSON save, restart the slot, or explicitly replace it
with the last loaded account counters. Replacement requires confirmation.
This explicit copy seeds the local save's progress. The browser calculates
offline badges from that save, while online play uses the badge IDs returned
by the server for the active account.
Invalid imports and failed writes preserve the previous save. Web Locks
serialize writes across tabs; IndexedDB transactions provide the fallback.
Without either mechanism, writes fail without altering saved progress. Tabs
observe changes while preserving feedback for clicks saved in the current tab.
Offline play pauses input at the same six pending saves as online play to
bound the write queue while another tab holds the save lock.
If coordination takes more than ten seconds, waiting operations fail before
touching the save, and the controls are available again.
A persisted local-mode startup skips session checks. Pressing the home button
while signed out opens the local game and saves the first click there.

Share previews the current click total, daily, weekly, monthly, and yearly UTC
streaks, and site link. Choose which fields to include, then use **Copy text**.
Offline summaries are labeled separately. Clipboard failures leave a selectable
preview for manual copying. Changing the selected fields or changing its language
invalidates an earlier copy confirmation, including a write still in progress.
Gameplay labels avoid accidental selection and native dragging; form inputs,
errors, technical help, and administrator data remain copyable.

## GitHub Pages

The [GitHub Pages edition](https://bluehexagons.github.io/goclick/) starts in
local play regardless of the remembered mode. It runs without a Go server and
keeps saves and preferences in the browser. See the [player guide](player.md)
for offline play and save transfers.

Pages registers its service worker after loading. The worker precaches the
game files listed by the Pages build and serves the game and achievements
URLs offline. Each build revision has its own cache under the site's scope.
Close open game tabs to let an installed update take over. The Go server
edition does not register a service worker.

The Pages workflow publishes each push to `main` and can also be run
manually on that branch. To enable it in another repository, select **GitHub
Actions** under **Settings → Pages → Build and deployment**.

Run `npm ci` and `npm run build:pages` to package the static game into
`.basaltwater/pages/`. The build checks the embedded bundles for freshness and
recreates this output directory. Serve it with any static HTTP server at the
root or under a directory such as `/goclick/`. Use HTTPS or a loopback origin
for browser storage coordination and clipboard access.

## Browser regressions

The optional CommonJS fixtures in `internal/webapp/testdata/` run in an existing
Playwright environment. Chromium and Firefox are the intended engines; run GPU
checks on target hardware as well as software renderers. Browser packages are
not repository dependencies, and these fixtures are separate from `npm run check`.

Give each fixture a fresh isolated browser context and page against an already
running local server. They use offline play and synthetic local statistics;
they do not create accounts or submit online clicks. Do not use a personal
browser profile. Close each context when finished.

| Fixture | Export | Coverage |
| --- | --- | --- |
| `focus.browser.cjs` | Default: `checkFocus(page, baseURL)` | Skip navigation, input modality, held keys, dialogs, hidden file picker |
| `interaction.browser.cjs` | Default: `checkInteraction(page, baseURL)` | Selection, native drag prevention, gameplay dragging, clipboard/manual sharing |
| `language.browser.cjs` | Named: `{ checkLanguage }` (`checkLanguage(page, baseURL)`) | Gameplay and Options in all supported locales at 1280/320 px, Arabic sharing, next-click label restoration, reload persistence |
| `local-save.browser.cjs` | Default: `checkLocalSave(page, baseURL, options)` | Concurrent writes, replacement, and reloads across two tabs |
| `pages.browser.cjs` | Named: `{ checkPagesOffline }` (`checkPagesOffline(page, baseURL)`) | Offline readiness in Options, reopening the Pages edition offline, achievements, and save persistence |
| `renderer.browser.cjs` | Default: function passed to `page.evaluate` | Actual metal/engraving pixels and lettering illumination across tilts, finishes, and response progress |

For example, from the repository root with an isolated Playwright `page`:

```js
const checkFocus = require("./internal/webapp/testdata/focus.browser.cjs");
await checkFocus(page, "http://127.0.0.1:8080");

const { checkLanguage } = require("./internal/webapp/testdata/language.browser.cjs");
await checkLanguage(page, "http://127.0.0.1:8080");
```

Run the local-save fixture once with default options and once with
`{ withoutWebLocks: true }` in separate contexts. It creates a second page in
the supplied context to exercise cross-tab coordination.

Run the Pages fixture against the static artifact under a directory, with a
trailing slash in `baseURL` (for example, `http://127.0.0.1:8000/goclick/`).
The context should allow service workers and start with an empty local save.

The GPU fixture expects offline play to be visible and textures loaded. Wait
for the first frame and asset loading to settle before evaluating it:

```js
const checkRendering = require("./internal/webapp/testdata/renderer.browser.cjs");
await page.evaluate(checkRendering);
```

A mocked WebGL unit test cannot detect real shader precision differences.
Some headless browsers, such as Firefox on a VM without a GPU, offer no WebGL
context at all; the fixture then reports that instead of checking pixels, and
the page falls back to the CSS button. Report the tested engine/GPU and distinguish pixel checks from input, network,
and persistence checks when recording browser results.
