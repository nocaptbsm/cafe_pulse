import {
  BarChart3,
  ChevronDown,
  Coffee,
  Layers,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Plus,
  Settings,
  ShieldCheck,
  Ticket,
  Upload,
  Users,
  Workflow,
} from 'lucide-react';
import React from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { prefetchRoute } from '../../lib/routes';

const NAV_ITEMS = [
  { to: '/overview', label: 'Overview', icon: LayoutDashboard, badge: null },
  { to: '/imports', label: 'Data Imports', icon: Upload, badge: null },
  { to: '/customers', label: 'Customers', icon: Users, badge: null },
  { to: '/segments', label: 'Segments', icon: Layers, badge: null },
  { to: '/campaigns', label: 'Campaigns', icon: Megaphone, badge: null },
  { to: '/redeem', label: 'Redeem Coupon', icon: Ticket, badge: null },
  { to: '/automations', label: 'Automations', icon: Workflow, badge: null },
  { to: '/analytics', label: 'Analytics', icon: BarChart3, badge: null },
  { to: '/settings', label: 'Settings', icon: Settings, badge: null },
] as const;

export function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, restaurants, activeRestaurant, setActiveRestaurantId, logout, authMode } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="min-h-screen flex bg-[#FAF7F2] text-[#241913]">
      <aside className="w-64 shrink-0 border-r border-[#E8DFD3] bg-[#FFFDF9] flex flex-col justify-between">
        <div>
          <div className="px-5 py-5 border-b border-[#EFE7DB] flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#2C1E16] text-[#F6EFE6] flex items-center justify-center shadow-sm">
              <Coffee className="h-5 w-5 text-[#E59853]" />
            </div>
            <div>
              <div className="font-display text-lg font-bold tracking-tight leading-none">
                CafePulse
              </div>
              <div className="text-[11px] text-[#7B6859] mt-0.5">Retention &amp; CRM</div>
            </div>
          </div>

          <div className="p-4 border-b border-[#EFE7DB]">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#8C7766] mb-1.5">
              Active Cafe Workspace
            </label>
            <div className="relative">
              <select
                value={activeRestaurant?.id ?? ''}
                onChange={(e) => setActiveRestaurantId(e.target.value)}
                className="w-full appearance-none rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2 pr-8 text-sm font-medium text-[#241913] focus:outline-none focus:ring-2 focus:ring-[#B45309]/30"
              >
                {restaurants.map((rest) => (
                  <option key={rest.id} value={rest.id}>
                    {rest.name} ({rest.role})
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-[#7B6859]" />
            </div>
            <button
              type="button"
              onMouseEnter={() => prefetchRoute('/onboarding')}
              onClick={() => navigate('/onboarding')}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#9A4A17] hover:text-[#78350F] transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              Add another cafe
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onMouseEnter={() => prefetchRoute(item.to)}
                  onFocus={() => prefetchRoute(item.to)}
                  className={({ isActive }) =>
                    `flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-all ${
                      isActive
                        ? 'bg-[#2C1E16] text-[#FAF7F2] shadow-sm'
                        : 'text-[#5C4B3E] hover:bg-[#F3ECE2] hover:text-[#241913]'
                    }`
                  }
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </span>
                  {item.badge && (
                    <span className="rounded-full bg-[#EFE6D8] px-2 py-0.5 text-[10px] font-semibold text-[#7A5E48]">
                      {item.badge}
                    </span>
                  )}
                </NavLink>
              );
            })}
            {user?.isPlatformAdmin && (
              <NavLink
                to="/admin"
                onMouseEnter={() => prefetchRoute('/admin')}
                onFocus={() => prefetchRoute('/admin')}
                className={({ isActive }) =>
                  `flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-all ${
                    isActive
                      ? 'bg-[#2C1E16] text-[#FAF7F2] shadow-sm'
                      : 'text-[#5C4B3E] hover:bg-[#F3ECE2] hover:text-[#241913]'
                  }`
                }
              >
                <span className="flex items-center gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-[#B45309]" />
                  Platform Admin
                </span>
              </NavLink>
            )}
          </nav>
        </div>

        <div className="p-4 border-t border-[#EFE7DB] space-y-3">
          <div className="rounded-xl bg-[#F6EFE6] px-3 py-2.5">
            <div className="text-xs font-semibold text-[#241913] truncate">
              {user?.fullName || user?.email}
            </div>
            <div className="text-[11px] text-[#7B6859] truncate">{user?.email}</div>
            <div className="mt-1 inline-flex items-center rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#6B584A] border border-[#E6DACB]">
              Auth: {authMode === 'supabase' ? 'Supabase' : 'Local Dev'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-[#DFD3C3] bg-white px-3 py-2 text-xs font-semibold text-[#5C4B3E] hover:bg-[#FAF7F2] transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-6 py-8">{children}</div>
      </main>
    </div>
  );
}
