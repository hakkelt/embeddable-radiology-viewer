# @kvaderjs/core

The headless part of [kvader](https://hakkelt.github.io/kvader/), an embeddable viewer for N-dimensional medical
image volumes: data sources, loading, playback, view state, and everything that talks to cornerstone3D.

```bash
npm install @kvaderjs/core
```

Most apps want [`@kvaderjs/ui`](https://www.npmjs.com/package/@kvaderjs/ui), and take only the data sources
(`inlineSourceFromTyped`, `HttpSource`) from here.
