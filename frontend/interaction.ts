// Cancel native page drags without interfering with pointer-driven gameplay,
// scrolling, external file drops, or editing text within a form field.
document.addEventListener(
  "dragstart",
  (event) => {
    const target = event.target;
    const element =
      target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    const editor = element?.closest<HTMLElement>("input, textarea, [contenteditable]");
    if (editor?.isContentEditable) return;
    if (editor?.matches("input:not([type=file]), textarea")) {
      const field = editor as HTMLInputElement | HTMLTextAreaElement;
      if (!field.disabled && !field.readOnly) return;
    }
    event.preventDefault();
  },
  { capture: true },
);

// Touch and pen need a pressed cue from contact, even when the browser only
// applies :active while dispatching the eventual tap.
const pressable =
  ".header-icon, .immersion-exit, .counter-action-button, #quick-sound-profile, " +
  ".password-toggle, .achievement-filters button, .outlet-control, .plug-control";
const pressedControls = new Map<number, HTMLElement>();
const contactListener = { capture: true, passive: true };

function clearContact(event: PointerEvent) {
  const control = pressedControls.get(event.pointerId);
  if (!control) return;
  pressedControls.delete(event.pointerId);
  for (const remaining of pressedControls.values()) {
    if (remaining === control) return;
  }
  delete control.dataset.pointerPressed;
}

document.addEventListener(
  "pointerdown",
  (event) => {
    if ((event.pointerType !== "touch" && event.pointerType !== "pen") || event.button !== 0)
      return;
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest<HTMLElement>(pressable);
    if (!control || control.matches(':disabled, [aria-disabled="true"]')) return;
    pressedControls.set(event.pointerId, control);
    control.dataset.pointerPressed = "";
  },
  contactListener,
);

document.addEventListener(
  "pointermove",
  (event) => {
    const control = pressedControls.get(event.pointerId);
    if (control && !control.contains(document.elementFromPoint(event.clientX, event.clientY)))
      clearContact(event);
  },
  contactListener,
);

for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
  document.addEventListener(type, clearContact, contactListener);

export {};
