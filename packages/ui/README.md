# @kvader/ui

The `<kvader-viewer>` element of [kvader](https://hakkelt.github.io/kvader/), an embeddable viewer for
N-dimensional medical image volumes.

```bash
npm install @kvader/ui @kvader/core
```

```ts
import { inlineSourceFromTyped } from "@kvader/core";
import "@kvader/ui";

await document.querySelector("kvader-viewer").setSource(inlineSourceFromTyped(meta, samples));
```

See the [guide](https://hakkelt.github.io/kvader/web) for the methods and events.
