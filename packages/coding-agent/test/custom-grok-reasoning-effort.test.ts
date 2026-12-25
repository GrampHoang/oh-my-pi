import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Effort, type FetchImpl } from "@oh-my-pi/pi-ai";
import { streamSimple } from "@oh-my-pi/pi-ai/stream";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import type { Model } from "@oh-my-pi/pi-catalog/types";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { resetSettingsForTest } from "@oh-my-pi/pi-coding-agent/config/settings";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { removeSyncWithRetries, Snowflake } from "@oh-my-pi/pi-utils";

const AUTHORED_EFFORTS = [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh] as const;

function responsesSse(): Response {
	const events = [
		{ type: "response.created", response: { id: "resp_grok", status: "in_progress" } },
		{
			type: "response.output_item.done",
			output_index: 0,
			item: {
				type: "message",
				role: "assistant",
				status: "completed",
				content: [{ type: "output_text", text: "ok" }],
			},
		},
		{ type: "response.completed", response: { id: "resp_grok", status: "completed", usage: { total_tokens: 2 } } },
	];
	return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

describe("custom models.yml Grok reasoning effort (#24390)", () => {
	let tempDir: string;
	let authStorage: AuthStorage;
	let server: ReturnType<typeof Bun.serve> | undefined;
	const bodies: Record<string, unknown>[] = [];

	beforeEach(async () => {
		resetSettingsForTest();
		tempDir = path.join(os.tmpdir(), `pi-test-custom-grok-effort-${Snowflake.next()}`);
		fs.mkdirSync(tempDir, { recursive: true });
		authStorage = await AuthStorage.create(":memory:", { copilotBillingProbe: false });
		bodies.length = 0;
		server = Bun.serve({
			port: 0,
			async fetch(req) {
				bodies.push((await req.json()) as Record<string, unknown>);
				return responsesSse();
			},
		});
	});

	afterEach(() => {
		server?.stop(true);
		server = undefined;
		resetSettingsForTest();
		authStorage.close();
		removeSyncWithRetries(tempDir);
	});

	function gatewayUrl(): string {
		if (!server) throw new Error("mock server is not running");
		return `http://127.0.0.1:${server.port}/v1`;
	}

	async function loadRegistry(models: Array<Record<string, unknown>>, baseUrl = gatewayUrl()): Promise<ModelRegistry> {
		const modelsPath = path.join(tempDir, "models.yml");
		await Bun.write(
			modelsPath,
			Bun.YAML.stringify({
				providers: {
					"my-gw": {
						baseUrl,
						api: "openai-responses",
						apiKey: "TEST_KEY",
						models,
					},
				},
			}),
		);
		return new ModelRegistry(authStorage, modelsPath);
	}

	async function sendEffort(model: Model, effort: Effort): Promise<Record<string, unknown>> {
		bodies.length = 0;
		await streamSimple(
			model,
			{ messages: [{ role: "user", content: "hello", timestamp: 0 }] },
			{ apiKey: "TEST_KEY", reasoning: effort },
		).result();
		const body = bodies[0];
		if (!body) throw new Error("mock server received no request");
		return body;
	}

	test("custom grok with reasoning true exposes efforts and sends reasoning.effort", async () => {
		const registry = await loadRegistry([{ id: "grok", reasoning: true }]);
		const model = registry.find("my-gw", "grok");
		if (!model) throw new Error("expected custom grok");
		expect(getSupportedEfforts(model)).toEqual([
			Effort.Minimal,
			Effort.Low,
			Effort.Medium,
			Effort.High,
			Effort.XHigh,
		]);
		const body = await sendEffort(model, Effort.High);
		expect(body.reasoning).toMatchObject({ effort: "high" });
	});

	test("custom grok with explicit thinking keeps authored efforts and sends mapped effort", async () => {
		const registry = await loadRegistry([
			{
				id: "grok",
				reasoning: true,
				thinking: { mode: "effort", efforts: [...AUTHORED_EFFORTS] },
			},
		]);
		const model = registry.find("my-gw", "grok");
		if (!model) throw new Error("expected custom grok");
		expect(getSupportedEfforts(model)).toEqual([...AUTHORED_EFFORTS]);
		const body = await sendEffort(model, Effort.XHigh);
		expect(body.reasoning).toMatchObject({ effort: "high" });
	});

	test.each(["grok-3", "grok-4"] as const)("custom %s on an unknown gateway matches grok", async id => {
		const registry = await loadRegistry([
			{ id: "grok", reasoning: true },
			{ id, reasoning: true },
		]);
		const grok = registry.find("my-gw", "grok");
		const other = registry.find("my-gw", id);
		if (!grok || !other) throw new Error(`expected custom grok and ${id}`);
		expect(getSupportedEfforts(other)).toEqual(getSupportedEfforts(grok));
		expect(other.compat).toMatchObject({
			supportsReasoningEffort:
				grok.compat && "supportsReasoningEffort" in grok.compat ? grok.compat.supportsReasoningEffort : undefined,
			omitReasoningEffort:
				grok.compat && "omitReasoningEffort" in grok.compat ? grok.compat.omitReasoningEffort : undefined,
		});
		const body = await sendEffort(other, Effort.High);
		expect(body.reasoning).toMatchObject({ effort: "high" });
	});

	test("custom grok-4.3 still sends effort", async () => {
		const registry = await loadRegistry([{ id: "grok-4.3", reasoning: true }]);
		const model = registry.find("my-gw", "grok-4.3");
		if (!model) throw new Error("expected custom grok-4.3");
		expect(getSupportedEfforts(model)).toEqual([
			Effort.Minimal,
			Effort.Low,
			Effort.Medium,
			Effort.High,
			Effort.XHigh,
		]);
		const body = await sendEffort(model, Effort.High);
		expect(body.reasoning).toMatchObject({ effort: "high" });
	});

	test("custom compat opt-out still omits reasoning.effort", async () => {
		const registry = await loadRegistry([
			{
				id: "grok",
				reasoning: true,
				compat: { supportsReasoningEffort: false, omitReasoningEffort: true },
			},
		]);
		const model = registry.find("my-gw", "grok");
		if (!model) throw new Error("expected custom grok");
		expect(getSupportedEfforts(model)).toEqual([]);
		const body = await sendEffort(model, Effort.High);
		expect(body.reasoning).not.toEqual(expect.objectContaining({ effort: "high" }));
		expect((body.reasoning as { effort?: string } | undefined)?.effort).toBeUndefined();
	});

	test("custom provider pointed at api.x.ai still omits on grok-4", async () => {
		const registry = await loadRegistry([{ id: "grok-4", reasoning: true }], "https://api.x.ai/v1");
		const model = registry.find("my-gw", "grok-4");
		if (!model) throw new Error("expected custom grok-4");
		expect(getSupportedEfforts(model)).toEqual([]);
		expect(model.compat).toMatchObject({ supportsReasoningEffort: false, omitReasoningEffort: true });

		const captured: Record<string, unknown>[] = [];
		const fetch: FetchImpl = async (_input, init) => {
			captured.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return responsesSse();
		};
		await streamSimple(
			model,
			{ messages: [{ role: "user", content: "hello", timestamp: 0 }] },
			{ apiKey: "TEST_KEY", reasoning: Effort.High, fetch },
		).result();
		expect((captured[0]?.reasoning as { effort?: string } | undefined)?.effort).toBeUndefined();
	});

	test("bundled xai/grok-4 still omits and bundled xai/grok-4.3 still sends", async () => {
		const dialLess = getBundledModel<"openai-responses">("xai", "grok-4");
		const dialed = getBundledModel<"openai-responses">("xai", "grok-4.3");
		expect(getSupportedEfforts(dialLess)).toEqual([]);
		expect(getSupportedEfforts(dialed)).toEqual([Effort.Minimal, Effort.Low, Effort.Medium, Effort.High]);

		const captured: Record<string, unknown>[] = [];
		const fetch: FetchImpl = async (_input, init) => {
			captured.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return responsesSse();
		};
		const context = { messages: [{ role: "user" as const, content: "hello", timestamp: 0 }] };
		await streamSimple(dialLess, context, { apiKey: "TEST_KEY", reasoning: Effort.High, fetch }).result();
		expect((captured[0]?.reasoning as { effort?: string } | undefined)?.effort).toBeUndefined();
		captured.length = 0;
		await streamSimple(dialed, context, { apiKey: "TEST_KEY", reasoning: Effort.High, fetch }).result();
		expect(captured[0]?.reasoning).toMatchObject({ effort: "high" });
	});
});
