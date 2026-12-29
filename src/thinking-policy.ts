import { capabilityAllows, THINKING_LEVELS, type CapabilityEnvelope, type ThinkingLevel } from './capability-policy.ts';
import { SchedulerStateError, humanFacingText } from './scheduler-state.ts';

export function supportedThinking(
  model: { thinkingLevels?: readonly ThinkingLevel[]; reasoning?: boolean; thinkingLevel?: ThinkingLevel } | undefined,
  grants?: readonly ThinkingLevel[],
): ThinkingLevel[] {
  const levels = model?.thinkingLevels ?? (model?.reasoning === false ? ['off'] : THINKING_LEVELS);
  return THINKING_LEVELS.filter(
    (level) =>
      levels.some((known) => known === level) &&
      (model?.thinkingLevel === undefined || model.thinkingLevel === level) &&
      (grants === undefined || grants.includes(level)),
  );
}

export function thinkingChoices(levels: readonly ThinkingLevel[]): string {
  return `Supported thinking levels within the grants: ${levels.join(', ') || 'none'}.`;
}

export interface ConfirmedPiConfiguration {
  provider: string;
  model: string;
  thinking: ThinkingLevel;
}

export function confirmPiConfiguration(
  provider: unknown,
  model: unknown,
  thinking: unknown,
  expected?: { provider?: string; model?: string; thinking?: string },
): ConfirmedPiConfiguration {
  const level = THINKING_LEVELS.find((candidate) => candidate === thinking);
  if (typeof provider !== 'string' || typeof model !== 'string' || !level)
    throw new SchedulerStateError(
      'runtime_configuration_unconfirmed',
      'Pi did not report its model and thinking level.',
    );
  try {
    humanFacingText(provider, 'provider', 128);
    humanFacingText(model, 'model', 256);
  } catch {
    throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not report a valid model identity.');
  }
  if (
    (expected?.provider !== undefined && provider !== expected.provider) ||
    (expected?.model !== undefined && model !== expected.model)
  )
    throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not confirm the selected model.');
  if (expected?.thinking !== undefined && level !== expected.thinking)
    throw new SchedulerStateError(
      'runtime_configuration_unconfirmed',
      'Pi did not confirm the selected thinking level.',
    );
  return { provider, model, thinking: level };
}

export function assertConfirmedConfigurationGranted(
  configuration: ConfirmedPiConfiguration,
  grants: CapabilityEnvelope,
): void {
  if (!capabilityAllows(grants, 'models', `${configuration.provider}/${configuration.model}`))
    throw new SchedulerStateError('runtime_configuration_denied', 'Pi opened a model outside this expert’s grants.');
  if (!capabilityAllows(grants, 'thinking', configuration.thinking))
    throw new SchedulerStateError(
      'runtime_configuration_denied',
      `Pi resolved thinking to '${configuration.thinking}', which is outside this expert’s grants.`,
    );
}
