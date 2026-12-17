"use strict";

// Run inside page.evaluate after entering offline play and letting assets load.
// Exercises the actual application program and atlas, including post-click
// progress, tilted reflections, and emissive lettering. No account or online
// clicks are needed. Explicit uniforms make this independent of motion settings.
module.exports = function checkButtonRendering() {
  const canvas = document.querySelector("#game-view .button-scene");
  const gl = canvas.getContext("webgl");
  // Headless browsers without GPU or software rendering offer no context.
  if (!gl) throw new Error("This browser provides no WebGL context; use one with WebGL");
  if (!canvas.parentElement.classList.contains("is-rendered"))
    throw new Error("The WebGL button must be rendered before checking pixels");
  const program = gl.getParameter(gl.CURRENT_PROGRAM);
  const scalars = [
    "shadow",
    "copper",
    "flash",
    "response",
    "responseProgress",
    "letteringLight",
    "letteringOpacity",
    "readyLight",
  ];
  const names = [...scalars, "rotation", "letteringPose", "letteringAccent", "inkExtent"];
  const locations = Object.fromEntries(
    names.map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  const saved = Object.fromEntries(
    names.map((name) => [name, gl.getUniform(program, locations[name])]),
  );
  const vertices = gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE) / 36 - 6;
  const pixels = new Uint8Array(canvas.width * canvas.height * 4);
  const litPixels = new Uint8Array(pixels.length);
  const results = [];
  try {
    gl.uniform1f(locations.flash, 0);
    gl.uniform1f(locations.letteringOpacity, 1);
    gl.uniform1f(locations.readyLight, 0);
    gl.uniform4f(locations.letteringPose, 1, 1, 0, 0);
    gl.uniform2f(locations.letteringAccent, 0, 1.35);
    for (const angle of [-0.3, 0, 0.3]) {
      const c = Math.cos(angle),
        s = Math.sin(angle);
      gl.uniformMatrix3fv(locations.rotation, false, [c, 0, -s, 0, 1, 0, s, 0, c]);
      for (const progress of [0, 0.5, 1]) {
        for (const copper of [0, 1]) {
          gl.uniform1f(locations.copper, copper);
          gl.uniform1f(locations.responseProgress, progress);
          gl.uniform1f(locations.response, progress === 1 ? 0 : 0.8);
          gl.uniform1f(locations.letteringLight, 0);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, 0, vertices);
          gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          let metal = 0,
            lettering = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] < 250) continue;
            if (pixels[i] > 100 && pixels[i + 1] > 50) metal++;
            if (pixels[i] > 5 && pixels[i] < 100 && pixels[i + 1] > 5) lettering++;
          }
          if (metal < 1000 || lettering < 20 || gl.getError() !== gl.NO_ERROR)
            throw new Error(
              `Missing metal or engraving: angle=${angle}, progress=${progress}, copper=${copper}, metal=${metal}, lettering=${lettering}`,
            );
          gl.uniform1f(locations.letteringLight, 1);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, 0, vertices);
          gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, litPixels);
          let illuminated = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            // Count only pixels that were dark lettering in the unlit frame.
            if (
              pixels[i + 3] >= 250 &&
              pixels[i] > 5 &&
              pixels[i] < 100 &&
              pixels[i + 1] > 5 &&
              litPixels[i] > pixels[i] + 60 &&
              litPixels[i + 1] > pixels[i + 1] + 60
            )
              illuminated++;
          }
          if (illuminated < 20 || gl.getError() !== gl.NO_ERROR)
            throw new Error(
              `Lettering did not illuminate: angle=${angle}, progress=${progress}, copper=${copper}, illuminated=${illuminated}`,
            );
          results.push({ angle, progress, copper, metal, lettering, illuminated });
        }
      }
    }
    gl.uniformMatrix3fv(locations.rotation, false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniform1f(locations.copper, 0);
    gl.uniform1f(locations.response, 0);
    gl.uniform1f(locations.letteringLight, 0);
    const readFace = (light, output, opacity = 1) => {
      gl.uniform1f(locations.readyLight, light);
      gl.uniform1f(locations.letteringOpacity, opacity);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, vertices);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, output);
    };
    readFace(0, pixels);
    // The second pass must cast a soft shadow without painting over the solid.
    gl.uniform1f(locations.shadow, 1);
    gl.drawArrays(gl.TRIANGLES, vertices, 6);
    gl.uniform1f(locations.shadow, 0);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, litPixels);
    let shadowPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] === 255 && (litPixels[i] !== pixels[i] || litPixels[i + 3] !== 255))
        throw new Error("The shadow covered the metal");
      if (pixels[i + 3] === 0 && litPixels[i + 3] > 0 && litPixels[i + 3] < 110) shadowPixels++;
    }
    if (shadowPixels < 100) throw new Error("Expected a soft contact shadow");
    // Shade the whole face as a reference, including the area outside the
    // measured glyph bounds. Cropping must preserve bevels and extrusion.
    gl.uniform2f(locations.inkExtent, 1, 1);
    readFace(0, litPixels);
    if (pixels.some((value, i) => Math.abs(value - litPixels[i]) > 1))
      throw new Error("Lettering bounds clipped the rendered inscription");
    gl.uniform2fv(locations.inkExtent, saved.inkExtent);
    readFace(1, litPixels);
    let shadedInlays = 0;
    let shadedLettering = 0;
    let strongestShade = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 250) continue;
      const shade = litPixels[i] - pixels[i];
      strongestShade = Math.max(strongestShade, shade);
      if (shade > 12) shadedInlays++;
      if (litPixels[i] >= 35 && litPixels[i] <= 130 && shade >= 4) shadedLettering++;
    }
    if (shadedInlays < 80 || strongestShade > 45 || gl.getError() !== gl.NO_ERROR)
      throw new Error(
        `Expected slight inlay shading: ${shadedInlays} pixels, peak ${strongestShade}`,
      );
    if (shadedLettering < 20) throw new Error("Expected slight shading on the raised lettering");
    readFace(1, pixels, 0.32);
    let fadingLettering = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (litPixels[i + 3] >= 250 && litPixels[i] < 130 && pixels[i] > litPixels[i] + 40)
        fadingLettering++;
    }
    if (fadingLettering < 20 || gl.getError() !== gl.NO_ERROR)
      throw new Error("Expected the new lettering to be partially blended with the face");
  } finally {
    gl.uniformMatrix3fv(locations.rotation, false, saved.rotation);
    gl.uniform4fv(locations.letteringPose, saved.letteringPose);
    gl.uniform2fv(locations.letteringAccent, saved.letteringAccent);
    gl.uniform2fv(locations.inkExtent, saved.inkExtent);
    for (const name of scalars) gl.uniform1f(locations[name], saved[name]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, vertices);
  }
  return results;
};
