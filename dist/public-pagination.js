import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SchedulerStateError, exactKeys, isRecord, sha256 } from "./scheduler-state.js";
import { LUMINARIES_IDENTITY } from "./product-identity.js";
export const PUBLIC_RESULT_BYTES = 48 * 1024;
export function receiptWireBytes(toolCallId, message, details, terminate = false) {
    return (Buffer.byteLength(JSON.stringify({
        v: 1,
        ok: true,
        toolCallId,
        result: { message, details, ...(terminate ? { terminate: true } : {}) },
    })) + 1);
}
export function cursorError() {
    return new SchedulerStateError('cursor_invalid', `This ${LUMINARIES_IDENTITY.label} page cursor is invalid or stale. Request a fresh page without the cursor.`);
}
export function encodeProjectionCursor(scope, key) {
    const payload = { v: 1, ...scope, key };
    const body = JSON.stringify(payload);
    return encodeCursor(body, sha256(body).slice(0, 32));
}
export function decodeProjectionCursor(value, expected) {
    if (value === undefined)
        return undefined;
    const parsed = decodeCursor(value, (body, checksum) => sha256(body).slice(0, 32) === checksum);
    try {
        exactKeys(parsed, ['v', 'rootId', 'callerId', 'view', 'filter', 'revision', 'key'], 'projection cursor');
    }
    catch {
        throw cursorError();
    }
    if (parsed.v !== 1 ||
        parsed.rootId !== expected.rootId ||
        parsed.callerId !== expected.callerId ||
        parsed.view !== expected.view ||
        parsed.filter !== expected.filter ||
        parsed.revision !== expected.revision ||
        typeof parsed.key !== 'string' ||
        parsed.key.length < 1)
        throw cursorError();
    return parsed.key;
}
// A checksum is enough for a live projection. A transcript cursor chooses how much history to read,
// so its boundaries and position must come from this owner.
const transcriptCursorSecret = randomBytes(32);
function transcriptTag(scope, body) {
    return createHmac('sha256', transcriptCursorSecret)
        .update('cursor\n')
        .update(scope)
        .update('\n')
        .update(body)
        .digest();
}
export function fingerprintTranscriptProjection(rows) {
    const hash = createHmac('sha256', transcriptCursorSecret).update('projection\n');
    for (const row of rows)
        hash.update(JSON.stringify(row)).update('\n');
    return hash.digest('hex');
}
export function encodeTranscriptCursor(scope, cursor) {
    const body = JSON.stringify(cursor);
    return encodeCursor(body, transcriptTag(scope, body).toString('hex'));
}
export function decodeTranscriptCursor(value, scope) {
    if (value === undefined)
        return undefined;
    const parsed = decodeCursor(value, (body, signature) => {
        const tag = transcriptTag(scope, body);
        const received = Buffer.from(signature, 'hex');
        return received.toString('hex') === signature && received.length === tag.length && timingSafeEqual(received, tag);
    });
    const { key, boundary, projection } = parsed;
    if (typeof key !== 'string' || !key || !isRecord(boundary) || typeof projection !== 'string')
        throw cursorError();
    const { entryCount, messageCount, digest } = boundary;
    if (typeof entryCount !== 'number' ||
        !Number.isSafeInteger(entryCount) ||
        entryCount < 1 ||
        typeof messageCount !== 'number' ||
        !Number.isSafeInteger(messageCount) ||
        messageCount < 1 ||
        typeof digest !== 'string')
        throw cursorError();
    return { key, boundary: { entryCount, messageCount, digest }, projection };
}
function encodeCursor(body, signature) {
    return Buffer.from(`${body}.${signature}`).toString('base64url');
}
function decodeCursor(value, verify) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 4096)
        throw cursorError();
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value)
        throw cursorError();
    const decoded = bytes.toString('utf8');
    const separator = decoded.lastIndexOf('.');
    if (separator < 1 || separator === decoded.length - 1)
        throw cursorError();
    const body = decoded.slice(0, separator);
    if (!verify(body, decoded.slice(separator + 1)))
        throw cursorError();
    let parsed;
    try {
        parsed = JSON.parse(body);
    }
    catch {
        throw cursorError();
    }
    if (!isRecord(parsed))
        throw cursorError();
    return parsed;
}
export function buildBytePage(options) {
    const start = options.afterKey === undefined
        ? 0
        : options.items.findIndex((item) => options.keyOf(item) === options.afterKey) + 1;
    if (options.afterKey !== undefined && start === 0)
        throw cursorError();
    const available = options.items.length - start;
    const requestedLimit = Math.min(options.requestedLimit, Math.max(1, available || options.requestedLimit));
    const maxCount = Math.min(requestedLimit, available);
    for (let count = maxCount; count >= 0; count--) {
        const pageItems = options.items.slice(start, start + count);
        const remaining = Math.max(0, options.items.length - start - count);
        let nextCursor;
        if (remaining > 0 && count > 0) {
            const key = options.keyOf(options.items[start + count - 1]);
            nextCursor =
                'encodeCursor' in options.scope ? options.scope.encodeCursor(key) : encodeProjectionCursor(options.scope, key);
        }
        const details = options.buildDetails(pageItems, nextCursor, remaining);
        const measuredBytes = options.measureDetails(details);
        if (measuredBytes <= PUBLIC_RESULT_BYTES || count === 0) {
            if (count === 0 && (remaining > 0 || measuredBytes > PUBLIC_RESULT_BYTES))
                throw new SchedulerStateError('result_bound', `The ${String(options.scope.view)} view cannot fit its first item within ${PUBLIC_RESULT_BYTES} bytes. Retry with a narrower view or fresh page.`);
            return details;
        }
    }
    throw new SchedulerStateError('result_bound', `The ${String(options.scope.view)} page cannot fit its measured bound.`);
}
