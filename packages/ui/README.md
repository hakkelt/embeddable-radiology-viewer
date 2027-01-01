# @kvaderjs/ui

The `<kvader-viewer>` element of [kvader](https://hakkelt.github.io/kvader/), an embeddable viewer for
N-dimensional medical image volumes.

```bash
npm install @kvaderjs/ui @kvaderjs/core
```

```ts
import { inlineSourceFromTyped } from "@kvaderjs/core";
import "@kvaderjs/ui";

await document.querySelector("kvader-viewer").setSource(inlineSourceFromTyped(meta, samples));
```

See the [guide](https://hakkelt.github.io/kvader/web) for the methods and events.
