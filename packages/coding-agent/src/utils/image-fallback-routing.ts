/**
 * Shared routing for image descriptions and `read <image>?q=`.
 *
 * `images.fallbackRouting` is the unified control:
 * - `configured` (default): only `@vision`, `@default`, and the active model
 * - `ask`: configured first, then confirm a catalog fallback in the TUI
 * - `auto`: configured first, then the cheapest allowed vision model
 *
 * Legacy `images.questionRouting` and `images.describeForTextModels` still map
 * when the new key is unset.
 */
import { sendsImageInputOnWire } from "@oh-my-pi/pi-ai/providers/vision-guard";
import type { Api, Model } from "@oh-my-pi/pi-ai";
import { getEffectiveTokenCost, getModelPricingStatus } from "@oh-my-pi/pi-catalog/models";
import { prompt } from "@oh-my-pi/pi-utils";
import { cfgOffline } from "../config/auxiliary-model-policy";
import type { ModelRegistry } from "../config/model-registry";
import {
	filterAvailableModelsByEnabledPatterns,
	getModelMatchPreferences,
	resolveAllowedModels,
} from "../config/model-resolver";
import { cfgEnabledModels } from "../config/model-settings";
import type { Settings } from "../config/settings";
import { cfgImagesDescribeForTextModels, cfgImagesFallbackRouting } from "../session/settings";
import { cfgImagesQuestionRouting } from "../tools/settings";
import confirmTemplate from "../prompts/tools/image-fallback-confirm.md" with { type: "text" };
import noticeTemplate from "../prompts/tools/image-fallback-notice.md" with { type: "text" };

export type ImageFallbackRouting = "configured" | "ask" | "auto";
export type ImageQuestionRouting = ImageFallbackRouting | "active";

export type ImageFallbackRegistry = Pick<ModelRegistry, "getAvailable" | "getAvailableForProviders">;

/** Interactive consent and notice hooks for `ask` / billed-model visibility. */
export interface ImageFallbackConsent {
	hasUI: boolean;
	confirm?: (title: string, message: string) => Promise<boolean>;
	notify?: (message: string) => void;
}

function settingIsConfigured(settings: Settings, setting: Parameters<Settings["getProvenance"]>[0]): boolean {
	return settings.getProvenance(setting) !== "default";
}

/**
 * Effective unified routing. An explicit `images.fallbackRouting` wins.
 * Otherwise legacy keys map: `questionRouting: auto` or
 * `describeForTextModels: true` restore catalog search; anything else stays
 * fail-closed `configured`.
 */
export function resolveImagesFallbackRouting(settings: Settings): ImageFallbackRouting {
	if (settingIsConfigured(settings, cfgImagesFallbackRouting)) {
		return cfgImagesFallbackRouting.get(settings);
	}
	if (settingIsConfigured(settings, cfgImagesQuestionRouting) && cfgImagesQuestionRouting.get(settings) === "auto") {
		return "auto";
	}
	if (
		settingIsConfigured(settings, cfgImagesDescribeForTextModels) &&
		cfgImagesDescribeForTextModels.get(settings) === true
	) {
		return "auto";
	}
	return "configured";
}

/** Question-path routing, keeping legacy `images.questionRouting: active`. */
export function resolveImageQuestionRouting(settings: Settings): ImageQuestionRouting {
	if (
		!settingIsConfigured(settings, cfgImagesFallbackRouting) &&
		settingIsConfigured(settings, cfgImagesQuestionRouting) &&
		cfgImagesQuestionRouting.get(settings) === "active"
	) {
		return "active";
	}
	return resolveImagesFallbackRouting(settings);
}

/**
 * Candidate pool for image fallback: credentialed models, scoped by
 * `enabledModels`, and held to the active provider in offline mode.
 */
export async function resolveImageFallbackModels(
	registry: ImageFallbackRegistry,
	settings: Settings,
	options: { offline: boolean; activeProvider?: string },
): Promise<Model<Api>[]> {
	if (options.offline) {
		if (!options.activeProvider) return [];
		const available = registry.getAvailableForProviders(new Set([options.activeProvider]));
		const patterns = cfgEnabledModels.get(settings);
		if (!patterns || patterns.length === 0) return available;
		return filterAvailableModelsByEnabledPatterns(available, patterns, settings);
	}
	return resolveAllowedModels(registry, settings, getModelMatchPreferences(settings));
}

/**
 * Price used to rank vision fallbacks. Declared free/included rows and
 * zero-cost local rows without a rate card both rank as 0, so they beat paid
 * models instead of losing as "unknown".
 */
export function visionFallbackPrice(model: Model<Api>): number {
	const status = getModelPricingStatus(model);
	if (status === "free" || status === "included") return 0;
	const cost = getEffectiveTokenCost(model.cost);
	const price = cost.input + cost.output;
	if (price === 0) return 0;
	if (status === "unknown" || status === "variable") return Number.POSITIVE_INFINITY;
	return price;
}

/** Cheapest vision-capable model in `models`, or the first vision model if none are priced. */
export function selectCheapestVisionModel(models: readonly Model<Api>[]): Model<Api> | undefined {
	let cheapest: Model<Api> | undefined;
	let cheapestPrice = Number.POSITIVE_INFINITY;
	let firstImageModel: Model<Api> | undefined;
	for (const model of models) {
		if (!sendsImageInputOnWire(model)) continue;
		firstImageModel ??= model;
		const price = visionFallbackPrice(model);
		if (price < cheapestPrice) {
			cheapest = model;
			cheapestPrice = price;
		}
	}
	return cheapest ?? firstImageModel;
}

export function billedModelId(model: Model<Api>): string {
	return `${model.provider}/${model.id}`;
}

export function imageFallbackNotice(purpose: string, model: Model<Api>): string {
	return prompt.render(noticeTemplate, { purpose, model: billedModelId(model) }).trim();
}

export function imageFallbackConfirmMessage(purpose: string, model: Model<Api>): string {
	return prompt.render(confirmTemplate, { purpose, model: billedModelId(model) }).trim();
}

/**
 * Authorize a catalog fallback after configured roles cannot see images.
 * `auto` proceeds; `ask` confirms in the TUI and fails closed without UI;
 * `configured` never reaches here.
 */
export async function authorizeImageFallback(
	routing: ImageFallbackRouting,
	model: Model<Api>,
	purpose: string,
	consent: ImageFallbackConsent | undefined,
): Promise<boolean> {
	if (routing === "auto") return true;
	if (routing !== "ask") return false;
	if (!consent?.hasUI || !consent.confirm) return false;
	return consent.confirm("Use another vision model?", imageFallbackConfirmMessage(purpose, model));
}

export function notifyBilledVisionModel(
	consent: ImageFallbackConsent | undefined,
	purpose: string,
	model: Model<Api>,
): void {
	consent?.notify?.(imageFallbackNotice(purpose, model));
}

export function isOfflineMode(settings: Settings): boolean {
	return cfgOffline.get(settings);
}
