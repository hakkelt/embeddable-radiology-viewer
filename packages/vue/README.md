# @kvaderjs/vue

Vue 3 wrapper for the `<kvader-viewer>` custom element.

```bash
npm install @kvaderjs/vue @kvaderjs/core
```

```vue
<script setup lang="ts">
import { KvaderViewer } from "@kvaderjs/vue";
</script>

<template>
  <KvaderViewer
    :source="source"
    :comparison-source="other"
    layout="mpr+3d"
    @recording-complete="onDone"
  />
</template>
```

Props map to the element's imperative methods; `:toolbar` takes the options of `configureToolbar`. `expose({ element })` gives the raw element via a
template ref. Templating `<kvader-viewer>` directly still needs
`compilerOptions.isCustomElement` in your build; this component does not.
