import React, { Suspense, lazy } from 'react';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import ErrorBoundary from './components/common/ErrorBoundary';

const AppRoot = lazy(() => import('./App'));
const LandingPage = lazy(() => import('./components/landing/LandingPage'));
// Development only: production builds replace import.meta.env.DEV with false and drop the page.
const KitPage = import.meta.env.DEV ? lazy(() => import('./components/dev/KitPage')) : null;

const RouteLoadingFallback: React.FC = () => {
    const { t } = useLanguage();
    return (
        <div className="grid min-h-screen place-items-center bg-paper font-semibold tracking-[0.02em] text-body" role="status">
            {t('app.preparing')}
        </div>
    );
};

/** Picks the landing page or the workspace app by route, so each only downloads its own code. */
const Root: React.FC = () => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
    const isDesktopRuntime = typeof window !== 'undefined' && Boolean(window.dataAgent);
    const isAppRoute = pathname.startsWith('/app');
    const isKitRoute = KitPage !== null && pathname === '/app/__kit';

    return (
        <LanguageProvider>
            <ErrorBoundary level="page" showReload resetKeys={[pathname]}>
                <Suspense fallback={<RouteLoadingFallback />}>
                    {isKitRoute && KitPage ? <KitPage /> : isDesktopRuntime || isAppRoute ? <AppRoot /> : <LandingPage />}
                </Suspense>
            </ErrorBoundary>
        </LanguageProvider>
    );
};

export default Root;
