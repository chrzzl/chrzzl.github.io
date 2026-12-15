"""Rewrite the served float32 volumes as 8/16-bit integers, in place.

- organs (values 0..1)        -> uint8, value * 255
- worm raw stack (0..255)     -> uint8
- worm masks (integer labels) -> int16 (StarDist has negative labels) or uint16

Smaller downloads, a quarter (8-bit) or half (16-bit) of the GPU memory, and
8-bit textures filter smoothly on every GPU, unlike float ones. The float
originals are copied to raw/data/float/ first (once), so this can be redone.

Plain NRRD reading/writing (text header + gzip data), no extra packages.
Run from anywhere: python tools/convert_volumes_to_int.py
"""
import glob
import gzip
import os
import shutil

import numpy as np

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
BACKUP = os.path.join(ROOT, "raw", "data", "float")

NRRD_TYPES = {np.uint8: "uint8", np.uint16: "uint16", np.int16: "int16"}


def read_nrrd(path):
    data = open(path, "rb").read()
    end = data.index(b"\n\n")
    fields = dict(line.split(": ", 1) for line in data[:end].decode().splitlines()[1:]
                  if ": " in line and not line.startswith("#"))
    assert fields["type"] == "float" and fields["encoding"] == "gzip", (path, fields)
    sizes = [int(s) for s in fields["sizes"].split()]
    values = np.frombuffer(gzip.decompress(data[end + 2:]), dtype="<f4")
    assert values.size == np.prod(sizes), path
    return values, sizes


def write_nrrd(path, values, sizes):
    header = (
        "NRRD0004\n"
        f"type: {NRRD_TYPES[values.dtype.type]}\n"
        "dimension: 3\n"
        f"sizes: {' '.join(map(str, sizes))}\n"
        "endian: little\n"
        "encoding: gzip\n\n"
    )
    with open(path, "wb") as f:
        f.write(header.encode())
        f.write(gzip.compress(values.astype(values.dtype.newbyteorder("<")).tobytes(), compresslevel=9))


def convert(path):
    rel = os.path.relpath(path, os.path.join(ROOT, "data"))
    backup = os.path.join(BACKUP, rel)
    if not os.path.exists(backup):
        os.makedirs(os.path.dirname(backup), exist_ok=True)
        shutil.copy2(path, backup)
    values, sizes = read_nrrd(backup)  # always from the float original

    if "mask" in os.path.basename(path):
        assert np.all(values == np.round(values)), f"{rel}: labels are not integers"
        dtype = np.int16 if values.min() < 0 else np.uint16
        info = np.iinfo(dtype)
        assert info.min <= values.min() and values.max() <= info.max, rel
        out = values.astype(dtype)
    elif values.max() <= 1.0:
        out = np.round(values * 255).astype(np.uint8)   # organs, normalized
    else:
        out = np.round(np.clip(values, 0, 255)).astype(np.uint8)  # worm raw stack

    write_nrrd(path, out, sizes)
    print(f"{rel}: {out.dtype}, {os.path.getsize(backup) / 1e6:.1f} MB -> {os.path.getsize(path) / 1e6:.1f} MB")


for path in sorted(glob.glob(os.path.join(ROOT, "data", "*.nrrd")) + glob.glob(os.path.join(ROOT, "data", "worms", "*.nrrd"))):
    convert(path)
