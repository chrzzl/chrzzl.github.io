"""Write the viewers' gradient colormaps as 256x1 PNG textures.

Some come from matplotlib, the "custom" ones are defined below as colour stops.
Output: shared/textures/cm_<name>.png. The viewers pick them up through
COLORMAPS in shared/vrScene.js, which must list the same names.

(cm_turbo, cm_inferno, cm_plasma and cm_viridis are older files of the same
kind; cm_random_hue comes from generate_random_colormap.py.)

Run from anywhere: python tools/generate_colormaps.py
"""
import os

import numpy as np
from matplotlib import colormaps
from matplotlib.colors import LinearSegmentedColormap
from PIL import Image

WIDTH = 256
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "shared", "textures")

MATPLOTLIB = {
    "magma": "magma",
    "cividis": "cividis",
    "twilight": "twilight_shifted",
    "cubehelix": "cubehelix",
    "gnuplot2": "gnuplot2",
    "cmrmap": "CMRmap",
    "cool": "cool",
    "hot": "hot",
    "ocean": "ocean",
    "earth": "gist_earth",
    "spectral": "Spectral_r",
}

CUSTOM = {
    "neon": ["#000000", "#3a0ca3", "#f72585", "#ffd6ff", "#4cc9f0"],
    "synthwave": ["#0d0221", "#541388", "#d90368", "#ff7f11", "#ffe74c"],
    "glacier": ["#020b1a", "#0b3c5d", "#1fa2c7", "#9be7ff", "#ffffff"],
    "toxic": ["#000000", "#063b00", "#39ff14", "#ccff00", "#ffffff"],
    "lava": ["#000000", "#5c0000", "#ff2a00", "#ffb000", "#fff5c0"],
}


def save(name, cmap):
    rgb = cmap(np.linspace(0, 1, WIDTH))[:, :3]
    pixels = (rgb * 255 + 0.5).astype(np.uint8)[np.newaxis, :, :]
    path = os.path.join(OUT_DIR, f"cm_{name}.png")
    Image.fromarray(pixels, mode="RGB").save(path)
    print("wrote", os.path.relpath(path))


for name, mpl_name in MATPLOTLIB.items():
    save(name, colormaps[mpl_name])
for name, stops in CUSTOM.items():
    save(name, LinearSegmentedColormap.from_list(name, stops))
