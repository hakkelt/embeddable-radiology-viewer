import "@volview/ui";
import type {
	LayoutConfig,
	ToolConfig,
	VolumeSource,
} from "@volview/ui";
import type { VolumeViewerElement } from "@volview/ui";
import {
	Component,
	CUSTOM_ELEMENTS_SCHEMA,
	ElementRef,
	EventEmitter,
	inject,
	Input,
	NgZone,
	type OnChanges,
	type OnDestroy,
	type OnInit,
	Output,
	type SimpleChanges,
	ViewChild,
} from "@angular/core";

export interface RecordingCompleteDetail {
	blob: Blob;
	format: "apng" | "webm";
}

/**
 * Hand-written Angular wrapper (the committed framework target). The
 * `<volume-viewer>` element is the implementation; this component maps
 * `@Input`s to its imperative methods and surfaces `vv-recording-complete`
 * as an `@Output`. The render loop runs outside Angular's zone.
 */
@Component({
	selector: "volview-viewer",
	standalone: true,
	template: "<volume-viewer #el></volume-viewer>",
	// The element carries its own `:host` sizing; the wrapper host just needs
	// to stop being `display: inline` so a consumer's height on it applies.
	styles: [":host { display: block }"],
	schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class VolumeViewerComponent
	implements OnInit, OnChanges, OnDestroy
{
	@Input() source: VolumeSource | null = null;
	@Input() comparisonSource: VolumeSource | null = null;
	@Input() layout?: LayoutConfig;
	@Input() toolConfig?: ToolConfig | "default";

	@Output() recordingComplete = new EventEmitter<RecordingCompleteDetail>();

	@ViewChild("el", { static: true })
	private elRef!: ElementRef<VolumeViewerElement>;

	private readonly zone = inject(NgZone);
	private ready = false;

	private readonly onRecord = (e: Event) => {
		const detail = (e as CustomEvent<RecordingCompleteDetail>).detail;
		this.zone.run(() => this.recordingComplete.emit(detail));
	};

	/** The raw custom element, for imperative use beyond the mapped inputs. */
	get element(): VolumeViewerElement {
		return this.elRef.nativeElement;
	}

	ngOnInit(): void {
		const el = this.elRef.nativeElement;
		el.addEventListener("vv-recording-complete", this.onRecord);
		this.zone.runOutsideAngular(() => {
			if (this.layout !== undefined) el.setLayout(this.layout);
			if (this.toolConfig !== undefined) el.setToolConfig(this.toolConfig);
			if (this.source) void el.setSource(this.source);
			if (this.comparisonSource)
				void el.setComparisonSource(this.comparisonSource);
		});
		this.ready = true;
	}

	ngOnChanges(changes: SimpleChanges): void {
		if (!this.ready) return;
		const el = this.elRef.nativeElement;
		this.zone.runOutsideAngular(() => {
			if (changes["layout"] && this.layout !== undefined)
				el.setLayout(this.layout);
			if (changes["toolConfig"] && this.toolConfig !== undefined)
				el.setToolConfig(this.toolConfig);
			if (changes["source"] && this.source) void el.setSource(this.source);
			if (changes["comparisonSource"]) {
				if (this.comparisonSource)
					void el.setComparisonSource(this.comparisonSource);
				else el.clearComparison();
			}
		});
	}

	ngOnDestroy(): void {
		this.elRef.nativeElement.removeEventListener(
			"vv-recording-complete",
			this.onRecord,
		);
	}
}
