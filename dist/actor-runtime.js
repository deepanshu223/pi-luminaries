import { hostname } from 'node:os';
import { applyAssistantStreamEvent, assistantSnapshotEvent } from "./assistant-stream.js";
import { childInputCommand } from "./child-input.js";
import { ModelBoundaryTracker } from "./model-boundary-tracker.js";
import { LUMINARIES_IDENTITY } from "./product-identity.js";
import { PiRpcCommandError, PiRpcProcess, PiRpcTransportError, buildPrivateSessionLaunch, } from "./pi-rpc.js";
import { processAlive } from "./process-liveness.js";
import { validatePhysicalSessionNamespace } from "./private-path-policy.js";
import { SchedulerStateError, SchedulerStore } from "./scheduler-store.js";
import { agentRuntimeState, directMailboxRecords, isRecord } from "./scheduler-state.js";
import { THINKING_LEVELS } from "./capability-policy.js";
import { confirmPiConfiguration } from "./thinking-policy.js";
const DEFAULT_TIMEOUT_MS = 120_000;
const CLOSE_DEADLINE_MS = 5_000;
const MAX_DIAGNOSTICS = 32;
const MAX_UI_NOTICES = 32;
function confirmedState(state, expected) {
    const model = isRecord(state.model) ? state.model : undefined;
    return confirmPiConfiguration(model?.provider, model?.id, state.thinkingLevel, expected);
}
function deferred() {
    let resolveValue = () => undefined;
    const promise = new Promise((resolve) => {
        resolveValue = resolve;
    });
    return { promise, resolve: resolveValue };
}
function errorOf(value) {
    return value instanceof Error ? value : new Error(String(value));
}
function startupFailure(error, rpc, checkingState) {
    if (error instanceof SchedulerStateError)
        return error;
    if (error instanceof PiRpcTransportError && error.kind === 'timeout')
        return new SchedulerStateError('runtime_start_state_timeout', 'Pi did not answer the initial RPC state request');
    const child = rpc?.process;
    if ((error instanceof PiRpcTransportError && error.kind === 'exited') ||
        (child && (child.exitCode !== null || child.signalCode !== null)))
        return new SchedulerStateError('runtime_start_exited', 'Pi exited before RPC readiness');
    return checkingState
        ? new SchedulerStateError('runtime_start_state_invalid', 'Pi did not confirm a usable private session over RPC')
        : new SchedulerStateError('runtime_start_failed', 'The Pi process could not be launched');
}
function recordOf(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value))
        : undefined;
}
function cancelledExtensionUiRequest(value) {
    const record = recordOf(value);
    if (!record || typeof record.id !== 'string' || typeof record.title !== 'string')
        return undefined;
    const method = record.method;
    if (method !== 'select' && method !== 'confirm' && method !== 'input' && method !== 'editor')
        return undefined;
    return { id: record.id, method, title: record.title };
}
/** One private Pi process. Store transitions are owned by the recipient drain. */
export class DurablePiActor {
    agentId;
    sessionFile;
    runtimeOwner;
    rpc;
    session;
    timeoutMs;
    boundaries = new ModelBoundaryTracker();
    activeToolEvents = new Map();
    assistantStream;
    compacting = false;
    diagnosticsRing = [];
    uiChangeListeners = new Set();
    seenUiNotices = new Set();
    current;
    closing = false;
    closePromise;
    failure;
    recoveryRequired = false;
    parkAfterSettlement;
    pendingInput;
    queueReset;
    constructor(options, rpc, session, runtimeOwner) {
        this.agentId = options.agentId;
        this.rpc = rpc;
        this.session = session;
        this.sessionFile = session.sessionFile;
        this.runtimeOwner = runtimeOwner;
        this.timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
        rpc.on('event', (event) => this.captureRpcEvent(event));
        rpc.on('failure', (error) => {
            const failure = errorOf(error);
            this.failure = failure;
            this.recoveryRequired = true;
            this.boundaries.reject(failure);
            this.rejectTurns(failure);
            try {
                options.onUnavailable?.(this, failure);
            }
            catch (callbackError) {
                this.addDiagnostic(errorOf(callbackError));
            }
        });
        rpc.on('extension_ui_cancelled', (value) => {
            const notice = cancelledExtensionUiRequest(value);
            if (!notice) {
                options.onDiagnostic?.(new Error('Pi RPC emitted an invalid extension UI notice'));
                return;
            }
            const sourceActivationId = this.current?.activationId;
            if (!sourceActivationId || this.seenUiNotices.has(notice.id))
                return;
            this.seenUiNotices.add(notice.id);
            while (this.seenUiNotices.size > MAX_UI_NOTICES) {
                const oldest = this.seenUiNotices.values().next().value;
                if (typeof oldest !== 'string')
                    break;
                this.seenUiNotices.delete(oldest);
            }
            try {
                options.onExtensionUiBlocked?.(this, notice, sourceActivationId);
            }
            catch (callbackError) {
                this.addDiagnostic(errorOf(callbackError));
            }
        });
    }
    static async start(options) {
        await validatePhysicalSessionNamespace(options.store.snapshot(), options.agentId, 'session_conflict');
        let snapshot = options.store.snapshot();
        let agent = snapshot.agents[options.agentId];
        if (!agent || agent.lifecycle !== 'open' || !agent.sessionDir || !agent.sessionId || !agent.sessionFile)
            throw new SchedulerStateError('agent_unavailable', `Agent '${options.agentId}' lacks a complete open private-session manifest`);
        if (Object.values(snapshot.activations).some((item) => item.agentId === options.agentId && item.state === 'running'))
            throw new SchedulerStateError('recovery_required', `Agent '${options.agentId}' has a stale running activation`);
        if (directMailboxRecords(snapshot).some((item) => item.targetId === options.agentId &&
            item.status !== 'aborted' &&
            item.status !== 'refused' &&
            item.status !== 'failed' &&
            item.status !== 'indeterminate'))
            throw new SchedulerStateError('recovery_required', `Agent '${options.agentId}' has a stale direct control`);
        if (agent.runtimeOwner) {
            if (!options.allowRecovery)
                throw new SchedulerStateError('recovery_required', `Agent '${options.agentId}' already owns a runtime`);
            if (agent.runtimeHostname !== hostname())
                throw new SchedulerStateError('recovery_required', `Agent '${options.agentId}' runtime is on another host`);
            const ownerPid = agent.runtimePid;
            if (!ownerPid || processAlive(ownerPid) !== false)
                throw new SchedulerStateError('recovery_required', `Agent '${options.agentId}' prior runtime is not gone`);
            await options.store.releaseRuntime(agent.agentId, agent.runtimeOwner, 'needs_attention', 'runtime_stale_reconciled');
            snapshot = options.store.snapshot();
            agent = snapshot.agents[options.agentId];
        }
        if (!agent?.sessionDir || !agent.sessionId || !agent.sessionFile)
            throw new SchedulerStateError('agent_unavailable', `Agent '${options.agentId}' lost its session manifest`);
        const runtimeState = agentRuntimeState(snapshot, agent);
        if ((runtimeState === 'failed' || runtimeState === 'needs_attention') && !options.allowRecovery)
            throw new SchedulerStateError('recovery_required', `Agent '${agent.agentId}' requires explicit recovery`);
        const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
            throw new RangeError('Actor request timeout must be a positive safe integer');
        const claim = await options.store.claimRuntime(agent.agentId, process.pid, hostname());
        const runtimeOwner = claim.value.runtimeOwner;
        if (!runtimeOwner)
            throw new SchedulerStateError('runtime_owner', `Agent '${agent.agentId}' runtime claim has no owner token`);
        let rpc;
        let checkingState = false;
        try {
            const launch = buildPrivateSessionLaunch({
                privateSessionDir: agent.sessionDir,
                sessionId: agent.sessionId,
                sessionFile: agent.sessionFile,
                cwd: agent.cwd,
                agentId: agent.agentId,
                model: claim.value.model,
                thinking: claim.value.thinking,
                provider: claim.value.provider ?? options.provider,
                extension: options.extension,
                tools: agent.capabilities.tools,
                extensions: agent.launch.extensions,
                skills: agent.launch.restrictSkills ? agent.launch.skills : undefined,
                promptTemplates: agent.launch.restrictPromptTemplates ? agent.launch.promptTemplates : undefined,
                themes: agent.launch.restrictThemes ? agent.launch.themes : undefined,
                noContextFiles: agent.launch.noContextFiles,
                systemPrompt: agent.launch.systemPrompt,
            }, options.invocation);
            rpc = new PiRpcProcess({
                invocation: launch.invocation,
                cwd: launch.cwd,
                env: options.env,
                limits: options.limits,
                requestTimeoutMs: timeoutMs,
            });
            rpc.start();
            const childPid = rpc.process?.pid;
            if (!childPid)
                throw new SchedulerStateError('runtime_start_failed', `Agent '${agent.agentId}' child PID is unavailable`);
            await options.store.markRuntimeSpawned(agent.agentId, runtimeOwner, childPid);
            checkingState = true;
            const session = {
                sessionId: agent.sessionId,
                privateSessionDir: agent.sessionDir,
                sessionFile: agent.sessionFile,
            };
            const state = await rpc.getState(session, timeoutMs);
            if (state.isStreaming === true)
                throw new SchedulerStateError('recovery_required', `Agent '${agent.agentId}' is already streaming`);
            if (state.sessionFile !== agent.sessionFile)
                throw new SchedulerStateError('session_invalid', `Agent '${agent.agentId}' opened a different private session`);
            const configuration = confirmedState(state, { provider: claim.value.provider, model: claim.value.model });
            await options.store.markRuntimeReady(agent.agentId, runtimeOwner, childPid, configuration);
            if (rpc.failure)
                throw rpc.failure;
            return new DurablePiActor(options, rpc, session, runtimeOwner);
        }
        catch (error) {
            const failure = startupFailure(error, rpc, checkingState);
            await rpc?.close(2_000).catch(() => undefined);
            await options.store
                .releaseRuntime(agent.agentId, runtimeOwner, 'needs_attention', failure.code)
                .catch(() => undefined);
            throw failure;
        }
    }
    get activityEvents() {
        const assistant = assistantSnapshotEvent(this.assistantStream);
        return [
            ...(assistant === undefined ? [] : [assistant]),
            ...this.activeToolEvents.values(),
            ...(this.compacting ? [{ type: 'compaction_start' }] : []),
        ];
    }
    get diagnostics() {
        return [...this.diagnosticsRing, ...this.rpc.diagnostics];
    }
    get process() {
        return this.rpc.process;
    }
    get isUsable() {
        return !this.closing && !this.failure && !this.recoveryRequired;
    }
    get runtimeIdentity() {
        return { agentId: this.agentId, runtimeOwner: this.runtimeOwner };
    }
    get needsAttention() {
        return this.recoveryRequired || this.failure !== undefined;
    }
    requestParkAtNextSettlement(onSettled) {
        const turn = this.current;
        if (!turn)
            return false;
        if (this.parkAfterSettlement)
            return true;
        this.parkAfterSettlement = onSettled;
        void turn.done.promise.then(() => {
            const callback = this.parkAfterSettlement;
            this.parkAfterSettlement = undefined;
            callback?.();
        });
        return true;
    }
    onUiChange(listener) {
        this.uiChangeListeners.add(listener);
        return () => this.uiChangeListeners.delete(listener);
    }
    subscribeConversation(listener) {
        const snapshot = this.activityEvents;
        this.uiChangeListeners.add(listener);
        return { snapshot, unsubscribe: () => this.uiChangeListeners.delete(listener) };
    }
    async setModel(provider, modelId) {
        if (this.current)
            throw new SchedulerStateError('writer_busy', `Agent '${this.agentId}' is active`);
        await this.request({ type: 'set_model', provider, modelId });
    }
    async setThinking(level) {
        if (this.current)
            throw new SchedulerStateError('writer_busy', `Agent '${this.agentId}' is active`);
        await this.request({ type: 'set_thinking_level', level });
    }
    async availableThinkingLevels() {
        const { data } = await this.request({ type: 'get_available_thinking_levels' });
        if (!isRecord(data) || !Array.isArray(data.levels))
            throw new SchedulerStateError('runtime_configuration_unconfirmed', 'Pi did not report supported thinking levels.');
        const levels = data.levels;
        return THINKING_LEVELS.filter((level) => levels.includes(level));
    }
    async confirmConfiguration(expected) {
        return confirmedState(await this.rpc.getState(this.session, this.timeoutMs), expected);
    }
    requireRecovery() {
        this.recoveryRequired = true;
    }
    deliver(plan) {
        this.assertUsable();
        if (this.queueReset)
            throw new SchedulerStateError('delivery_race', `Agent '${this.agentId}' is withdrawing queued input before settlement`);
        if (plan.recipientId !== this.agentId || plan.targetRuntimeOwner !== this.runtimeOwner)
            throw new SchedulerStateError('runtime_owner', `Delivery plan does not belong to '${this.agentId}'`);
        let turn;
        if (plan.deliveryKind === 'wake') {
            if (this.current)
                throw new SchedulerStateError('delivery_race', `Agent '${this.agentId}' already has a running turn`);
            turn = this.newTurn(plan);
            this.current = turn;
        }
        else {
            if (!this.current || this.current.activationId !== plan.activationId)
                throw new SchedulerStateError('delivery_race', `Agent '${this.agentId}' no longer owns the running turn`);
            turn = this.current;
        }
        const boundary = this.boundaries.observe(plan.attemptId);
        const pending = {
            response: this.request(this.managedInput(boundary.inputId, plan)),
        };
        this.pendingInput = pending;
        const accepted = pending.response
            .then(() => {
            if (pending.failure)
                throw pending.failure;
        })
            .finally(() => {
            if (this.pendingInput === pending)
                this.pendingInput = undefined;
        });
        void accepted.catch((error) => {
            if (!(error instanceof PiRpcCommandError))
                return;
            boundary.cancel();
            if (plan.deliveryKind === 'wake') {
                if (this.current === turn)
                    this.current = undefined;
                turn.done.resolve({
                    activationId: turn.activationId,
                    leaseToken: turn.leaseToken,
                    outcome: 'failed',
                });
            }
        });
        return {
            eventId: plan.eventId,
            deliveryKind: plan.deliveryKind,
            activationId: plan.activationId,
            accepted,
            consumed: boundary.promise,
            settled: turn.done.promise,
            cancelBoundary: (outcome) => {
                boundary.cancel();
                if (outcome === 'indeterminate')
                    this.recoveryRequired = true;
            },
        };
    }
    interrupt(inputId) {
        this.assertUsable();
        const turn = this.current;
        if (!turn)
            throw new SchedulerStateError('runtime_unavailable', `Agent '${this.agentId}' has no running turn`);
        const boundary = this.boundaries.observeInterrupt(inputId);
        const response = this.request({ type: 'abort', id: inputId });
        const accepted = response.then(() => undefined);
        return {
            accepted,
            settled: turn.done.promise,
            aborted: boundary.promise,
            cancelBoundary: (outcome) => {
                boundary.cancel();
                if (outcome === 'indeterminate')
                    this.recoveryRequired = true;
            },
        };
    }
    close() {
        this.closePromise ??= this.closeImpl();
        return this.closePromise;
    }
    newTurn(plan) {
        return {
            activationId: plan.activationId,
            leaseToken: plan.activationLeaseToken,
            done: deferred(),
            abortSeen: false,
        };
    }
    async closeImpl() {
        this.closing = true;
        const pending = this.current ? [this.current] : [];
        if (this.current)
            await this.request({ type: 'abort' }, Math.min(this.timeoutMs, CLOSE_DEADLINE_MS)).catch(() => undefined);
        if (this.current)
            await Promise.race([
                this.current.done.promise.catch(() => undefined),
                new Promise((resolve) => setTimeout(resolve, CLOSE_DEADLINE_MS)),
            ]);
        const closed = new SchedulerStateError('manager_closed', `Actor '${this.agentId}' closed before Pi settlement`);
        this.boundaries.reject(closed);
        for (const turn of pending)
            if (turn === this.current)
                turn.done.resolve({
                    activationId: turn.activationId,
                    leaseToken: turn.leaseToken,
                    outcome: turn.abortSeen ? 'aborted' : 'indeterminate',
                });
        this.current = undefined;
        await this.rpc.close(5_000);
        return Promise.all(pending.map((turn) => turn.done.promise.catch(() => ({
            activationId: turn.activationId,
            leaseToken: turn.leaseToken,
            outcome: 'indeterminate',
        }))));
    }
    captureRpcEvent(event) {
        if (isRecord(event) &&
            event.type === 'extension_error' &&
            event.event === 'command' &&
            event.extensionPath === `command:${LUMINARIES_IDENTITY.namespace.childInputCommand}` &&
            typeof event.error === 'string' &&
            this.pendingInput)
            this.pendingInput.failure = new PiRpcCommandError('prompt', event.error);
        this.captureActivity(event);
        for (const listener of this.uiChangeListeners) {
            try {
                listener(event);
            }
            catch (error) {
                this.addDiagnostic(errorOf(error));
            }
        }
        if (isRecord(event) && event.type === 'agent_settled' && this.boundaries.hasPendingInput) {
            const pending = this.pendingInput?.response;
            const reset = (async () => {
                // abort leaves custom messages queued; only a successful clear permits safe requeue.
                await pending?.catch(() => undefined);
                await this.request({ type: 'clear_queue' });
                if (this.boundaries.captureEvent(event, true) && this.current)
                    this.current.abortSeen = true;
                this.finishCurrent();
            })();
            this.queueReset = reset;
            void reset
                .catch((error) => {
                this.recoveryRequired = true;
                this.boundaries.reject(errorOf(error));
                this.rejectTurns(errorOf(error));
            })
                .finally(() => {
                if (this.queueReset === reset)
                    this.queueReset = undefined;
            });
        }
        else {
            if (this.boundaries.captureEvent(event, true) && this.current)
                this.current.abortSeen = true;
            if (isRecord(event) && event.type === 'agent_settled')
                this.finishCurrent();
        }
    }
    finishCurrent() {
        const turn = this.current;
        if (!turn)
            return;
        this.current = undefined;
        turn.done.resolve({
            activationId: turn.activationId,
            leaseToken: turn.leaseToken,
            outcome: turn.abortSeen ? 'aborted' : 'settled',
        });
    }
    rejectTurns(error) {
        if (this.current)
            this.current.done.resolve({
                activationId: this.current.activationId,
                leaseToken: this.current.leaseToken,
                outcome: 'indeterminate',
            });
        this.current = undefined;
        this.addDiagnostic(error);
    }
    managedInput(inputId, plan) {
        return {
            type: 'prompt',
            message: childInputCommand({
                inputId,
                payloadId: plan.eventId,
                delivery: plan.deliveryKind,
                payloadHash: plan.payloadHash,
                source: plan.source,
                ...(plan.correlationId ? { correlationId: plan.correlationId } : {}),
                startingInput: plan.startingInput,
                lines: plan.presentationLines,
                presentation: plan.presentation,
            }),
        };
    }
    async request(command, timeoutMs = this.timeoutMs) {
        return this.rpc.request(command, timeoutMs);
    }
    captureActivity(value) {
        if (!isRecord(value) || typeof value.type !== 'string')
            return;
        if (value.type === 'compaction_start') {
            this.compacting = true;
            this.assistantStream = undefined;
        }
        else if (value.type === 'compaction_end' || value.type === 'agent_settled')
            this.compacting = false;
        this.assistantStream = applyAssistantStreamEvent(this.assistantStream, value).state;
        if ((value.type === 'tool_execution_start' || value.type === 'tool_execution_update') &&
            typeof value.toolCallId === 'string')
            // RPC events are freshly parsed per frame and never mutated downstream.
            this.activeToolEvents.set(value.toolCallId, value);
        else if (value.type === 'tool_execution_end' && typeof value.toolCallId === 'string')
            this.activeToolEvents.delete(value.toolCallId);
        else if (value.type === 'agent_settled' || value.type === 'agent_end') {
            this.activeToolEvents.clear();
            this.assistantStream = undefined;
        }
    }
    addDiagnostic(error) {
        this.diagnosticsRing.push(error.message.slice(0, 500));
        if (this.diagnosticsRing.length > MAX_DIAGNOSTICS)
            this.diagnosticsRing.shift();
    }
    assertUsable() {
        if (this.closing)
            throw new SchedulerStateError('manager_closed', `Actor '${this.agentId}' is closing`);
        if (this.failure)
            throw this.failure;
        if (this.recoveryRequired)
            throw new SchedulerStateError('recovery_required', `Actor '${this.agentId}' requires recovery`);
    }
}
