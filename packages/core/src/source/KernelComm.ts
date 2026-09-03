/**
 * The transport `KernelSource` talks over — a request/response channel to a
 * live Python (or Julia, phase 7) kernel. Kept host-agnostic on purpose:
 * `@volview/core` must never import `anywidget` or ipywidgets. `@volview/ui`'s
 * widget entry supplies the concrete implementation, mapping this onto
 * anywidget's `model.send` + `msg:custom` + binary buffers.
 */
export interface KernelResponse {
	/** The JSON payload the kernel replied with. */
	data: Record<string, unknown>;
	/** Binary attachments, in the order the kernel sent them. */
	buffers: ArrayBuffer[];
}

export interface KernelComm {
	/**
	 * Send one request and resolve with its matching reply. Implementations
	 * must correlate replies to requests (a monotonic id in `payload._id` is
	 * the convention the widget uses) and reject on `signal` abort.
	 */
	request(
		payload: Record<string, unknown>,
		opts?: { signal?: AbortSignal },
	): Promise<KernelResponse>;
}
