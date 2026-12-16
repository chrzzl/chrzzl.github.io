// VR organ viewer: five volumetric organ scans on a circle around the viewer.
//
// Two modes, switchable at any time (desktop: checkbox in the Organ Selection
// box; VR: the small "Controls" panel under each organ):
//   look-only - organs turn slowly and a little larger, no panels
//   controls  - per-organ panels to scale, rotate, threshold and recolour
// The mode is kept in the URL (?controls=1), so a shared link opens the same way.
// In VR the panels float under each organ; on the desktop the selected organ's
// panels are shown in the top left corner instead.
import * as THREE from 'three';
import { NRRDLoader } from 'three/addons/loaders/NRRDLoader.js';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';

import {
  VR_POSITION, createXRRenderer, resizeWithWindow, addControllers, createPanelGroup,
  createPanelDock, placePanel, addOverheadLight, addCylindricalFloor, addCredits, loadColormaps,
  GRADIENT_COLORMAPS, addColormapSlider,
  addDesktopControls, addDesktopHint, volumeStepLimit, startRenderLoop, createVolumeTexture,
} from '../shared/vrScene.js';
import { createLoadingOverlay } from '../shared/loading.js';
import { VolumeRenderShader1 } from './shaders/VolumeShader.js';

const FOV = 80;
const DISTANCE = 170;      // organ distance from the viewer
const FILESUFFIX = '2MB';  // which resolution of data/<organ>_<suffix>.nrrd to load
const START_ORGAN = 'kidney';
const SCALE_COEFF = 0.5;
const LOOK_SCALE = 1.5;          // organ scale in look-only mode (slider units)
const ROTATION_SPEED = 0.002;    // radians per frame in look-only mode

const organs = ['kidney', 'heart', 'tongue', 'brain', 'eye'];

const organTitles = {
  eye: 'Eye',
  heart: 'Heart',
  tongue: 'Tongue',
  brain: 'Brain',
  kidney: 'Kidney',
};

// Isosurface threshold per organ, on data normalized to 0..1
const isoThresholds = {
  eye: 0.19,
  heart: 0.50,
  tongue: 0.45,
  brain: 0.26,
  kidney: 0.40,
};

// Fixed orientation per organ so each faces the viewer sensibly
const deg = Math.PI / 180;
const rotations = {
  eye: new THREE.Euler(-17 * deg, -120 * deg, -85 * deg),
  heart: new THREE.Euler(0, 80 * deg, 90 * deg),
  tongue: new THREE.Euler(-22 * deg, 0, 0),
  brain: new THREE.Euler(0, -90 * deg, 90 * deg),
  kidney: new THREE.Euler(108 * deg, 180 * deg, 0),
};

// Height of the small mode panel under each organ, just above its control panels.
const MODE_PANEL_HEIGHT = 0.15;

const CREDITS = 'Code by C. Karg from Kainmüller Lab <br>Data by K. Kräker from Müller/Dechend Lab';

/**
 * @param {object} options
 * @param {boolean} options.controls  start with the control panels shown
 */
export function startOrganViewer({ controls = false } = {}) {
  const scene = new THREE.Scene();
  const centers = organCenters(DISTANCE);
  const rotatingGroups = {};   // per organ: user transforms (scale, rotation)
  const volumeMaterials = {};  // per organ, once loaded
  const cmtextures = loadColormaps(GRADIENT_COLORMAPS);
  const loading = createLoadingOverlay(organs);
  let controlsOn = controls;
  let selectedOrgan = START_ORGAN; // the one the desktop view turns to
  const modeDisplays = [];     // GUI controllers showing the mode, kept in sync

  const organParams = {};
  for (const organ of organs) {
    organParams[organ] = {
      threshold: isoThresholds[organ],
      scale: 1,
      rotLR: 0,
      rotUD: 0,
      cut: 0,
      colormap: 1,
      renderStyle: 1,   // 0 MIP, 1 isosurface, 2 volume
      density: 0.25,
    };
  }

  const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.1, 5000);
  camera.position.copy(VR_POSITION);

  addOverheadLight(scene);

  for (const organ of organs) {
    rotatingGroups[organ] = new THREE.Group();
    scene.add(rotatingGroups[organ]);
    loadOrganVolume(organ);
  }

  addCylindricalFloor(scene);

  const renderer = createXRRenderer();
  const controllers = addControllers(scene, renderer);

  const panels = addOrganPanels();
  const desktop = addDesktopControls(camera, renderer, {
    target: centers[selectedOrgan],
    resetTarget: () => centers[selectedOrgan],
  });
  addOrganSelection();
  setControls(controlsOn);
  addCredits(renderer, CREDITS);
  addDesktopHint(renderer);
  resizeWithWindow(camera, renderer);

  // GUI panels need no per-frame update: HTMLMesh redraws itself when the
  // panel's DOM changes.
  startRenderLoop(renderer, scene, camera, {
    onFrame: () => {
      const fading = fadeIn();
      if (!controlsOn) {
        for (const organ of organs) rotatingGroups[organ].rotation.y += ROTATION_SPEED;
      }
      return (!renderer.xr.isPresenting && desktop.controls.update()) || fading;
    },
    alwaysRender: () => !controlsOn, // the organs turn
  });

  // -------------------------------------------------------------------------

  function loadOrganVolume(organ) {
    const url = `../data/${organ}_${FILESUFFIX}.nrrd`;
    const onProgress = (event) => loading.progress(organ, event);
    const onError = (error) => loading.fail(organ, error);
    new NRRDLoader().load(url, (volume) => {
      const sx = volume.xLength;
      const sy = volume.yLength;
      const sz = volume.zLength;
      const texture = createVolumeTexture(volume); // 8-bit, read as 0..1

      const shader = VolumeRenderShader1;
      const uniforms = THREE.UniformsUtils.clone(shader.uniforms);
      uniforms['u_data'].value = texture;
      uniforms['u_size'].value.set(sx, sy, sz);
      uniforms['u_clim'].value.set(0, 1);
      uniforms['u_renderstyle'].value = organParams[organ].renderStyle;
      uniforms['u_density'].value = organParams[organ].density;
      uniforms['u_renderthreshold'].value = organParams[organ].threshold;
      uniforms['u_cmdata'].value = cmtextures[organParams[organ].colormap];

      const geometry = new THREE.BoxGeometry(sx, sy, sz);
      geometry.translate(sx / 2, sy / 2, sz / 2);
      volumeMaterials[organ] = new THREE.ShaderMaterial({
        defines: { MAX_STEPS: volumeStepLimit(sx, sy, sz) },
        uniforms,
        vertexShader: shader.vertexShader,
        fragmentShader: shader.fragmentShader,
        side: THREE.BackSide,
        transparent: true, // MIP fades out where the volume is empty; soft iso edges
      });
      const mesh = new THREE.Mesh(geometry, volumeMaterials[organ]);
      mesh.position.set(-sx / 2, -sy / 2, -sz / 2); // center the box on its group

      // yawGroup: placed on the circle, facing the viewer
      //  └ rotatingGroups[organ]: user scale / rotation
      //     └ placingGroup: fixed per-organ orientation
      //        └ mesh
      const yawGroup = new THREE.Group();
      const placingGroup = new THREE.Group();
      scene.add(yawGroup);
      yawGroup.add(rotatingGroups[organ]);
      rotatingGroups[organ].add(placingGroup);
      placingGroup.add(mesh);

      yawGroup.position.copy(centers[organ]);
      yawGroup.lookAt(VR_POSITION);
      placingGroup.rotation.copy(rotations[organ]);
      // the cut starts on the side facing the viewer in the organ's starting
      // pose (+z of the yaw group) and then stays fixed to the organ
      const towardsViewer = new THREE.Vector3(0, 0, 1).applyQuaternion(placingGroup.quaternion.clone().invert());
      volumeMaterials[organ].uniforms['u_cutnormal'].value.copy(towardsViewer);
      applyOrganTransform(organ);
      volumeMaterials[organ].uniforms['u_fade'].value = 0; // faded in by fadeIn()
      loading.done(organ);
    }, onProgress, onError);
  }

  // Scale and rotation of one organ for the current mode: the sliders' values
  // with controls on; the larger look-only scale, turning about y, with them off.
  function applyOrganTransform(organ) {
    const group = rotatingGroups[organ];
    const params = organParams[organ];
    if (controlsOn) {
      group.scale.setScalar(params.scale * SCALE_COEFF);
      group.rotation.set(params.rotUD * deg, params.rotLR * deg, 0);
    } else {
      group.scale.setScalar(LOOK_SCALE * SCALE_COEFF);
      group.rotation.x = 0;
    }
  }

  // Switch between look-only and controls.
  function setControls(on) {
    controlsOn = on;
    for (const organ of organs) applyOrganTransform(organ);
    panels.refresh();
    for (const display of modeDisplays) display.sync();

    const url = new URL(window.location.href);
    if (on) url.searchParams.set('controls', '1'); else url.searchParams.delete('controls');
    window.history.replaceState(null, '', url);
  }

  // Raise each loaded organ's opacity towards 1 (~0.6 s); true while any fades.
  function fadeIn() {
    let fading = false;
    for (const organ of organs) {
      const fade = volumeMaterials[organ] && volumeMaterials[organ].uniforms['u_fade'];
      if (fade && fade.value < 1) {
        fade.value = Math.min(1, fade.value + 0.03);
        fading = true;
      }
    }
    return fading;
  }

  function setUniform(organ, name, value) {
    if (volumeMaterials[organ]) volumeMaterials[organ].uniforms[name].value = value;
  }

  // In VR, below each organ: a small mode panel (always there), and with
  // controls on, transforms on the right and visualization on the left.
  // On the desktop: the selected organ's transforms and visualization panels,
  // with controls on (the mode is switched in the Organ Selection box there).
  function addOrganPanels() {
    const panels = createPanelDock(renderer, createPanelGroup(scene, renderer, camera, controllers));
    const placement = { distance: 3.5, height: -0.5, scale: 6.0 };
    const sideOffset = 0.75;
    const guiWidth = 250;

    for (const organ of organs) {
      const angle = (organs.indexOf(organ) / organs.length) * Math.PI * 2;
      const params = organParams[organ];

      // Mode switch. A 0/1 slider rather than a checkbox: on a VR panel a
      // click reaches both a checkbox and its label, which toggles it twice.
      const mode = { controls: controlsOn ? 1 : 0 };
      const modeGui = new GUI({ width: guiWidth });
      modeGui.title(organTitles[organ]);
      const modeSlider = modeGui.add(mode, 'controls', 0, 1, 1).name('Controls off <> on')
        .onChange((v) => setControls(v === 1));
      modeDisplays.push({ sync: () => { mode.controls = controlsOn ? 1 : 0; modeSlider.updateDisplay(); } });

      const modeMesh = panels.add(modeGui, { desktop: () => false });
      placePanel(modeMesh, { ...placement, height: MODE_PANEL_HEIGHT, angle });

      const transformsGui = new GUI({ width: guiWidth });
      transformsGui.title(`${organTitles[organ]} - Transforms`);
      transformsGui.add(params, 'scale', 1, 3, 0.1).name('Scale').onChange(() => applyOrganTransform(organ));
      transformsGui.add(params, 'rotLR', -180, 180, 1).name('Rotate Left/Right').onChange(() => applyOrganTransform(organ));
      transformsGui.add(params, 'rotUD', -180, 180, 1).name('Rotate Up/Down').onChange(() => applyOrganTransform(organ));
      transformsGui.add(params, 'cut', 0, 1, 0.01).name('Cut away').onChange((v) => setUniform(organ, 'u_cut', v));

      const dataGui = new GUI({ width: guiWidth });
      dataGui.title(`${organTitles[organ]} - Visualization`);
      dataGui.add(params, 'renderStyle', 0, 2, 1).name('MIP | Iso | Volume').onChange((v) => {
        setUniform(organ, 'u_renderstyle', v);
      });
      dataGui.add(params, 'threshold', 0, 1, 0.01).name('Threshold').onChange((v) => {
        setUniform(organ, 'u_renderthreshold', v);
      });
      dataGui.add(params, 'density', 0.02, 0.5, 0.01).name('Volume Opacity').onChange((v) => {
        setUniform(organ, 'u_density', v);
      });
      addColormapSlider(dataGui, 'Colormap', params.colormap, (id) => {
        params.colormap = id;
        setUniform(organ, 'u_cmdata', cmtextures[id]);
      });

      const shown = {
        vr: () => controlsOn,
        desktop: () => controlsOn && organ === selectedOrgan,
      };
      const transformsMesh = panels.add(transformsGui, shown);
      placePanel(transformsMesh, { ...placement, angle, sideOffset });
      const dataMesh = panels.add(dataGui, shown);
      placePanel(dataMesh, { ...placement, angle, sideOffset: -sideOffset });
    }
    return panels;
  }

  // Desktop-only box: turn the view to another organ, switch the controls.
  function addOrganSelection() {
    const htmlGUI = new GUI({ width: 200 });
    htmlGUI.title('Organ Selection');
    Object.assign(htmlGUI.domElement.style, {
      position: 'absolute',
      left: '50%',
      transform: 'translateX(-50%)',
      top: '100px',
      zIndex: '1000',
    });

    const guiParams = { selectedOrgan };
    htmlGUI.add(guiParams, 'selectedOrgan', Object.keys(organTitles)).name('Organ Selection').onChange((organ) => {
      selectedOrgan = organ;
      desktop.lookAtTarget(centers[organ]);
      panels.refresh();
    });

    const mode = { controls: controlsOn };
    const checkbox = htmlGUI.add(mode, 'controls').name('Controls').onChange((v) => setControls(v));
    modeDisplays.push({ sync: () => { mode.controls = controlsOn; checkbox.updateDisplay(); } });
  }
}

// Organs evenly spaced on a circle of radius `distance` around the viewer, at eye height.
function organCenters(distance) {
  const centers = {};
  for (const organ of organs) {
    const angle = (organs.indexOf(organ) / organs.length) * Math.PI * 2;
    centers[organ] = new THREE.Vector3(Math.sin(angle) * distance, VR_POSITION.y, -Math.cos(angle) * distance);
  }
  return centers;
}
