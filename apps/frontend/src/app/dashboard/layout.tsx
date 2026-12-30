'use client';

import { UnsavedGuard } from '@/components/unsaved-guard';
import { useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import { classifyTransition, TRANSITION_VARIANTS, TRANSITION_TIMING } from '@/lib/page-transitions';
import {
  LayoutDashboard,
  FolderKanban,
  FileText,
  ShieldAlert,
  Users,
  Settings,
  LogOut,
  ChevronLeft,
  ChevronRight,
  Shield,
  Bell,
  UserCircle,
  ChevronDown,
  HelpCircle,
  Clock,
  Lock,
  Eye,
  EyeOff,
  Menu,
  Search,
  Info,
  Newspaper,
} from 'lucide-react';
import { CommandPalette } from '@/components/command-palette';
import { UpdateGate } from '@/components/update-gate';
import { useAuth, api } from '@/contexts/auth-context';
import { useBranding } from '@/contexts/branding-context';
import { recordRecent } from '@/lib/recent-projects';
import { useIdleTimer } from '@/hooks/use-idle-timer';
import { usePresenceHeartbeat } from '@/lib/live-users';
import { ThemeSelector } from '@/components/theme-selector';
import { isRouteAllowed } from '@/lib/rbac';

interface NavItem {
  label: string;
  href: string;
  icon: React.ElementType;
  // Opens when the role may use any of these features (Settings > RBAC); none = every signed-in user.
  features?: string[];
  // Shown only while the server says this role may use Cyberdigest (the server enforces it; this only hides the link).
  cyberdigest?: boolean;
  adminOnly?: boolean;
}

interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
  linkUrl?: string;
  relatedId?: string;
}

const navItems: NavItem[] = [
  { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  { label: 'Projects', href: '/dashboard/projects', icon: FolderKanban, features: ['projects.view'] },
  { label: 'Reports', href: '/dashboard/reports', icon: FileText, features: ['reports.page'] },
  { label: 'Vulnerabilities', href: '/dashboard/vulnerabilities', icon: ShieldAlert, features: ['vulns.view'] },
  { label: 'Quiz', href: '/dashboard/quiz', icon: HelpCircle, features: ['quiz.play'] },
  { label: 'Cyberdigest', href: '/dashboard/cyberdigest', icon: Newspaper, cyberdigest: true },
  { label: 'Retention', href: '/dashboard/retention', icon: Clock, features: ['retention.view'] },
  { label: 'Users', href: '/dashboard/users', icon: Users, features: ['users.page'] },
  { label: 'Settings', href: '/dashboard/settings', icon: Settings, adminOnly: true },
  { label: 'About', href: '/dashboard/about', icon: Info },
];

const roleLabel = (role: string) => {
  switch (role) {
    case 'ADMIN': return 'Administrator';
    case 'AVP': return 'AVP';
    case 'TEAM_LEAD': return 'Team Lead';
    case 'TESTER': return 'Tester';
    default: return role;
  }
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, logout, loading } = useAuth();
  const { primaryColor, shortName, logoUrl, can, permissionsLoaded } = useBranding();
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  // Below md the sidebar is an off-canvas drawer; the "collapsed rail" only applies on desktop.
  const slim = collapsed && !isMobile;
  const prevPathnameRef = useRef(pathname);
  const transitionKind = classifyTransition(prevPathnameRef.current, pathname);
  const idleTimer = useIdleTimer(!!user);
  useEffect(() => {
    const id = pathname.match(/^\/dashboard\/projects\/([^/]+)/)?.[1];
    if (user && id && id !== 'new') recordRecent(user.id, id);
  }, [pathname, user?.id]);
  usePresenceHeartbeat(!!user && !user.isForcePasswordChange);

  useEffect(() => {
    prevPathnameRef.current = pathname;
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!loading && !user) {
      router.push('/login');
    }
  }, [user, loading, router]);

  // Whether this account may use Cyberdigest right now. The server answers 403 once an Admin switches it off for the
  // role; the link disappears and the page stops showing anything. Re-asked on each page change and every minute.
  const [cyberdigestOk, setCyberdigestOk] = useState(false);
  useEffect(() => {
    if (!user) { setCyberdigestOk(false); return; }
    let cancelled = false;
    const ask = () => api.get('/cyberdigest/access').then(() => !cancelled && setCyberdigestOk(true)).catch(() => !cancelled && setCyberdigestOk(false));
    ask();
    const t = setInterval(ask, 60_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [user?.id, pathname]);

  useEffect(() => {
    if (user && permissionsLoaded && !isRouteAllowed(pathname, user.role, can)) {
      router.replace(`/unauthorized?from=${encodeURIComponent(pathname)}`);
    }
  }, [user, pathname, router, permissionsLoaded, can]);

  if (loading) {
    return (
      <div className="min-h-screen bg-cyber-bg flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-emerald-500/30 border-t-emerald-500 rounded-full animate-spin" />
      </div>
    );
  }

  if (!user) return null;
  if (user.isForcePasswordChange) return <ForceChangePasswordGate />;
  if (!permissionsLoaded || !isRouteAllowed(pathname, user.role, can)) return null;

  const filteredNav = navItems.filter((item) => (item.cyberdigest ? cyberdigestOk : item.adminOnly ? user.role === 'ADMIN' : !item.features || item.features.some(can)));

  return (
    <div className="min-h-screen bg-cyber-bg flex">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[200] focus:rounded-lg focus:bg-emerald-600 focus:px-4 focus:py-2 focus:text-sm focus:text-white">Skip to content</a>
      {/* Sidebar */}
      <motion.aside
        initial={false}
        animate={{ width: slim ? 72 : 256, x: isMobile && !mobileOpen ? -256 : 0 }}
        transition={{ duration: 0.3, ease: 'easeInOut' }}
        // inert keeps the off-screen drawer's links out of the tab order (set via ref: React 18 has no `inert` prop)
        ref={(el: HTMLElement | null) => el?.toggleAttribute('inert', isMobile && !mobileOpen)}
        className="fixed left-0 top-0 h-screen bg-cyber-surface border-r border-cyber-border z-50"
      >
        <div className="h-full flex flex-col">
          {/* Logo */}
          <div className="h-16 flex items-center px-4 border-b border-cyber-border">
            {logoUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={logoUrl} alt="" className="w-8 h-8 shrink-0 object-contain" />
              : <Shield className="w-8 h-8 shrink-0" style={{ color: primaryColor }} />}
            {!slim && (
              <motion.span
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="ml-3 font-bold text-white whitespace-nowrap"
              >
                {shortName}
              </motion.span>
            )}
          </div>

          {/* Navigation */}
          <nav className="flex-1 py-4 px-2 space-y-1">
            {filteredNav.map((item) => {
              const isActive = item.href === '/dashboard'
                ? pathname === '/dashboard'
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <motion.div
                  key={item.href}
                  // The animation would make this wrapper a tab stop of its own, before the link inside it.
                  tabIndex={-1}
                  whileHover={{ scale: 1.03, x: 2 }}
                  whileTap={{ scale: 0.98 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                >
                  <Link
                    href={item.href}
                    className={`flex items-center px-3 py-2.5 rounded-lg transition-all duration-200 group border ${
                      isActive
                        ? 'border-transparent'
                        : 'border-transparent text-gray-400 hover:text-teal-300 hover:bg-teal-400/5 hover:backdrop-blur-md hover:border-teal-400/20 hover:shadow-lg hover:shadow-teal-500/10'
                    }`}
                    style={isActive ? {
                      backgroundColor: `${primaryColor}1a`,
                      color: primaryColor,
                      borderColor: `${primaryColor}33`,
                      boxShadow: `0 0 0 1px ${primaryColor}1a`,
                    } : undefined}
                  >
                    <item.icon className="w-5 h-5 shrink-0" style={isActive ? { color: primaryColor } : undefined} />
                    {!slim && (
                      <span className="ml-3 text-sm font-medium whitespace-nowrap">{item.label}</span>
                    )}
                  </Link>
                </motion.div>
              );
            })}
          </nav>

          {/* Bottom */}
          <div className="p-2 border-t border-cyber-border">
            {!slim && (
              <div className="px-3 py-2 mb-2">
                <p className="text-sm font-medium text-white truncate">{user.fullName || user.username}</p>
                <p className="text-xs text-emerald-400">{roleLabel(user.role)}</p>
              </div>
            )}
            
            <button
              onClick={async () => { await logout(); router.push('/login'); }}
              className="flex items-center w-full px-3 py-2 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-all"
            >
              <LogOut className="w-5 h-5 shrink-0" />
              {!slim && <span className="ml-3 text-sm font-medium">Logout</span>}
            </button>

            <button
              onClick={() => (isMobile ? setMobileOpen(false) : setCollapsed(!collapsed))}
              aria-label={isMobile ? 'Close menu' : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="mt-1 flex items-center justify-center w-full py-2 rounded-lg text-gray-500 hover:text-white hover:bg-white/5 transition-all"
            >
              {slim ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </motion.aside>

      {/* Main content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 min-w-0 transition-all duration-300 focus:outline-none"
        style={{ marginLeft: isMobile ? 0 : slim ? 72 : 256 }}
      >
        <UpdateGate />
        {/* Top bar */}
        <div className="flex items-center justify-end px-4 md:px-6 pt-4 gap-3">
          <UnsavedGuard />
          <button
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            className="mr-auto rounded-lg p-2 text-gray-400 transition-all hover:bg-white/5 hover:text-white md:hidden"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button
            onClick={() => setPaletteOpen(true)}
            aria-label="Search pages, projects and findings (Ctrl+K)"
            className="flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-1.5 text-sm text-gray-400 transition-all hover:bg-white/5 hover:text-white"
          >
            <Search className="w-4 h-4" />
            <span className="hidden sm:inline">Search</span>
            <kbd className="hidden rounded border border-gray-700 px-1.5 font-mono text-[10px] text-gray-500 sm:inline">Ctrl K</kbd>
          </button>
          <ThemeSelector />
          <NotificationBell />
          <UserDropdown user={user} logout={logout} router={router} />
        </div>

        {/* Enter-only transition. An exit animation (AnimatePresence) keeps the OLD page mounted while the
            router has already switched, and in Next's app router that exiting copy re-renders the NEW
            route too — so every page was mounted twice per navigation, firing all its API calls twice.
            Enter-only mounts each page once and starts it fading in immediately. */}
        <motion.div
          key={pathname}
          variants={TRANSITION_VARIANTS[transitionKind]}
          initial="initial"
          animate="animate"
          transition={TRANSITION_TIMING}
          className="p-4 md:p-6"
        >
          {children}
        </motion.div>
      </main>

      {isMobile && mobileOpen && (
        <div className="fixed inset-0 z-40 bg-black/60" aria-hidden onClick={() => setMobileOpen(false)} />
      )}

      <CommandPalette pages={filteredNav} open={paletteOpen} onOpenChange={setPaletteOpen} />

      <AnimatePresence>
        {idleTimer.warning && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[200] bg-black/70 backdrop-blur-sm flex items-center justify-center"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 6 }}
              className="bg-gray-900 border border-amber-500/30 rounded-xl shadow-2xl p-6 w-full max-w-sm text-center"
            >
              <p className="text-white font-semibold mb-1">Still there?</p>
              <p className="text-sm text-gray-400 mb-4">
                You'll be logged out in {idleTimer.secondsRemaining}s due to inactivity.
              </p>
              <button
                onClick={idleTimer.stayActive}
                className="w-full py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black font-medium transition-colors"
              >
                Stay logged in
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function NotificationBell() {
  const { user } = useAuth();
  const router = useRouter();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);

  const fetchNotifications = async () => {
    if (!user) return;
    try {
      const [notifRes, countRes] = await Promise.all([
        api.get('/notifications'),
        api.get('/notifications/count'),
      ]);
      setNotifications(notifRes.data);
      setUnreadCount(countRes.data.count);
    } catch (error: any) {
      if (error.response?.status === 401) {
        setNotifications([]);
        setUnreadCount(0);
      }
    }
  };

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 30000);
    return () => clearInterval(interval);
  }, [user]);

  const markAsRead = async (id: string) => {
    try {
      await api.put(`/notifications/${id}/read`);
      setNotifications(prev =>
        prev.map(n => (n.id === id ? { ...n, read: true } : n))
      );
      setUnreadCount(prev => Math.max(0, prev - 1));
    } catch {
      // silently fail
    }
  };

  const markAllAsRead = async () => {
    try {
      await api.put('/notifications/read-all');
      setNotifications(prev => prev.map(n => ({ ...n, read: true })));
      setUnreadCount(0);
    } catch {
      // silently fail
    }
  };

  const formatTime = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const diff = Math.floor((now.getTime() - date.getTime()) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  };

  return (
    <div className="relative">
      <button
        onClick={() => { setOpen(!open); if (!open) fetchNotifications(); }}
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        className="relative p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/5 transition-all"
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 bg-red-500 rounded-full text-[10px] font-bold text-white flex items-center justify-center">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0" onClick={() => setOpen(false)} />
          <motion.div
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            className="absolute right-0 mt-2 w-80 bg-gray-900 border border-gray-700 rounded-lg shadow-xl z-50 overflow-hidden"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
              <p className="text-sm font-medium text-white">Notifications</p>
              {unreadCount > 0 && (
                <button
                  onClick={markAllAsRead}
                  className="text-xs text-emerald-400 hover:text-emerald-300 transition-colors"
                >
                  Mark all read
                </button>
              )}
            </div>
            <div className="max-h-80 overflow-y-auto">
              {notifications.length === 0 ? (
                <div className="px-4 py-6 text-center text-sm text-gray-500">
                  No notifications yet
                </div>
              ) : (
                notifications.map(n => (
                  <div
                    key={n.id}
                    className={`px-4 py-3 border-b border-gray-800 hover:bg-white/5 cursor-pointer transition-colors ${
                      !n.read ? 'bg-emerald-500/5' : ''
                    }`}
                    onClick={() => {
                      if (!n.read) markAsRead(n.id);
                      setOpen(false);
                      // Notifications created before they carried a link: a vulnerability request still opens its approval tab.
                      const target = n.linkUrl || (n.type === 'VULNERABILITY_REQUESTED' && n.relatedId ? `/dashboard/vulnerabilities?tab=pending&focus=${encodeURIComponent(n.relatedId)}` : undefined);
                      // Only in-app paths (e.g. /dashboard/quiz); never an external or protocol-relative URL.
                      if (target?.startsWith('/') && !target.startsWith('//')) router.push(target);
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm truncate ${!n.read ? 'font-medium text-white' : 'text-gray-300'}`}>
                          {n.title}
                        </p>
                        <p className="text-xs text-gray-500 mt-0.5 line-clamp-2">{n.message}</p>
                        <p className="text-[10px] text-gray-600 mt-1">{formatTime(n.createdAt)}</p>
                      </div>
                      {!n.read && (
                        <div className="mt-1 w-2 h-2 bg-emerald-400 rounded-full shrink-0" />
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </motion.div>
        </>
      )}
    </div>
  );
}

function UserDropdown({ user, logout, router }: { user: any; logout: () => Promise<void>; router: any }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-label="Account menu"
        aria-expanded={open}
        className="flex items-center gap-2 p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/5 transition-all"
      >
        <UserCircle className="w-6 h-6" />
        <ChevronDown className="w-3 h-3" />
      </button>

      <AnimatePresence>
        {open && (
          <>
            <motion.div
              className="fixed inset-0 z-40"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: -6, transition: { duration: 0.12 } }}
              transition={{ type: 'spring', stiffness: 400, damping: 28 }}
              style={{ transformOrigin: 'top right' }}
              className="absolute right-0 mt-2 w-48 bg-gray-900 border border-gray-700 rounded-lg shadow-xl z-50 overflow-hidden"
            >
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.04 }}
                className="px-4 py-3 border-b border-gray-700"
              >
                <p className="text-sm font-medium text-white truncate">{user.fullName || user.username}</p>
                <p className="text-xs text-emerald-400">{roleLabel(user.role)}</p>
              </motion.div>
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 }}>
                <Link
                  href="/dashboard/profile"
                  className="flex items-center gap-2 px-4 py-2.5 text-sm text-gray-300 hover:bg-white/5 hover:text-white transition-all"
                  onClick={() => setOpen(false)}
                >
                  <UserCircle className="w-4 h-4" /> My Profile
                </Link>
              </motion.div>
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.12 }}>
                <button
                  onClick={async () => { await logout(); router.push('/login'); }}
                  className="flex items-center gap-2 w-full px-4 py-2.5 text-sm text-gray-300 hover:bg-red-500/10 hover:text-red-400 transition-all"
                >
                  <LogOut className="w-4 h-4" /> Logout
                </button>
              </motion.div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

function ForceChangePasswordGate() {
  const { logout, refreshUser } = useAuth();
  const { settings } = useBranding();
  // Admin-configured policy (GET /settings is allowed during a forced change).
  // The server re-checks it, so this is only for an early, accurate message.
  const minLength: number = settings?.security?.passwordMinLength ?? 8;
  const router = useRouter();
  const [form, setForm] = useState({ newPassword: '', confirmPassword: '' });
  const [visibility, setVisibility] = useState({ new: false, confirm: false });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (form.newPassword !== form.confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    if (form.newPassword.length < minLength) {
      setError(`Password must be at least ${minLength} characters`);
      return;
    }
    setSaving(true);
    try {
      // No current password required here — this is a forced change (new
      // account or admin-issued temp password), and the user already
      // proved possession of it by logging in with it.
      await api.post('/auth/change-password', {
        newPassword: form.newPassword,
      });
      await refreshUser();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Password change failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-cyber-bg flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        className="w-full max-w-md bg-cyber-surface border border-cyber-border rounded-2xl p-8"
      >
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center">
            <Lock className="w-5 h-5 text-amber-400" />
          </div>
          <h1 className="text-lg font-semibold text-white">Password Change Required</h1>
        </div>
        <p className="text-sm text-gray-400 mb-6">
          For security, you must set a new password before continuing.
          {settings?.security && ` It must be at least ${minLength} characters.`}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          {(['new', 'confirm'] as const).map((field) => {
            const key = field === 'new' ? 'newPassword' : 'confirmPassword';
            const label = field === 'new' ? 'New Password' : 'Confirm New Password';
            return (
              <div key={field}>
                <label className="block text-xs font-medium text-gray-400 mb-1.5">{label}</label>
                <div className="relative">
                  <input
                    type={visibility[field] ? 'text' : 'password'}
                    value={form[key]}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                    required
                    className="w-full px-3 py-2 pr-10 rounded-lg bg-gray-800/50 border border-gray-700 focus:border-emerald-500 text-sm text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setVisibility({ ...visibility, [field]: !visibility[field] })}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                  >
                    {visibility[field] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            );
          })}

          {error && <p className="text-sm text-red-400">{error}</p>}

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black font-medium transition-colors disabled:opacity-50"
          >
            {saving ? 'Updating...' : 'Change Password'}
          </button>

          <button
            type="button"
            onClick={async () => { await logout(); router.push('/login'); }}
            className="w-full py-2 text-sm text-gray-500 hover:text-gray-300 transition-colors"
          >
            Log out instead
          </button>
        </form>
      </motion.div>
    </div>
  );
}
