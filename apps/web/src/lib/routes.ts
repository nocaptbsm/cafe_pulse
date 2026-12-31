import { lazy } from 'react';

const loaders = {
  '/auth': () => import('../pages/AuthPage').then((m) => ({ default: m.AuthPage })),
  '/onboarding': () => import('../pages/OnboardingPage').then((m) => ({ default: m.OnboardingPage })),
  '/overview': () => import('../pages/OverviewPage').then((m) => ({ default: m.OverviewPage })),
  '/imports': () => import('../pages/ImportsPage').then((m) => ({ default: m.ImportsPage })),
  '/customers': () => import('../pages/CustomersPage').then((m) => ({ default: m.CustomersPage })),
  '/segments': () => import('../pages/SegmentsPage').then((m) => ({ default: m.SegmentsPage })),
  '/campaigns': () => import('../pages/CampaignsPage').then((m) => ({ default: m.CampaignsPage })),
  '/redeem': () => import('../pages/RedeemCouponPage').then((m) => ({ default: m.RedeemCouponPage })),
  '/automations': () =>
    import('../pages/AutomationsPage').then((m) => ({ default: m.AutomationsPage })),
  '/analytics': () => import('../pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })),
  '/settings': () => import('../pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
  '/admin': () => import('../pages/AdminPage').then((m) => ({ default: m.AdminPage })),
} as const;

export type AppRoutePath = keyof typeof loaders;

const prefetched = new Set<string>();

export function prefetchRoute(path: string): void {
  const loader = loaders[path as AppRoutePath];
  if (!loader || prefetched.has(path)) return;
  prefetched.add(path);
  void loader();
}

export function preloadCoreWorkspaceRoutes(): void {
  for (const path of ['/overview', '/customers', '/segments', '/campaigns', '/imports']) {
    prefetchRoute(path);
  }
}

export const AuthPage = lazy(loaders['/auth']);
export const OnboardingPage = lazy(loaders['/onboarding']);
export const OverviewPage = lazy(loaders['/overview']);
export const ImportsPage = lazy(loaders['/imports']);
export const CustomersPage = lazy(loaders['/customers']);
export const SegmentsPage = lazy(loaders['/segments']);
export const CampaignsPage = lazy(loaders['/campaigns']);
export const RedeemCouponPage = lazy(loaders['/redeem']);
export const AutomationsPage = lazy(loaders['/automations']);
export const AnalyticsPage = lazy(loaders['/analytics']);
export const SettingsPage = lazy(loaders['/settings']);
export const AdminPage = lazy(loaders['/admin']);
