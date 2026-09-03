import { type ProjectRequest, type ProjectResponse, project } from "./project";

self.onmessage = (event: MessageEvent<ProjectRequest>) => {
	const { id, repr, samples } = event.data;
	const t0 = performance.now();
	const result = project(new Float32Array(samples), repr);
	const workerMs = performance.now() - t0;
	const response: ProjectResponse = {
		id,
		repr,
		result: result.buffer as ArrayBuffer,
		workerMs,
	};
	(self as unknown as Worker).postMessage(response, [response.result]);
};
