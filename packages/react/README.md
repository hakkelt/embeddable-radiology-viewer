# @volview/react

React wrapper for the `<volume-viewer>` custom element.

```tsx
import { VolumeViewer } from "@volview/react";

<VolumeViewer
  source={source}
  comparisonSource={other}
  layout="mpr+3d"
  onRecordingComplete={({ blob, format }) => save(blob, format)}
  style={{ width: "100%", height: 480 }}
/>;
```

Props map to the element's imperative methods (`setSource`, `setComparisonSource` /
`clearComparison`, `setLayout`, `setToolConfig`). Pass a `ref` and read `ref.current.element`
for anything else the element exposes.
