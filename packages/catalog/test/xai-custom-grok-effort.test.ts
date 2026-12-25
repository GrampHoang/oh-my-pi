import { describe, expect, it } from "bun:test";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Effort } from "@oh-my-pi/pi-catalog/effort";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import type { ModelSpec } from "@oh-my-pi/pi-catalog/types";
import { fixtureModel } from "./helpers/ucatalog1";

const GATEWAY = "https://gateway.example/v1";
const XAI_URL = "https://api.x.ai/v1";

function customGrok(id: string, overrides: Partial<ModelSpec<"openai-responses">> = {}) {
	return buildModel(
		fixtureModel(id, "openai-responses", "my-gw", {
			baseUrl: GATEWAY,
			reasoning: true,
			...overrides,
		}),
	);
}

describe("custom Grok reasoning effort on openai-responses (#24390)", () => {
	it.each(["grok", "grok-3", "grok-4"] as const)("exposes effort levels for custom %s on an unknown gateway", id => {
		const model = customGrok(id);
		expect(getSupportedEfforts(model)).toEqual([
			Effort.Minimal,
			Effort.Low,
			Effort.Medium,
			Effort.High,
			Effort.XHigh,
		]);
		expect(model.compat).toMatchObject({ supportsReasoningEffort: true, omitReasoningEffort: false });
	});

	it("keeps authored efforts on custom grok with explicit thinking", () => {
		const efforts = [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh];
		const model = customGrok("grok", { thinking: { mode: "effort", efforts } });
		expect(getSupportedEfforts(model)).toEqual(efforts);
		expect(model.thinking?.efforts).toEqual(efforts);
	});

	it("still sends effort for custom grok-4.3", () => {
		const model = customGrok("grok-4.3");
		expect(getSupportedEfforts(model)).toEqual([
			Effort.Minimal,
			Effort.Low,
			Effort.Medium,
			Effort.High,
			Effort.XHigh,
		]);
		expect(model.compat).toMatchObject({ supportsReasoningEffort: true, omitReasoningEffort: false });
	});

	it("honors an explicit custom compat opt-out", () => {
		const model = customGrok("grok", {
			compat: { supportsReasoningEffort: false, omitReasoningEffort: true },
		});
		expect(getSupportedEfforts(model)).toEqual([]);
		expect(model.thinking).toBeUndefined();
		expect(model.compat).toMatchObject({ supportsReasoningEffort: false, omitReasoningEffort: true });
	});

	it("still omits effort for a custom provider pointed at api.x.ai on grok-4", () => {
		const model = customGrok("grok-4", { baseUrl: XAI_URL });
		expect(getSupportedEfforts(model)).toEqual([]);
		expect(model.compat).toMatchObject({ supportsReasoningEffort: false, omitReasoningEffort: true });
	});

	it("still omits bundled xai/grok-4 and still sends bundled xai/grok-4.3", () => {
		const dialLess = getBundledModel<"openai-responses">("xai", "grok-4");
		const dialed = getBundledModel<"openai-responses">("xai", "grok-4.3");
		expect(getSupportedEfforts(dialLess)).toEqual([]);
		expect(dialLess.compat).toMatchObject({ supportsReasoningEffort: false, omitReasoningEffort: true });
		expect(getSupportedEfforts(dialed)).toEqual([Effort.Minimal, Effort.Low, Effort.Medium, Effort.High]);
		expect(dialed.compat).toMatchObject({ supportsReasoningEffort: true, omitReasoningEffort: false });
	});
});
