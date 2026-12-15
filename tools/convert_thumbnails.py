"""Convert full-size thumbnail originals to small .webp files for the site.

The originals (`*thumbnail*.jpg`) live in the untracked raw/ folder, at the same
relative path their .webp goes to in the site, e.g.

    raw/projects/vr_organ/thumbnail.jpg  ->  projects/vr_organ/thumbnail.webp
    raw/transurfia/thumbnail.jpg         ->  transurfia/thumbnail.webp

Run from anywhere: python tools/convert_thumbnails.py
"""
import os
from PIL import Image

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE_DIR = os.path.join(REPO_ROOT, "raw")
MAX_SIZE_KB = 50
QUALITY_STEP = 5


def convert_and_compress_to_webp(input_path, output_path, max_size_kb):
    img = Image.open(input_path).convert("RGB")

    quality = 95
    while quality >= 10:
        img.save(output_path, format="WEBP", quality=quality)
        size_kb = os.path.getsize(output_path) / 1024
        if size_kb <= max_size_kb:
            print(f"✔ Converted {input_path} → {output_path} ({int(size_kb)} KB @ quality={quality})")
            return
        quality -= QUALITY_STEP

    print(f"⚠ Couldn't compress {input_path} below {max_size_kb} KB")


def process_directory(source_dir):
    for root, dirs, files in os.walk(source_dir):
        for filename in files:
            if filename.lower().endswith(".jpg") and "thumbnail" in filename.lower():
                input_path = os.path.join(root, filename)
                rel_dir = os.path.relpath(root, source_dir)
                output_dir = os.path.join(REPO_ROOT, rel_dir)
                os.makedirs(output_dir, exist_ok=True)
                output_path = os.path.join(output_dir, os.path.splitext(filename)[0] + ".webp")
                convert_and_compress_to_webp(input_path, output_path, MAX_SIZE_KB)


if __name__ == "__main__":
    process_directory(SOURCE_DIR)
