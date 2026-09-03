# @volview/angular

Angular wrapper for the `<volume-viewer>` custom element.

```ts
import { VolumeViewerComponent } from "@volview/angular";

@Component({
  standalone: true,
  imports: [VolumeViewerComponent],
  template: `
    <volview-viewer
      [source]="source"
      [comparisonSource]="other"
      layout="mpr+3d"
      (recordingComplete)="onDone($event)"
    />
  `,
})
export class DemoComponent {}
```

`@Input`s map to the element's imperative methods; every call runs in
`NgZone.runOutsideAngular`. `component.element` is the raw custom element.

Ships plain-`tsc` output (JIT). AOT consumers must recompile from source; ng-packagr
packaging is not yet wired.
