# @volview/vue

Vue 3 wrapper for the `<volume-viewer>` custom element.

```vue
<script setup lang="ts">
import { VolumeViewer } from "@volview/vue";
</script>

<template>
  <VolumeViewer
    :source="source"
    :comparison-source="other"
    layout="mpr+3d"
    @recording-complete="onDone"
  />
</template>
```

Props map to the element's imperative methods. `expose({ element })` gives the raw element via a
template ref. Templating `<volume-viewer>` directly still needs
`compilerOptions.isCustomElement` in your build; this component does not.
