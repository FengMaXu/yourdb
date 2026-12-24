import React, { Suspense, lazy } from 'react';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import ErrorBoundary from './components/common/ErrorBoundary';

interface RetryableLazyRoute {
    Component: React.FC;
    reset: () => void;
}

/** Wraps React.lazy so clicking Retry after a chunk-load failure recreates the lazy loader instead of re-throwing a cached rejection. */
function createRetryableLazyRoute(
    loader: () => Promise<{ default: React.ComponentType }>,
): RetryableLazyRoute {
    let LazyComponent = lazy(loader);
    return {
        Component: function RetryableLazyRoute() {
            return <LazyComponent />;
        },
        reset: () => {
            LazyComponent = lazy(loader);
        },
    };
}

const AppRoute = createRetryableLazyRoute(() => import('./App'));
const LandingRoute = createRetryableLazyRoute(() => import('./components/landing/LandingPage'));
// Development or explicit visual-snapshot builds only: production distribution builds
// replace both flags with false and drop KitPage from the bundle.
const isKitEnabled = import.meta.env.DEV || import.meta.env.VITE_ENABLE_KIT === '1';
const KitRoute = isKitEnabled
    ? createRetryableLazyRoute(() => import('./components/dev/KitPage'))
    : null;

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
    const isKitRoute = KitRoute !== null && pathname === '/app/__kit';

    const activeRoute = isKitRoute && KitRoute
        ? KitRoute
        : isDesktopRuntime || isAppRoute
            ? AppRoute
            : LandingRoute;
    const ActiveRouteComponent = activeRoute.Component;

    return (
        <LanguageProvider>
            <ErrorBoundary
                level="page"
                showReload
                resetKeys={[pathname]}
                onReset={activeRoute.reset}
            >
                <Suspense fallback={<RouteLoadingFallback />}>
                    <ActiveRouteComponent />
                </Suspense>
            </ErrorBoundary>
        </LanguageProvider>
    );
};

export default Root;
