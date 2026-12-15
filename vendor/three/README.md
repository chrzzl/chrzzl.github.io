# three.js (vendored subset)

Only the files the pages in this repository actually load, copied from the
three.js repository at revision **r173dev** (the `REVISION` in
`three.core.js`). Everything else of three.js was removed.

- `three.module.js`, `three.core.js`: the WebGL build (`three.module.js`
  imports `three.core.js`).
- `addons/`: a subset of three's `examples/jsm/`, with its folder layout kept
  so the addons' relative imports between each other still resolve.

Pages map the bare specifiers in their import map:

```html
<script type="importmap">
  {
    "imports": {
      "three": "../../vendor/three/three.module.js",
      "three/addons/": "../../vendor/three/addons/"
    }
  }
</script>
```

To use another addon, copy it (and whatever it imports) from the matching
three.js release into `addons/` at the same relative path.

License: MIT, see [LICENSE](LICENSE).
