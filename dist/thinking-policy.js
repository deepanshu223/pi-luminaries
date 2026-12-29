import { capabilityAllows, THINKING_LEVELS } from "./capability-policy.js";
import { SchedulerStateError, humanFacingText } from "./scheduler-state.js";
export function supportedThinking(model, grants) {
    const levels = model?.thinkingLevels ?? (model?.reasoning === false ? ['off'] : THINKING_LEVELS);
    return THINKING_LEVELS.filter((level) => levels.some((known) => known === level) &&
        (model?.thinkingLevel === undefined || model.thinkingLevel === level) &&
        (grants === undefined || grants.includes(level)));
}
export function thinkingChoices(levels) {
    return `Supported thinking levels within the grants: ${levels.join(', ') || 'none'}.`;
}
export function confirmPiConfiguration(provider, model, thinking, expected) {
    const level = THINKING_LEVELS.find((candidate) => candidate === thinking);
    if (typeof provider !== 'string' || typeof model !== 'string' || !level)
        throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not report its model and thinking level.');
    try {
        humanFacingText(provider, 'provider', 128);
        humanFacingText(model, 'model', 256);
    }
    catch {
        throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not report a valid model identity.');
    }
    if ((expected?.provider !== undefined && provider !== expected.provider) ||
        (expected?.model !== undefined && model !== expected.model))
        throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not confirm the selected model.');
    if (expected?.thinking !== undefined && level !== expected.thinking)
        throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not confirm the selected thinking level.');
    return { provider, model, thinking: level };
}
export function assertConfirmedConfigurationGranted(configuration, grants) {
    if (!capabilityAllows(grants, 'models', `${configuration.provider}/${configuration.model}`))
        throw new SchedulerStateError('runtime_configuration_denied', 'Pi opened a model outside this expert’s grants.');
    if (!capabilityAllows(grants, 'thinking', configuration.thinking))
        throw new SchedulerStateError('runtime_configuration_denied', `Pi resolved thinking to '${configuration.thinking}', which is outside this expert’s grants.`);
}
