import "@kvaderjs/ui";
import {
	Component,
	CUSTOM_ELEMENTS_SCHEMA,
	type ElementRef,
	EventEmitter,
	Input,
	inject,
	NgZone,
	type OnChanges,
	type OnDestroy,
	type OnInit,
	Output,
	type SimpleChanges,
	ViewChild,
} from "@angular/core";
// Re-exported from the element that dispatches it, so all three wrappers
// describe one event contract rather than three copies of it.
import type {
	KvaderViewerElement,
	LayoutConfig,
	RecordingCompleteDetail,
	ToolbarOptions,
	ToolConfig,
	VolumeSource,
} from "@kvaderjs/ui";
import { applyViewerProps } from "@kvaderjs/ui";

export type { RecordingCompleteDetail };

/**
 * Hand-written Angular wrapper (the committed framework target). The
 * `<kvader-viewer>` element is the implementation; this component maps
 * `@Input`s to its imperative methods and surfaces `kvader-recording-complete`
 * as an `@Output`. The render loop runs outside Angular's zone.
 */
@Component({
	selector: "kvader-viewer",
	standalone: true,
	template: "<kvader-viewer #el></kvader-viewer>",
	// The element carries its own `:host` sizing; the wrapper host just needs
	// to stop being `display: inline` so a consumer's height on it applies.
	styles: [":host { display: block }"],
	schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class KvaderViewerComponent implements OnInit, OnChanges, OnDestroy {
	@Input() source: VolumeSource | null = null;
	@Input() comparisonSource: VolumeSource | null = null;
	@Input() layout?: LayoutConfig;
	@Input() toolConfig?: ToolConfig | "default";
	@Input() toolbar?: ToolbarOptions;

	@Output() recordingComplete = new EventEmitter<RecordingCompleteDetail>();

	@ViewChild("el", { static: true })
	private elRef!: ElementRef<KvaderViewerElement>;

	private readonly zone = inject(NgZone);
	private ready = false;

	private readonly onRecord = (e: Event) => {
		const detail = (e as CustomEvent<RecordingCompleteDetail>).detail;
		this.zone.run(() => this.recordingComplete.emit(detail));
	};

	/** The raw custom element, for imperative use beyond the mapped inputs. */
	get element(): KvaderViewerElement {
		return this.elRef.nativeElement;
	}

	ngOnInit(): void {
		const el = this.elRef.nativeElement;
		el.addEventListener("kvader-recording-complete", this.onRecord);
		this.zone.runOutsideAngular(() => {
			applyViewerProps(el, {
				layout: this.layout,
				toolConfig: this.toolConfig,
				toolbar: this.toolbar,
				source: this.source,
				comparisonSource: this.comparisonSource,
			});
		});
		this.ready = true;
	}

	ngOnChanges(changes: SimpleChanges): void {
		if (!this.ready) return;
		const el = this.elRef.nativeElement;
		// Only the inputs Angular reports as changed are forwarded; what each
		// one does is `applyViewerProps`, shared with the React and Vue wrappers.
		this.zone.runOutsideAngular(() => {
			applyViewerProps(el, {
				...(changes.layout ? { layout: this.layout } : {}),
				...(changes.toolConfig ? { toolConfig: this.toolConfig } : {}),
				...(changes.toolbar ? { toolbar: this.toolbar } : {}),
				...(changes.source ? { source: this.source } : {}),
				...(changes.comparisonSource
					? { comparisonSource: this.comparisonSource }
					: {}),
			});
		});
	}

	ngOnDestroy(): void {
		this.elRef.nativeElement.removeEventListener(
			"kvader-recording-complete",
			this.onRecord,
		);
	}
}
