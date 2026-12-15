// VR C. elegans viewer: the raw microscopy volume, the ground-truth mask and
// the StarDist prediction, stacked above each other in the same pose so they
// can be compared by eye.
import * as THREE from 'three';
import { NRRDLoader } from 'three/addons/loaders/NRRDLoader.js';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';

import {
  VR_POSITION, createXRRenderer, resizeWithWindow, addControllers, createPanelGroup,
  createPanelDock, placePanel, addOverheadLight, addCylindricalFloor, addCredits, loadColormaps,
  GRADIENT_COLORMAPS, addColormapSlider,
  addDesktopControls, addDesktopHint, volumeStepLimit, startRenderLoop,
} from '../shared/vrScene.js';
import { createLoadingOverlay } from '../shared/loading.js';
import { WormShader } from './shaders/WormShader.js';

const FOV = 90;
const DISTANCE = 170;             // distance of the stack in front of the viewer
const MAX_INTERWORMDISTANCE = 60; // vertical spacing at "Interworm Distance" = 1

const volumes = ['raw', 'gt_mask', 'stardist_mask'];

// Stacking order of the volumes along y: raw below, GT in the middle, StarDist above.
const STACK_ORDER = { raw: -1, gt_mask: 0, stardist_mask: 1 };

const filePaths = {
  raw: '../data/worms/raw_0_50.nrrd',
  gt_mask: '../data/worms/mask.nrrd',
  stardist_mask: '../data/worms/stardist_mask.nrrd',
};

// Isosurface threshold per volume (only the raw one is adjustable)
const isoThresholds = {
  raw: 0.09,
  gt_mask: 0.00,
  stardist_mask: 0.00,
};

// Colormap ids, see loadColormaps in shared/vrScene.js
const colormaps = {
  raw: 3,           // plasma
  gt_mask: 1,       // turbo
  stardist_mask: 5, // random hue
};

// Shader render style: 0 = raw intensities, 1 = mask as foreground/background,
// 2 = mask as instances. Masks start as foreground/background.
const renderstyles = {
  raw: 0,
  gt_mask: 1,
  stardist_mask: 1,
};

// The raw volume is loaded downsampled (memory), the masks at full resolution
// (nearest filtering needs it), hence the different scales.
const scales = {
  raw: 1,
  gt_mask: 0.5,
  stardist_mask: 0.5,
};

const deg = Math.PI / 180;
const rotations = {
  raw: new THREE.Euler(90 * deg, 90 * deg, 0),
  gt_mask: new THREE.Euler(90 * deg, 90 * deg, 0),
  stardist_mask: new THREE.Euler(90 * deg, 90 * deg, 0),
};

const CREDITS = 'Code by C. Karg from Kainmüller Lab <br>'
  + 'Data by Y. Li &amp; X. Liu (2023), Zenodo, '
  + '<a href="https://doi.org/10.5281/zenodo.7628038" target="_blank" rel="noopener">doi:10.5281/zenodo.7628038</a>';

// Per-volume GUI state
const wormParams = {};
for (const worm of volumes) {
  wormParams[worm] = {
    threshold: isoThresholds[worm],
    renderstyle: renderstyles[worm],
    colormap: colormaps[worm],
    opacity: 1,
  };
}

// GUI state shared by all three volumes
const transformParams = {
  scale: 1,
  rotUD: 0,
  interwormDistance: 1,
  leftrightOffset: 0,
  cuttingThreshold: 0,
  showInstanceSeg: 0, // toggle FG-BG <> instances for the mask volumes
  lighting: 1,        // 0 = classic, 1 = neutral with rim light and AO
};

// ---------------------------------------------------------------------------

const scene = new THREE.Scene();
const center = new THREE.Vector3(0, VR_POSITION.y, -DISTANCE);
const rotatingGroups = {};   // per volume: user transforms
const volumeMaterials = {};  // per volume, once loaded
const cmtextures = loadColormaps([...GRADIENT_COLORMAPS, 5]);
const loading = createLoadingOverlay(volumes);

const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.1, 5000);
camera.position.copy(VR_POSITION);

addOverheadLight(scene);

for (const worm of volumes) {
  rotatingGroups[worm] = new THREE.Group();
  scene.add(rotatingGroups[worm]);
  loadWormVolume(worm);
}

addCylindricalFloor(scene);

const renderer = createXRRenderer();
const controllers = addControllers(scene, renderer);
addWormPanels();
const desktop = addDesktopControls(camera, renderer, { target: center });
addCredits(renderer, CREDITS);
addDesktopHint(renderer);
resizeWithWindow(camera, renderer);

// GUI panels need no per-frame update: HTMLMesh redraws itself when the
// panel's DOM changes.
startRenderLoop(renderer, scene, camera, {
  onFrame: () => !renderer.xr.isPresenting && desktop.controls.update(),
});

// ---------------------------------------------------------------------------
// Volumes
// ---------------------------------------------------------------------------

function loadWormVolume(worm) {
  const onProgress = (event) => loading.progress(worm, event);
  const onError = (error) => loading.fail(worm, error);
  new NRRDLoader().load(filePaths[worm], (volume) => {
    const sx = volume.xLength;
    const sy = volume.yLength;
    const sz = volume.zLength;
    const texture = new THREE.Data3DTexture(volume.data, sx, sy, sz);
    texture.format = THREE.RedFormat;
    texture.type = THREE.FloatType;
    // masks hold labels: never interpolate between them
    const filter = wormParams[worm].renderstyle === 0 ? THREE.LinearFilter : THREE.NearestFilter;
    texture.minFilter = texture.magFilter = filter;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;

    const shader = WormShader;
    const uniforms = THREE.UniformsUtils.clone(shader.uniforms);
    uniforms['u_data'].value = texture;
    uniforms['u_size'].value.set(sx, sy, sz);
    uniforms['u_clim'].value.set(0, 1);
    uniforms['u_opacity'].value = wormParams[worm].opacity;
    uniforms['u_renderstyle'].value = wormParams[worm].renderstyle;
    uniforms['u_renderthreshold'].value = wormParams[worm].threshold;
    uniforms['u_cmdata'].value = cmtextures[wormParams[worm].colormap];
    uniforms['u_cuttingthreshold'].value = transformParams.cuttingThreshold;
    uniforms['u_lighting'].value = transformParams.lighting;
    // instance colouring spreads the labels over the whole colormap
    // (StarDist also has negative labels; the shader colours by |label|)
    uniforms['u_maxlabel'].value = Math.max(Math.abs(volume.min), Math.abs(volume.max), 1);

    const geometry = new THREE.BoxGeometry(sx, sy, sz);
    geometry.translate(sx / 2, sy / 2, sz / 2);
    volumeMaterials[worm] = new THREE.ShaderMaterial({
      defines: { MAX_STEPS: volumeStepLimit(sx, sy, sz) },
      uniforms,
      vertexShader: shader.vertexShader,
      fragmentShader: shader.fragmentShader,
      side: THREE.BackSide,
      transparent: true,
    });
    const mesh = new THREE.Mesh(geometry, volumeMaterials[worm]);
    mesh.position.set(-sx / 2, -sy / 2, -sz / 2); // center the box on its group

    // yawGroup: in front of the viewer, facing them
    //  └ rotatingGroups[worm]: user scale / rotation / offsets
    //     └ placingGroup: fixed orientation of the stack
    //        └ mesh
    const yawGroup = new THREE.Group();
    const placingGroup = new THREE.Group();
    scene.add(yawGroup);
    yawGroup.add(rotatingGroups[worm]);
    rotatingGroups[worm].add(placingGroup);
    placingGroup.add(mesh);

    yawGroup.position.copy(center);
    yawGroup.lookAt(VR_POSITION);
    placingGroup.rotation.copy(rotations[worm]);
    rotatingGroups[worm].scale.setScalar(scales[worm] * transformParams.scale);

    applyWormPositions();
    loading.done(worm);
  }, onProgress, onError);
}

// Set every volume's position from the current GUI values. Absolute, so it is
// safe to call any number of times (each volume load and each slider change).
function applyWormPositions() {
  const spacing = transformParams.interwormDistance * MAX_INTERWORMDISTANCE;
  for (const worm of volumes) {
    rotatingGroups[worm].position.x = transformParams.leftrightOffset;
    rotatingGroups[worm].position.y = VR_POSITION.y + STACK_ORDER[worm] * spacing;
  }
}

function setUniform(worm, name, value) {
  if (volumeMaterials[worm]) volumeMaterials[worm].uniforms[name].value = value;
}

// ---------------------------------------------------------------------------
// GUI: in VR three panels side by side in front of the viewer, on the desktop
// the same three in the top left corner
// ---------------------------------------------------------------------------

function addWormPanels() {
  const panels = createPanelDock(renderer, createPanelGroup(scene, renderer, camera, controllers));
  const placement = { distance: 2, height: 0.5, scale: 6.0 };
  const sideOffset = 1.5;
  const guiWidth = 250;

  // Data panel (middle)
  const dataGui = new GUI({ width: guiWidth });
  dataGui.title('Data parameters');
  dataGui.add(transformParams, 'cuttingThreshold', 0, 1, 0.01).name('Cutting Plane').onChange((v) => {
    for (const worm of volumes) setUniform(worm, 'u_cuttingthreshold', v);
  });
  dataGui.add(wormParams['raw'], 'threshold', 0, 0.6, 0.01).name('Isosurf. Threshold').onChange((v) => {
    setUniform('raw', 'u_renderthreshold', v);
  });
  dataGui.add(transformParams, 'interwormDistance', 0, 1, 0.01).name('Interworm Distance').onChange(applyWormPositions);
  dataGui.add(transformParams, 'lighting', 0, 1, 0.05).name('Lighting old <> new').onChange((v) => {
    for (const worm of volumes) setUniform(worm, 'u_lighting', v);
  });
  addColormapSlider(dataGui, 'Raw Colormap', wormParams['raw'].colormap, (id) => {
    wormParams['raw'].colormap = id;
    setUniform('raw', 'u_cmdata', cmtextures[id]);
  });
  dataGui.add(transformParams, 'showInstanceSeg', 0, 1, 1).name('FG-BG <> Instances').onChange((v) => {
    setUniform('gt_mask', 'u_renderstyle', v ? 2 : 1);
    setUniform('gt_mask', 'u_cmdata', v ? cmtextures[5] : cmtextures[1]);
    setUniform('stardist_mask', 'u_renderstyle', v ? 2 : 1);
  });

  // Transforms panel (right)
  const transformsGui = new GUI({ width: guiWidth });
  transformsGui.title('Transforms');
  transformsGui.add(transformParams, 'scale', 0.5, 2, 0.1).name('Scale').onChange((v) => {
    for (const worm of volumes) rotatingGroups[worm].scale.setScalar(v * scales[worm]);
  });
  transformsGui.add(transformParams, 'rotUD', -180, 180, 1).name('Rotate Up/Down').onChange((v) => {
    for (const worm of volumes) rotatingGroups[worm].rotation.x = v * deg;
  });
  transformsGui.add(transformParams, 'leftrightOffset', -400, 400, 1).name('Left/Right Offset').onChange(applyWormPositions);

  // Transparency panel (left)
  const transparencyGui = new GUI({ width: guiWidth });
  transparencyGui.title('Volume Transparency');
  for (const worm of volumes) {
    transparencyGui.add(wormParams[worm], 'opacity', 0, 1, 0.01).name(worm).onChange((v) => {
      setUniform(worm, 'u_opacity', v);
    });
  }

  placePanel(panels.add(dataGui), placement);
  placePanel(panels.add(transformsGui), { ...placement, sideOffset });
  placePanel(panels.add(transparencyGui), { ...placement, sideOffset: -sideOffset });
  panels.refresh();
}
