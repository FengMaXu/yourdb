/** Extracts a concise, user-safe single-line message from an unknown error. */
export function getErrorMessage(error: unknown, fallback: string): string {
    const raw = error instanceof Error
        ? error.message
        : typeof error === 'string'
            ? error
            : error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string'
                ? (error as { message: string }).message
                : '';

    const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? '';
    if (!firstLine) return fallback;
    if (/(?:^|\s)at\s+\S+\s*\(|(?:[A-Za-z]:\\|\/(?:Users|home|app|tmp|var|etc)\/)/.test(firstLine)) {
        return fallback;
    }
    return firstLine.slice(0, 300);
}
