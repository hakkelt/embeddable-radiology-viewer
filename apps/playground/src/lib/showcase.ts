/**
 * Shared control panel for the feature-showcase example pages.
 *
 * Dev/example code only — no `@kvaderjs/ui` runtime dependency. Every showcase
 * page mounts one fixed-position overlay with the same look: a title, a live
 * status line, a row of action buttons/selects, and a scrolling log. The page's
 * `main.ts` wires the buttons to `<kvader-viewer>` calls; this file only draws.
 */

export interface ShowcasePanel {
	/** Replace the one-line status under the title. */
	setStatus(text: string): void;
	/** Prepend a timestamped line to the log (newest first, capped). */
	log(text: string): void;
	/** Append a button to the control row; returns it so callers can disable it. */
	addButton(
		label: string,
		onClick: () => void,
		title?: string,
	): HTMLButtonElement;
	/** Append a labelled `<select>`; returns it for value reads / listeners. */
	addSelect(
		label: string,
		options: (string | { value: string; label: string })[],
		onChange: (value: string) => void,
	): HTMLSelectElement;
	/** Append a labelled checkbox; returns it for `.checked` reads. */
	addCheckbox(
		label: string,
		checked: boolean,
		onChange: (checked: boolean) => void,
	): HTMLInputElement;
	/** Append free-form text / a heading to the control row (line break before it). */
	addNote(text: string): HTMLDivElement;
	readonly root: HTMLDivElement;
}

export interface ShowcaseOptions {
	title: string;
	/** Optional sub-line rendered under the title before the first status. */
	intro?: string;
}

const PANEL_CSS = `
.showcase-panel {
	position: fixed; top: 8px; left: 8px; z-index: 20;
	max-width: 22rem; max-height: calc(100vh - 16px);
	display: flex; flex-direction: column; gap: 6px;
	padding: 10px 12px; border-radius: 8px;
	background: rgba(18, 18, 20, 0.92); color: #e6e6e6;
	font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
	box-shadow: 0 2px 12px rgba(0, 0, 0, 0.5);
}
.showcase-panel h1 { margin: 0; font-size: 13px; font-weight: 600; color: #fff; }
.showcase-panel .showcase-intro { color: #9aa; }
.showcase-panel .showcase-status { color: #6ee787; white-space: pre-wrap; }
.showcase-panel .showcase-controls {
	display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center;
}
.showcase-panel .showcase-controls > .showcase-break { flex-basis: 100%; height: 0; }
.showcase-panel .showcase-note { flex-basis: 100%; color: #9aa; margin-top: 2px; }
.showcase-panel button {
	font: inherit; padding: 2px 8px; border-radius: 5px;
	border: 1px solid #444; background: #2a2a2e; color: #e6e6e6; cursor: pointer;
}
.showcase-panel button:hover { background: #35353a; }
.showcase-panel button:disabled { opacity: 0.4; cursor: default; }
.showcase-panel label { display: inline-flex; gap: 4px; align-items: center; color: #ccc; }
.showcase-panel select, .showcase-panel input[type="text"] {
	font: inherit; background: #2a2a2e; color: #e6e6e6;
	border: 1px solid #444; border-radius: 5px; padding: 1px 4px;
}
.showcase-panel .showcase-log {
	margin-top: 2px; padding-top: 6px; border-top: 1px solid #333;
	overflow: auto; white-space: pre-wrap; color: #bbb; max-height: 40vh;
}
`;

export function mountPanel(opts: ShowcaseOptions): ShowcasePanel {
	if (!document.getElementById("showcase-panel-css")) {
		const style = document.createElement("style");
		style.id = "showcase-panel-css";
		style.textContent = PANEL_CSS;
		document.head.appendChild(style);
	}

	const root = document.createElement("div");
	root.className = "showcase-panel";

	const h1 = document.createElement("h1");
	h1.textContent = opts.title;
	root.appendChild(h1);

	if (opts.intro) {
		const intro = document.createElement("div");
		intro.className = "showcase-intro";
		intro.textContent = opts.intro;
		root.appendChild(intro);
	}

	const status = document.createElement("div");
	status.className = "showcase-status";
	status.textContent = "loading…";
	root.appendChild(status);

	const controls = document.createElement("div");
	controls.className = "showcase-controls";
	root.appendChild(controls);

	const logEl = document.createElement("div");
	logEl.className = "showcase-log";
	logEl.hidden = true;
	root.appendChild(logEl);

	document.body.appendChild(root);

	let lines: string[] = [];

	return {
		root,
		setStatus(text) {
			status.textContent = text;
		},
		log(text) {
			const stamp = new Date().toLocaleTimeString([], { hour12: false });
			lines = [`${stamp}  ${text}`, ...lines].slice(0, 60);
			logEl.textContent = lines.join("\n");
			logEl.hidden = false;
		},
		addButton(label, onClick, title) {
			const b = document.createElement("button");
			b.type = "button";
			b.textContent = label;
			if (title) b.title = title;
			b.addEventListener("click", onClick);
			controls.appendChild(b);
			return b;
		},
		addSelect(label, options, onChange) {
			const wrap = document.createElement("label");
			wrap.textContent = `${label} `;
			const sel = document.createElement("select");
			for (const o of options) {
				const opt = document.createElement("option");
				opt.value = typeof o === "string" ? o : o.value;
				opt.textContent = typeof o === "string" ? o : o.label;
				sel.appendChild(opt);
			}
			sel.addEventListener("change", () => onChange(sel.value));
			wrap.appendChild(sel);
			controls.appendChild(wrap);
			return sel;
		},
		addCheckbox(label, checked, onChange) {
			const wrap = document.createElement("label");
			const box = document.createElement("input");
			box.type = "checkbox";
			box.checked = checked;
			box.addEventListener("change", () => onChange(box.checked));
			wrap.appendChild(box);
			wrap.appendChild(document.createTextNode(` ${label}`));
			controls.appendChild(wrap);
			return box;
		},
		addNote(text) {
			const note = document.createElement("div");
			note.className = "showcase-note";
			note.textContent = text;
			controls.appendChild(note);
			return note;
		},
	};
}

/** Distinct `data-group` values the toolbar is currently rendering, sorted. */
export function toolbarGroups(viewer: HTMLElement): string[] {
	const toolbar = viewer.shadowRoot?.querySelector("volume-toolbar");
	const root = (toolbar as HTMLElement | null)?.shadowRoot;
	if (!root) return [];
	const groups = new Set<string>();
	for (const el of root.querySelectorAll("[data-group]")) {
		const g = el.getAttribute("data-group");
		if (g) groups.add(g);
	}
	return [...groups].sort();
}

/** The `#state=` deep-link payload, or null. Shared by pages that restore state. */
export function stateDeepLink(): string | null {
	return location.hash.startsWith("#state=")
		? location.hash.slice("#state=".length)
		: null;
}
