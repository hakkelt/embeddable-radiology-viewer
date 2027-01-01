const write = (notebook, id, html) => {
	for (const cell of notebook?.cells ?? [])
		for (let i = 0; i < (cell.outputs?.length ?? 0); i++) {
			const output = cell.outputs.get(i);
			if (String(output.data["text/html"]).includes(`id="${id}"`))
				output.setData({ data: { "text/html": html } });
		}
};
const shown = new Set();
export default {
	initialize({ model }) {
		const id = model.get("page_id");
		window.__kvaderChannels ??= {};
		window.__kvaderChannels[id] = (state) => {
			model.set("state", state);
			model.save_changes();
			if (shown.has(id)) return;
			const holder = document.createElement("script");
			holder.type = "application/json";
			holder.id = `kvader-state-${id}`;
			holder.textContent = state.replaceAll("<", "\\u003c");
			write(model.widget_manager?.context?.model, holder.id, holder.outerHTML);
		};
		window.dispatchEvent(new Event("kvader-channel"));
	},
	render({ model }) {
		shown.add(model.get("page_id"));
		model.send({ ready: true });
	},
};
