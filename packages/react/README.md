# @kvaderjs/react

React wrapper for the `<kvader-viewer>` custom element.

```bash
npm install @kvaderjs/react @kvaderjs/core
```

```tsx
import { KvaderViewer } from "@kvaderjs/react";

<KvaderViewer
  source={source}
  comparisonSource={other}
  layout="mpr+3d"
  onRecordingComplete={({ blob, format }) => save(blob, format)}
  style={{ width: "100%", height: 480 }}
/>;
```

Props map to the element's imperative methods (`setSource`, `setComparisonSource` /
`clearComparison`, `setLayout`, `setToolConfig`, `configureToolbar` for `toolbar`). Pass a `ref` and read `ref.current.element`
for anything else the element exposes.
