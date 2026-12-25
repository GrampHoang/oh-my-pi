import { describe, expect, it } from "bun:test";
import { buildParams } from "@oh-my-pi/pi-ai/providers/openai-responses";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Effort } from "@oh-my-pi/pi-catalog/effort";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import type { ModelSpec } from "@oh-my-pi/pi-catalog/types";

const context = { messages: [{ role: "user" as const, content: "hello", timestamp: 0 }] };

function customGrok(id: string, overrides: Partial<ModelSpec<"openai-responses">> = {}) {
	return buildModel({
		id,
		name: id,
		api: "openai-responses",
		provider: "my-gw",
		baseUrl: "https://gateway.example/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 8_192,
		...overrides,
	});
}

function reasoningOf(model: ReturnType<typeof customGrok>, effort: Effort) {
	return buildParams(model, context, { reasoning: effort }, undefined).params.reasoning;
}

describe("custom Grok Responses wire effort (#24390)", () => {
	it.each(["grok", "grok-3", "grok-4", "grok-4.3"] as const)("sends reasoning.effort for custom %s", id => {
		expect(reasoningOf(customGrok(id), Effort.High)).toMatchObject({ effort: "high" });
	});

	it("maps authored xhigh through the Grok lineage effort map", () => {
		const model = customGrok("grok", {
			thinking: { mode: "effort", efforts: [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh] },
		});
		expect(reasoningOf(model, Effort.XHigh)).toMatchObject({ effort: "high" });
	});

	it("omits reasoning.effort when custom compat opts out", () => {
		const model = customGrok("grok", {
			compat: { supportsReasoningEffort: false, omitReasoningEffort: true },
		});
		expect(reasoningOf(model, Effort.High)?.effort).toBeUndefined();
	});

	it("omits reasoning.effort for a custom provider pointed at api.x.ai on grok-4", () => {
		const model = customGrok("grok-4", { baseUrl: "https://api.x.ai/v1" });
		expect(reasoningOf(model, Effort.High)?.effort).toBeUndefined();
	});

	it("keeps bundled xai/grok-4 omitted and bundled xai/grok-4.3 sending", () => {
		expect(reasoningOf(getBundledModel("xai", "grok-4"), Effort.High)?.effort).toBeUndefined();
		expect(reasoningOf(getBundledModel("xai", "grok-4.3"), Effort.High)).toMatchObject({ effort: "high" });
	});
});
