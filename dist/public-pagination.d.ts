import type { PiTranscriptBoundary } from './pi-session-host.ts';
import { SchedulerStateError } from './scheduler-state.ts';
export declare const PUBLIC_RESULT_BYTES: number;
export declare function receiptWireBytes(toolCallId: string, message: string, details: Readonly<Record<string, unknown>>, terminate?: boolean): number;
export interface ProjectionCursorScope {
    rootId: string;
    callerId: string;
    view: string;
    filter: string;
    revision: number;
}
export declare function cursorError(): SchedulerStateError;
export declare function encodeProjectionCursor(scope: ProjectionCursorScope, key: string): string;
export declare function decodeProjectionCursor(value: string | undefined, expected: ProjectionCursorScope): string | undefined;
export interface TranscriptCursor {
    key: string;
    boundary: PiTranscriptBoundary;
    projection: string;
}
export declare function fingerprintTranscriptProjection(rows: Iterable<unknown>): string;
export declare function encodeTranscriptCursor(scope: string, cursor: TranscriptCursor): string;
export declare function decodeTranscriptCursor(value: string | undefined, scope: string): TranscriptCursor | undefined;
export declare function buildBytePage<T>(options: {
    items: readonly T[];
    afterKey?: string;
    keyOf: (item: T) => string;
    requestedLimit: number;
    scope: ProjectionCursorScope | {
        view: 'transcript';
        encodeCursor: (key: string) => string;
    };
    buildDetails: (items: readonly T[], nextCursor: string | undefined, remaining: number) => Record<string, unknown>;
    measureDetails: (details: Readonly<Record<string, unknown>>) => number;
}): Record<string, unknown>;
