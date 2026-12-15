// Building blocks shared by the WebXR volume viewers (organs, worms).
import * as THREE from 'three';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { InteractiveGroup } from 'three/addons/interactive/InteractiveGroup.js';
import { HTMLMesh } from 'three/addons/interactive/HTMLMesh.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Standard standing eye position of the viewer.
export const VR_POSITION = new THREE.Vector3(0, 1.7, 0);

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

// WebGL renderer with XR enabled, full window, plus the "Enter VR" button
// placed at the top of the page.
export function createXRRenderer() {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  // sharp on HiDPI screens; capped, as ray marching costs per pixel
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  // in VR, render the edges of the view at lower resolution (three's default
  // today, set explicitly as the volume shaders depend on it for frame rate)
  renderer.xr.setFoveation(1);
  document.body.appendChild(renderer.domElement);

  const vrButton = VRButton.createButton(renderer);
  vrButton.style.position = 'absolute';
  vrButton.style.top = '50px';
  vrButton.style.height = '50px';
  vrButton.style.zIndex = '999';
  document.body.appendChild(vrButton);

  return renderer;
}

/**
 * Animation loop that renders on the desktop only while something happens:
 * input, loading, orbit damping, or `alwaysRender()` (e.g. an animation). A
 * still scene then costs no GPU time, which matters for the ray-marched
 * volumes on laptops. In VR every frame is rendered.
 *
 * `onFrame()` runs every frame before rendering; returning true means the
 * view changed (e.g. OrbitControls.update() while damping).
 */
export function startRenderLoop(renderer, scene, camera, { onFrame = () => false, alwaysRender = () => false } = {}) {
  const AWAKE_MS = 1000; // keep rendering this long after the last activity
  let awakeUntil = 0;
  const wake = () => { awakeUntil = performance.now() + AWAKE_MS; };

  // capture phase on window: before anything can stop the event
  const options = { capture: true, passive: true };
  for (const type of ['pointerdown', 'pointerup', 'wheel', 'keydown', 'input', 'change', 'click', 'resize']) {
    window.addEventListener(type, wake, options);
  }
  window.addEventListener('pointermove', (event) => { if (event.buttons) wake(); }, options);

  // every finished file (volumes, colormaps) may change the picture
  const manager = THREE.DefaultLoadingManager;
  const previousOnProgress = manager.onProgress;
  manager.onProgress = (...args) => {
    wake();
    if (previousOnProgress) previousOnProgress(...args);
  };
  renderer.xr.addEventListener('sessionend', wake);

  // Dynamic resolution on the desktop: while the view moves (orbit, zoom,
  // a slider being dragged, an animation), render at most one pixel per CSS
  // pixel, so HiDPI screens stay responsive; once it is still, render at the
  // full pixel ratio for a sharp picture.
  const fullRatio = renderer.getPixelRatio();
  const movingRatio = Math.min(fullRatio, 1);
  let pointerDown = false;
  window.addEventListener('pointerdown', () => { pointerDown = true; }, options);
  window.addEventListener('pointerup', () => { pointerDown = false; }, options);
  window.addEventListener('pointercancel', () => { pointerDown = false; }, options);

  wake();
  renderer.setAnimationLoop(() => {
    const changed = onFrame();
    if (changed) wake();
    const animating = alwaysRender();
    if (renderer.xr.isPresenting) {
      renderer.render(scene, camera);
    } else if (animating || performance.now() < awakeUntil) {
      const ratio = (changed || pointerDown || animating) ? movingRatio : fullRatio;
      if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
      renderer.render(scene, camera);
    }
  });
  return { wake };
}

export function resizeWithWindow(camera, renderer) {
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

// ---------------------------------------------------------------------------
// Controllers and GUI panels
// ---------------------------------------------------------------------------

// Both XR controllers, each with a pointer ray, plus their hand-held models.
export function addControllers(scene, renderer) {
  const rayGeometry = new THREE.BufferGeometry()
    .setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -5)]);
  const factory = new XRControllerModelFactory();
  const controllers = [];

  for (let i = 0; i < 2; i++) {
    const controller = renderer.xr.getController(i);
    controller.add(new THREE.Line(rayGeometry));
    scene.add(controller);
    controllers.push(controller);

    const grip = renderer.xr.getControllerGrip(i);
    grip.add(factory.createControllerModel(grip));
    scene.add(grip);
  }
  return controllers;
}

// Group whose children (HTMLMesh panels) react to the mouse and to the
// controllers' rays.
export function createPanelGroup(scene, renderer, camera, controllers) {
  const group = new InteractiveGroup();
  group.listenToPointerEvents(renderer, camera);
  for (const controller of controllers) group.listenToXRControllerEvents(controller);
  scene.add(group);
  return group;
}

/**
 * The viewers' GUI panels, shown two ways from the same lil-gui DOM, so both
 * always agree: in VR as HTMLMesh panels in the scene (pointed at with the
 * controllers), on the desktop as a plain 2D column in the top left corner
 * (no orbiting needed to reach them).
 *
 * `add(gui, { vr, desktop })` takes a lil-gui and returns its HTMLMesh, to be
 * placed with placePanel(); `vr()` / `desktop()` say whether the panel is shown
 * right now in either mode. Call `refresh()` after anything they depend on
 * changes.
 *
 * The dock sits at the window's corner on purpose: HTMLMesh turns a controller
 * hit into mouse events at the element's offsetLeft/offsetTop, which only
 * match its real position when its offset parent starts at (0, 0).
 */
export function createPanelDock(renderer, panelGroup) {
  const dock = document.createElement('div');
  dock.id = 'panel-dock';
  document.body.appendChild(dock);

  const entries = [];
  let presenting = false;

  function add(gui, { vr = () => true, desktop = () => true } = {}) {
    gui.domElement.classList.remove('autoPlace');
    dock.appendChild(gui.domElement);
    const mesh = new HTMLMesh(gui.domElement);
    entries.push({ mesh, element: gui.domElement, vr, desktop });
    return mesh;
  }

  // Hidden meshes are taken out of the group rather than made invisible: the
  // raycaster does not skip invisible objects, so they could still be clicked.
  // In VR every element keeps its layout (HTMLMesh draws from it and maps
  // clicks through it); the dock is merely invisible then.
  function refresh() {
    dock.style.visibility = presenting ? 'hidden' : '';
    for (const { mesh, element, vr, desktop } of entries) {
      if (presenting && vr()) panelGroup.add(mesh); else panelGroup.remove(mesh);
      element.style.display = (presenting || desktop()) ? '' : 'none';
    }
  }

  renderer.xr.addEventListener('sessionstart', () => {
    presenting = true;
    dock.scrollTop = 0; // keep offsets and positions in step
    refresh();
  });
  renderer.xr.addEventListener('sessionend', () => {
    presenting = false;
    refresh();
  });

  return { add, refresh };
}

// Put a panel on a circle around the viewer's feet axis: `angle` around the
// viewer (0 = straight ahead, -z), `distance` from the axis, at `height`,
// facing `target`, then shifted sideways along its own x axis by `sideOffset`.
export function placePanel(mesh, { angle = 0, distance, height, sideOffset = 0, scale, target = VR_POSITION }) {
  mesh.position.set(Math.sin(angle) * distance, height, -Math.cos(angle) * distance);
  mesh.lookAt(target);
  const sideways = new THREE.Vector3(1, 0, 0).applyQuaternion(mesh.quaternion).multiplyScalar(sideOffset);
  mesh.position.add(sideways);
  mesh.scale.setScalar(scale);
}

// ---------------------------------------------------------------------------
// Desktop navigation (outside VR)
// ---------------------------------------------------------------------------

/**
 * Mouse orbit/zoom around `target` for viewing without a headset. Switched off
 * during a VR session (the headset drives the camera then) and reset to the
 * standing pose when the session ends.
 *
 * "Reset view" (a button, or a double-click on the scene) returns to the
 * standing pose, looking at `resetTarget()` (default: `target`).
 *
 * Call `controls.update()` once per frame (only needed for damping) and use
 * `lookAtTarget(point)` to turn the view towards something else.
 */
export function addDesktopControls(camera, renderer, { target, resetTarget = () => target }) {
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;

  function lookAtTarget(point) {
    // an undamped update uses up any orbit momentum left from a drag, which
    // would otherwise carry on turning the view after the jump
    controls.enableDamping = false;
    controls.update();
    camera.position.copy(VR_POSITION);
    controls.target.copy(point);
    controls.update();
    controls.enableDamping = true;
  }
  lookAtTarget(target);

  const resetView = () => lookAtTarget(resetTarget());

  const button = document.createElement('button');
  button.id = 'reset-view';
  button.textContent = 'Reset view';
  button.addEventListener('click', resetView);
  document.body.appendChild(button);
  renderer.domElement.addEventListener('dblclick', () => {
    if (!renderer.xr.isPresenting) resetView();
  });

  renderer.xr.addEventListener('sessionstart', () => {
    controls.enabled = false;
    button.style.display = 'none';
  });
  renderer.xr.addEventListener('sessionend', () => {
    controls.enabled = true;
    button.style.display = '';
    lookAtTarget(controls.target.clone());
  });

  return { controls, lookAtTarget };
}

// One line at the bottom of the page on how to look around without a
// headset, prefixed with a notice if this browser cannot start VR at all.
// Hidden during a VR session. Styled in base.css (#desktop-hint).
export function addDesktopHint(renderer, text = 'Drag to orbit, scroll to zoom, double-click to reset.') {
  const hint = document.createElement('div');
  hint.id = 'desktop-hint';
  hint.textContent = text;
  document.body.appendChild(hint);

  const xr = navigator.xr;
  const check = xr ? xr.isSessionSupported('immersive-vr').catch(() => false) : Promise.resolve(false);
  check.then((supported) => {
    if (!supported) hint.textContent = `No VR headset found. ${text}`;
  });

  renderer.xr.addEventListener('sessionstart', () => { hint.style.display = 'none'; });
  renderer.xr.addEventListener('sessionend', () => { hint.style.display = ''; });
}

// ---------------------------------------------------------------------------
// Scene dressing
// ---------------------------------------------------------------------------

export function addOverheadLight(scene) {
  const light = new THREE.DirectionalLight(0xffffff, 1);
  light.position.set(0, 1, 0);
  scene.add(light);
}

// Metallic disc to stand on, top face at y = 0, with concentric rings and
// radial lines drawn on it.
export function addCylindricalFloor(scene, { radius = 2, height = 0.1, radialSegments = 64, rings = 5, radialLines = 10 } = {}) {
  const cylinder = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, height, radialSegments),
    new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.6, roughness: 0.2 })
  );
  cylinder.position.y = -height / 2;
  scene.add(cylinder);

  const lineMaterial = new THREE.LineBasicMaterial({ color: 0xffffff });

  for (let i = 1; i <= rings; i++) {
    const circle = new THREE.CircleGeometry(i * radius / rings, radialSegments);
    circle.rotateX(-Math.PI / 2);
    const ring = new THREE.LineSegments(new THREE.EdgesGeometry(circle), lineMaterial);
    ring.position.y = 0.01; // just above the floor, against z-fighting
    scene.add(ring);
  }

  const center = new THREE.Vector3(0, 0.011, 0);
  for (let i = 0; i < radialLines; i++) {
    const angle = (i / radialLines) * Math.PI * 2;
    const end = new THREE.Vector3(Math.cos(angle) * radius, center.y, Math.sin(angle) * radius);
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([center, end]), lineMaterial));
  }
}

// Credit box in the top right corner, hidden while in VR. Styled in base.css.
export function addCredits(renderer, html) {
  const credits = document.createElement('div');
  credits.id = 'credits';
  credits.innerHTML = html;
  document.body.appendChild(credits);

  renderer.xr.addEventListener('sessionstart', () => { credits.style.display = 'none'; });
  renderer.xr.addEventListener('sessionend', () => { credits.style.display = ''; });
}

// ---------------------------------------------------------------------------
// Volume rendering
// ---------------------------------------------------------------------------

// 3D texture for a volume from NRRDLoader. 8-bit data becomes a normalized
// texture (the shaders read 0..1); 16-bit labels are uploaded as half floats,
// which hold whole numbers exactly up to 2048, so the shaders read the label
// numbers themselves. Both use a half or a quarter of float32's GPU memory.
export function createVolumeTexture(volume, filter = THREE.LinearFilter) {
  let data = volume.data;
  let type = THREE.FloatType;
  if (data instanceof Uint8Array) {
    type = THREE.UnsignedByteType;
  } else if (data instanceof Int16Array || data instanceof Uint16Array) {
    const min = Math.min(volume.min, 0);
    const max = volume.max;
    if (max > 2048 || min < -2048) throw new Error(`labels ${min}..${max} do not fit a half float exactly`);
    const halfOf = new Uint16Array(max - min + 1); // lookup table: label -> half float bits
    for (let i = 0; i < halfOf.length; i++) halfOf[i] = THREE.DataUtils.toHalfFloat(min + i);
    const half = new Uint16Array(data.length);
    for (let i = 0; i < data.length; i++) half[i] = halfOf[data[i] - min];
    data = half;
    type = THREE.HalfFloatType;
  }
  const texture = new THREE.Data3DTexture(data, volume.xLength, volume.yLength, volume.zLength);
  texture.format = THREE.RedFormat;
  texture.type = type;
  texture.minFilter = texture.magFilter = filter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

// Loop bound (MAX_STEPS define) for the ray-marching shaders: a ray through a
// box of sx*sy*sz voxels is at most its diagonal long, sampled one voxel apart.
export function volumeStepLimit(sx, sy, sz) {
  return Math.ceil(Math.hypot(sx, sy, sz)) + 1;
}

// ---------------------------------------------------------------------------
// Colormaps
// ---------------------------------------------------------------------------

// Colormap ids -> textures/cm_<name>.png. Ids 6+ are made by
// tools/generate_colormaps.py.
const COLORMAP_NAMES = {
  1: 'turbo',
  2: 'inferno',
  3: 'plasma',
  4: 'viridis',
  5: 'random_hue', // random hue per value, for instance labels
  6: 'magma',
  7: 'cividis',
  8: 'twilight',
  9: 'cubehelix',
  10: 'gnuplot2',
  11: 'cmrmap',
  12: 'cool',
  13: 'hot',
  14: 'ocean',
  15: 'earth',
  16: 'spectral',
  17: 'neon',
  18: 'synthwave',
  19: 'glacier',
  20: 'toxic',
  21: 'lava',
};

// Every colormap that is a smooth gradient, in slider order (all but random_hue).
export const GRADIENT_COLORMAPS = Object.keys(COLORMAP_NAMES).map(Number).filter((id) => id !== 5);

export function loadColormaps(ids) {
  const loader = new THREE.TextureLoader();
  const maps = {};
  for (const id of ids) {
    maps[id] = loader.load(new URL(`./textures/cm_${COLORMAP_NAMES[id]}.png`, import.meta.url).href);
  }
  return maps;
}

// A slider through GRADIENT_COLORMAPS with the current map's name under it.
// A slider rather than a dropdown, because dropdowns do not open on the VR
// panels. `onChange(id)` gets the chosen colormap's id.
export function addColormapSlider(gui, label, initialId, onChange) {
  const state = {
    index: GRADIENT_COLORMAPS.indexOf(initialId),
    name: COLORMAP_NAMES[initialId],
  };
  let nameField = null;
  gui.add(state, 'index', 0, GRADIENT_COLORMAPS.length - 1, 1).name(label).onChange((index) => {
    const id = GRADIENT_COLORMAPS[index];
    state.name = COLORMAP_NAMES[id];
    nameField.updateDisplay();
    onChange(id);
  });
  nameField = gui.add(state, 'name').name('').disable();
}
