import React, { Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PageSkeleton } from './components/PageSkeleton';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { AuthProvider, useAuth } from './lib/auth';
import {
  AdminPage,
  AnalyticsPage,
  AuthPage,
  AutomationsPage,
  CampaignsPage,
  CustomersPage,
  ImportsPage,
  OnboardingPage,
  OverviewPage,
  RedeemCouponPage,
  SegmentsPage,
  SettingsPage,
  preloadCoreWorkspaceRoutes,
} from './lib/routes';

function WorkspaceGate({ children }: { children: React.ReactNode }) {
  const { loading, user, restaurants } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] px-6 py-10">
        <div className="max-w-5xl mx-auto">
          <PageSkeleton cards={4} rows={3} />
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  if (restaurants.length === 0) {
    return <Navigate to="/onboarding" replace />;
  }

  return (
    <DashboardLayout>
      <Suspense fallback={<PageSkeleton cards={2} rows={4} />}>{children}</Suspense>
    </DashboardLayout>
  );
}

function AppRoutes() {
  const { loading, user, restaurants } = useAuth();

  useEffect(() => {
    if (!user || restaurants.length === 0) return;
    const timer = window.setTimeout(() => preloadCoreWorkspaceRoutes(), 400);
    return () => window.clearTimeout(timer);
  }, [user, restaurants.length]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF7F2] text-sm text-[#7B6859]">
        Starting CafePulse...
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FAF7F2] px-6 py-10">
          <div className="max-w-4xl mx-auto">
            <PageSkeleton cards={0} rows={4} />
          </div>
        </div>
      }
    >
      <Routes>
        <Route
          path="/auth"
          element={
            user ? (
              <Navigate to={restaurants.length > 0 ? '/overview' : '/onboarding'} replace />
            ) : (
              <AuthPage />
            )
          }
        />
        <Route
          path="/onboarding"
          element={user ? <OnboardingPage /> : <Navigate to="/auth" replace />}
        />
        <Route
          path="/overview"
          element={
            <WorkspaceGate>
              <OverviewPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/imports"
          element={
            <WorkspaceGate>
              <ImportsPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/customers"
          element={
            <WorkspaceGate>
              <CustomersPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/segments"
          element={
            <WorkspaceGate>
              <SegmentsPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/campaigns"
          element={
            <WorkspaceGate>
              <CampaignsPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/redeem"
          element={
            <WorkspaceGate>
              <RedeemCouponPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/automations"
          element={
            <WorkspaceGate>
              <AutomationsPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/analytics"
          element={
            <WorkspaceGate>
              <AnalyticsPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/settings"
          element={
            <WorkspaceGate>
              <SettingsPage />
            </WorkspaceGate>
          }
        />
        <Route
          path="/admin"
          element={
            <WorkspaceGate>
              <AdminPage />
            </WorkspaceGate>
          }
        />
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
