import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { AuthProvider, useAuth } from './lib/auth';
import { AdminPage } from './pages/AdminPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AuthPage } from './pages/AuthPage';
import { AutomationsPage } from './pages/AutomationsPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { CustomersPage } from './pages/CustomersPage';
import { ImportsPage } from './pages/ImportsPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OverviewPage } from './pages/OverviewPage';
import { RedeemCouponPage } from './pages/RedeemCouponPage';
import { SegmentsPage } from './pages/SegmentsPage';
import { SettingsPage } from './pages/SettingsPage';

function WorkspaceGate({ children }: { children: React.ReactNode }) {
  const { loading, user, restaurants } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF7F2] text-sm text-[#7B6859]">
        Loading CafePulse...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  if (restaurants.length === 0) {
    return <Navigate to="/onboarding" replace />;
  }

  return <DashboardLayout>{children}</DashboardLayout>;
}

function AppRoutes() {
  const { loading, user, restaurants } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF7F2] text-sm text-[#7B6859]">
        Starting CafePulse...
      </div>
    );
  }

  return (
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
