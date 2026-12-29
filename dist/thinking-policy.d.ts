import { type CapabilityEnvelope, type ThinkingLevel } from './capability-policy.ts';
export declare function supportedThinking(model: {
    thinkingLevels?: readonly ThinkingLevel[];
    reasoning?: boolean;
    thinkingLevel?: ThinkingLevel;
} | undefined, grants?: readonly ThinkingLevel[]): ThinkingLevel[];
export declare function thinkingChoices(levels: readonly ThinkingLevel[]): string;
export interface ConfirmedPiConfiguration {
    provider: string;
    model: string;
    thinking: ThinkingLevel;
}
export declare function confirmPiConfiguration(provider: unknown, model: unknown, thinking: unknown, expected?: {
    provider?: string;
    model?: string;
    thinking?: string;
}): ConfirmedPiConfiguration;
export declare function assertConfirmedConfigurationGranted(configuration: ConfirmedPiConfiguration, grants: CapabilityEnvelope): void;
