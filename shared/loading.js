// Loading overlay for the volume viewers: a progress bar while the volumes
// download, and an error message that stays on screen if one fails.
// Styled in base.css (#loading).

/**
 * @param {string[]} names  one entry per file to load
 * @returns {{ progress(name: string, event: ProgressEvent): void,
 *             done(name: string): void,
 *             fail(name: string, error: unknown): void }}
 */
export function createLoadingOverlay(names) {
  const el = document.createElement('div');
  el.id = 'loading';
  el.innerHTML = '<div class="label"></div><div class="bar"><div class="fill"></div></div><div class="error"></div>';
  document.body.appendChild(el);

  const label = el.querySelector('.label');
  const fill = el.querySelector('.fill');
  const errorBox = el.querySelector('.error');

  // per file: share of its download done (0..1, when the size is known),
  // bytes received, and whether it is fully loaded and parsed
  const files = Object.fromEntries(names.map((n) => [n, { fraction: 0, bytes: 0, done: false }]));
  let failed = false;

  function render() {
    const all = Object.values(files);
    const doneCount = all.filter((f) => f.done).length;
    const megabytes = all.reduce((sum, f) => sum + f.bytes, 0) / 1e6;
    const fraction = all.reduce((sum, f) => sum + (f.done ? 1 : f.fraction), 0) / all.length;

    fill.style.width = `${Math.round(fraction * 100)}%`;
    label.textContent = `Loading volumes: ${doneCount} of ${all.length} (${megabytes.toFixed(1)} MB)`;

    if (doneCount === all.length && !failed) {
      el.classList.add('finished');
      setTimeout(() => el.remove(), 600); // after the fade-out in base.css
    }
  }

  render();

  return {
    progress(name, event) {
      files[name].bytes = event.loaded;
      // without a known total (e.g. compressed transfer) only the byte count moves
      if (event.lengthComputable && event.total > 0) files[name].fraction = event.loaded / event.total;
      render();
    },
    done(name) {
      files[name].done = true;
      render();
    },
    fail(name, error) {
      failed = true;
      el.classList.add('failed');
      const reason = error instanceof Error ? error.message : String(error);
      const line = document.createElement('div');
      line.textContent = `Could not load ${name}: ${reason}`;
      errorBox.appendChild(line);
      console.error(`Could not load ${name}`, error);
    },
  };
}
