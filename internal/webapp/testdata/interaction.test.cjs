"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frontend } = require("./frontend.cjs");

function interactions() {
  const handlers = new Map();
  let hit;
  class Node {
    constructor(parentElement = null) {
      this.parentElement = parentElement;
    }
  }
  class Element extends Node {
    constructor(editor = null, field = false) {
      super();
      this.editor = editor;
      this.field = field;
      this.dataset = {};
    }
    closest() {
      return this.editor;
    }
    matches() {
      return this.field;
    }
    contains(element) {
      return element === this;
    }
  }
  frontend({
    Element,
    Node,
    document: {
      addEventListener(name, callback, options) {
        assert.equal(options.capture, true);
        handlers.set(name, callback);
      },
      elementFromPoint() {
        return hit;
      },
    },
  }).load("interaction");
  return {
    Element,
    Node,
    drag(target) {
      let prevented = false;
      handlers.get("dragstart")({
        target,
        preventDefault() {
          prevented = true;
        },
      });
      return prevented;
    },
    pointer(type, event, element) {
      hit = element;
      handlers.get(type)({ button: 0, pointerId: 1, pointerType: "touch", ...event });
    },
  };
}

test("page links, images, labels, and selected data cannot start a native drag", () => {
  const h = interactions();
  assert.equal(h.drag(new h.Element()), true);
  assert.equal(h.drag({}), true);
  assert.equal(h.drag(null), true);
});

test("native editing drags remain available, while readonly and disabled fields stay protected", () => {
  const h = interactions();
  const field = new h.Element(null, true);
  assert.equal(h.drag(new h.Element(field)), false);
  field.readOnly = true;
  assert.equal(h.drag(new h.Element(field)), true);
  field.readOnly = false;
  field.disabled = true;
  assert.equal(h.drag(new h.Element(field)), true);
  const editable = new h.Element();
  editable.isContentEditable = true;
  assert.equal(h.drag(new h.Element(editable)), false);
});

test("a dragged text node inside an editable field uses its parent editor", () => {
  const h = interactions();
  const editor = new h.Element();
  editor.isContentEditable = true;
  assert.equal(h.drag(new h.Node(new h.Element(editor))), false);
  assert.equal(h.drag(new h.Node(new h.Element())), true);
});

test("touch and pen feedback ends on release, cancellation, capture loss, or leaving the control", () => {
  const h = interactions();
  const control = new h.Element();
  const target = new h.Element(control);

  h.pointer("pointerdown", { target, pointerType: "mouse" });
  assert.equal(control.dataset.pointerPressed, undefined);

  for (const end of ["pointerup", "pointercancel", "lostpointercapture", "pointermove"]) {
    h.pointer("pointerdown", { target });
    assert.equal(control.dataset.pointerPressed, "");
    h.pointer("pointermove", {}, control);
    assert.equal(control.dataset.pointerPressed, "");
    h.pointer(end, {}, null);
    assert.equal(control.dataset.pointerPressed, undefined);
  }

  h.pointer("pointerdown", { target, pointerType: "pen" });
  assert.equal(control.dataset.pointerPressed, "");
  h.pointer("pointerup", { pointerType: "pen" });
  assert.equal(control.dataset.pointerPressed, undefined);
});
