import { useEffect } from 'react';

export const APP_TITLE = 'yourdb';

export function formatDocumentTitle(viewTitle?: string | null): string {
    const trimmed = viewTitle?.trim();
    return trimmed ? `${trimmed} - ${APP_TITLE}` : APP_TITLE;
}

export function useDocumentTitle(viewTitle?: string | null): void {
    useEffect(() => {
        document.title = formatDocumentTitle(viewTitle);
        return () => {
            document.title = APP_TITLE;
        };
    }, [viewTitle]);
}
