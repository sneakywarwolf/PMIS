'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { animate, motion, useReducedMotion } from 'framer-motion';
import {
  Activity, FolderOpen, ShieldCheck, Users, TrendingUp,
  Clock, AlertCircle, CheckCircle, FileText, ShieldAlert, HelpCircle,
} from 'lucide-react';
import { useAuth } from '@/contexts/auth-context';
import { useBranding } from '@/contexts/branding-context';
import { useSeverity } from '@/lib/severity';
import { DashboardGreetingHero } from '@/components/dashboard-greeting-hero';
import { LiveUsersBadge } from '@/components/live-users-badge';
import { RevealSection, SectionHeading } from '@/components/reveal-section';
import { ChartFilter, DashboardEngagements } from '@/components/dashboard-engagements';
import { DashboardRankings } from '@/components/dashboard-rankings';
import { MyTeamCard, type MyTeam } from '@/components/my-team-card';
import { DashboardCustomize, Slot, useDashboardLayout } from '@/components/dashboard-customize';
import { TlComparison } from '@/components/tl-comparison';
import { FindingsHeatmap } from '@/components/findings-heatmap';
import { Sparkline } from '@/components/sparkline';
import { useEngagements } from '@/lib/use-engagements';
import { weeklyDelta, weeklySeries } from '@/lib/trends';
import { SEVERITY_COLORS, TOOLTIP_STYLE, statusColor, statusKey } from '@/lib/chart-theme';
import type { Counts } from '@/lib/risk';
import { api } from '@/contexts/auth-context';
import { formatDateTimeSeconds, formatNumber } from '@/lib/datetime';
import {
  PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
} from 'recharts';

export default function DashboardPage() {
  const { user } = useAuth();
  const { settings, settingsLoaded, can, permissionsLoaded } = useBranding();
  const sev = useSeverity();
  const router = useRouter();
  const [stats, setStats] = useState<any>(null);
  const [vulnTrends, setVulnTrends] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [quizToday, setQuizToday] = useState<any>(null);
  const [view, setView] = useState<'team' | 'self'>('team');
  const layout = useDashboardLayout(user?.id);
  const [myTeam, setMyTeam] = useState<MyTeam | null>(null);
  useEffect(() => { api.get('/users/my-team').then((r) => setMyTeam(r.data || null)).catch(() => setMyTeam(null)); }, [user?.id]);
  const [external, setExternal] = useState<ChartFilter>({});
  // One engagements fetch shared by the table, KPI sparklines and heatmap.
  const engagements = useEngagements(view);
  const clearExternal = useCallback((key: keyof ChartFilter) => setExternal((e) => ({ ...e, [key]: undefined })), []);
  const reduceMotion = useReducedMotion();
  const filterEngagements = (f: ChartFilter) => {
    setExternal(f);
    document.getElementById('engagements')?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };
  const series = weeklySeries(engagements.rows ?? []);

  useEffect(() => {
    if (!user || !permissionsLoaded) return;
    if (!can('quiz.play')) { setQuizToday(null); return; }
    api.get('/quiz/today').then((res) => setQuizToday(res.data)).catch(() => setQuizToday(null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, permissionsLoaded]);

  useEffect(() => {
    if (!user || !permissionsLoaded) return;
    fetchStats();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, permissionsLoaded]);

  // Reuses the app-wide settings the branding provider already fetched once
  // per session, instead of this page issuing its own duplicate GET /settings.
  useEffect(() => {
    if (!user || !settingsLoaded) return;
    const seconds = settings?.appearance?.dashboardRefreshIntervalSeconds;
    if (!seconds || seconds <= 0) return;
    const interval = setInterval(fetchStats, seconds * 1000);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, settingsLoaded, settings?.appearance?.dashboardRefreshIntervalSeconds]);

  const fetchStats = async () => {
    try {
      let statsRes;
      let vulnRes;
      // Which figures a role gets follows Settings > RBAC: organisation-wide, then team, else trends only.
      if (can('dashboard.org_stats')) {
        [statsRes, vulnRes] = await Promise.all([
          api.get('/dashboard/admin'),
          api.get('/dashboard/vulnerabilities'),
        ]);
      } else if (can('dashboard.team_stats')) {
        [statsRes, vulnRes] = await Promise.all([
          api.get('/dashboard/team'),
          api.get('/dashboard/vulnerabilities'),
        ]);
      } else {
        vulnRes = await api.get('/dashboard/vulnerabilities');
      }
      setStats(statsRes?.data ?? null);
      setVulnTrends(vulnRes?.data ?? null);
    } catch (error: any) {
      if (error.response?.status === 401) {
        router.push('/login');
      } else {
        console.error('Failed to fetch stats:', error);
      }
    } finally {
      setLoading(false);
    }
  };

  const isAdmin = can('dashboard.org_stats');
  const pageTitle = isAdmin ? 'Admin Dashboard' : 'Dashboard';

  // Build project status chart data
  const projectStatusData = stats?.projects?.byStatus
    ? stats.projects.byStatus.map((s: any) => ({
        name: s.status.replace('_', ' '),
        value: s._count.status,
      }))
    : stats?.projectStats
    ? [
        { name: 'Not Started', value: stats.projectStats.notStarted || 0 },
        { name: 'In Progress', value: stats.projectStats.inProgress || 0 },
        { name: 'Awaiting Review', value: stats.projectStats.awaitingReview || 0 },
        { name: 'Completed', value: stats.projectStats.completed || 0 },
      ].filter(d => d.value > 0)
    : [];

  // Build severity chart data
  const severityData = vulnTrends?.bySeverity
    ? Object.entries(vulnTrends.bySeverity).map(([name, value]) => ({
        name: sev.label(name),
        value: value as number,
        fill: settings?.workflow?.severityColors?.[name] || SEVERITY_COLORS[name] || '#6b7280',
      }))
    : [];

  return (
    <div className="flex flex-col gap-6">
      <DashboardGreetingHero name={user?.fullName || user?.username || 'there'} pageTitle={pageTitle} />

      {quizToday && (
        <Link
          href="/dashboard/quiz"
          className="glass-card flex items-center gap-3 px-4 py-3 rounded-xl hover:border-cyan-500/30 transition-all"
        >
          <HelpCircle className="w-5 h-5 text-cyan-400 shrink-0" />
          <p className="text-sm text-gray-200">
            {'correctIndex' in quizToday
              ? "Today's Quiz answer has been revealed — see how you did."
              : quizToday.alreadyAnswered
              ? "You've answered today's Quiz — check back after the reveal."
              : 'New Question of the Day is live — answer it now.'}
          </p>
        </Link>
      )}

      <div className="flex items-center justify-between">
        <p className="text-gray-400 text-sm">Overview of your VAPT operations</p>
        <div className="flex flex-col items-end gap-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
              <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-sm text-emerald-400 font-mono">SYSTEM ONLINE</span>
            </div>
            <LiveUsersBadge />
          </div>
          <DashboardCustomize layout={layout} />
        </div>
      </div>

      {/* Overview */}
      {loading ? <SectionSkeleton rows={1} cards={4} /> : (
<>
      <RevealSection>
        <SectionHeading>Overview</SectionHeading>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            title="Total Projects"
            value={stats?.projects?.total ?? stats?.projectStats?.total ?? 0}
            icon={FolderOpen}
            color="emerald"
            href="/dashboard/projects"
            context="View all projects"
            trend={engagements.rows ? { values: series.total, delta: weeklyDelta(series.total) } : undefined}
          />
          <StatCard
            title="Active Assessments"
            value={stats?.projectStats?.inProgress ?? 0}
            icon={Activity}
            color="cyan"
            href="/dashboard/projects?status=IN_PROGRESS"
            context="View projects in progress"
            trend={engagements.rows ? { values: series.active, delta: weeklyDelta(series.active) } : undefined}
          />
          <StatCard
            title="Vulnerabilities"
            value={vulnTrends?.total ?? stats?.findings ?? 0}
            icon={ShieldCheck}
            color="amber"
            href="/dashboard/vulnerabilities"
            context="Browse vulnerability database"
            trend={engagements.rows ? { values: series.vulns, delta: weeklyDelta(series.vulns) } : undefined}
          />
          <StatCard
            title="Team Members"
            value={stats?.users?.active ?? stats?.testerStats?.length ?? 0}
            icon={Users}
            color="violet"
            href={isAdmin ? '/dashboard/users' : undefined}
            context={isAdmin ? 'Manage team members' : 'Active team members'}
          />
        </div>
      </RevealSection>
</>
      )}

      <Slot layout={layout} id="rankings">
      {/* Competitive rankings */}
      <RevealSection delay={0.03}>
        <SectionHeading>Leaderboards</SectionHeading>
        <DashboardRankings />
      </RevealSection>
      </Slot>

      <Slot layout={layout} id="engagements">
      {/* My team */}
      {myTeam && (
        <Slot layout={layout} id="myteam">
          <RevealSection delay={0.04}>
            <SectionHeading>My Team</SectionHeading>
            <MyTeamCard team={myTeam} />
          </RevealSection>
        </Slot>
      )}

      {/* Engagements */}
      <RevealSection delay={0.05}>
        <div id="engagements" className="scroll-mt-6">
          <SectionHeading>Engagements</SectionHeading>
          <DashboardEngagements
            data={engagements}
            view={view}
            onViewChange={setView}
            external={external}
            onClearExternal={clearExternal}
          />
        </div>
      </RevealSection>
      </Slot>

      <Slot layout={layout} id="charts">
      {loading ? <SectionSkeleton rows={1} h="h-72" /> : (
<>
      {/* Charts */}
      <RevealSection delay={0.1} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="glass-card rounded-xl p-6">
          <h2 className="text-lg font-semibold text-white mb-1">Projects by Status</h2>
          <p className="text-xs text-gray-500 mb-3">Click a slice to filter Engagements</p>
          {projectStatusData.length > 0 ? (
            <ResponsiveContainer width="100%" height={250}>
              <PieChart>
                <Pie
                  data={projectStatusData}
                  cx="50%"
                  cy="45%"
                  innerRadius={55}
                  outerRadius={85}
                  paddingAngle={2}
                  stroke="none"
                  dataKey="value"
                  cursor="pointer"
                  onClick={(d: any) => filterEngagements({ status: statusKey(d.name) })}
                >
                  {projectStatusData.map((d: any) => (
                    <Cell key={d.name} fill={statusColor(d.name)} />
                  ))}
                </Pie>
                <text x="50%" y="45%" textAnchor="middle" dominantBaseline="middle" fill="#fff" className="text-2xl font-bold tabular-nums">
                  {projectStatusData.reduce((n: number, d: any) => n + d.value, 0)}
                </text>
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={{ color: '#fff' }}
                />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-gray-500 text-sm text-center py-12">No project data</p>
          )}
        </div>

        <div className="glass-card rounded-xl p-6">
          <h2 className="text-lg font-semibold text-white mb-1">Findings by Severity</h2>
          <p className="text-xs text-gray-500 mb-3">Click a bar to filter Engagements</p>
          {severityData.length > 0 ? (
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={severityData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#374151" vertical={false} />
                <XAxis dataKey="name" stroke="#9ca3af" />
                <YAxis stroke="#9ca3af" allowDecimals={false} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  itemStyle={{ color: '#fff' }}
                />
                <Bar
                  dataKey="value"
                  radius={[4, 4, 0, 0]}
                  cursor="pointer"
                  onClick={(d: any) => filterEngagements({ severity: String(d.name).toLowerCase() as keyof Counts })}
                >
                  {severityData.map((entry: any, index: number) => (
                    <Cell key={`cell-${index}`} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-gray-500 text-sm text-center py-12">No findings data</p>
          )}
        </div>
      </RevealSection>
</>
      )}
      </Slot>

      <Slot layout={layout} id="tls">
      {/* Team Lead comparison — ADMIN/AVP only (endpoint is role-guarded too) */}
      {can('dashboard.tl_comparison') && (
        <RevealSection delay={0.12}>
          <SectionHeading>Team Leads</SectionHeading>
          <TlComparison onSelect={(tl, status) => filterEngagements({ tl, status })} />
        </RevealSection>
      )}
      </Slot>

      <Slot layout={layout} id="heatmap">
      {/* Heatmap */}
      <RevealSection delay={0.13}>
        <SectionHeading>Findings Heatmap</SectionHeading>
        <FindingsHeatmap rows={engagements.rows} onSelect={(severity) => filterEngagements({ severity })} />
      </RevealSection>
      </Slot>

      <Slot layout={layout} id="main">
      {loading ? <SectionSkeleton rows={1} h="h-72" /> : (
<>
      {/* Main Content Grid */}
      <RevealSection delay={0.15} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Team Breakdown (Admin / TL) */}
        <motion.div
          whileHover={{ y: -2 }}
          className="lg:col-span-2 glass-card rounded-xl p-6"
        >
          <h2 className="text-lg font-semibold text-white mb-4">
            {isAdmin ? 'All Projects' : "Team Breakdown"}
          </h2>
          {stats?.testerStats?.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-gray-700">
                    <th className="px-4 py-2 text-sm font-medium text-gray-400">Tester</th>
                    <th className="px-4 py-2 text-sm font-medium text-gray-400">Active Projects</th>
                    <th className="px-4 py-2 text-sm font-medium text-gray-400">Completed</th>
                    <th className="px-4 py-2 text-sm font-medium text-gray-400">Pending Reviews</th>
                    <th className="px-4 py-2 text-sm font-medium text-gray-400">Total Findings</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.testerStats.map((t: any, i: number) => (
                    <tr key={i} className="border-b border-gray-700/50 hover:bg-white/5 transition-colors">
                      <td className="px-4 py-2 text-sm text-white">{t.username}</td>
                      <td className="px-4 py-2 text-sm text-cyan-400">{t.activeProjects}</td>
                      <td className="px-4 py-2 text-sm text-emerald-400">{t.completedProjects}</td>
                      <td className="px-4 py-2 text-sm text-yellow-400">{t.pendingReviews}</td>
                      <td className="px-4 py-2 text-sm text-white">{t.totalFindings}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : stats?.projects?.byStatus ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {stats.projects.byStatus.map((s: any) => (
                <div key={s.status} className="p-4 rounded-lg bg-white/5 text-center">
                  <p className="text-2xl font-bold text-white">{s._count.status}</p>
                  <p className="text-xs text-gray-400 mt-1">{s.status.replace('_', ' ')}</p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-gray-500 text-sm">No team data</p>
          )}
        </motion.div>

        {/* Quick Actions */}
        <motion.div
          whileHover={{ y: -2 }}
          className="glass-card rounded-xl p-6"
        >
          <h2 className="text-lg font-semibold text-white mb-4">Quick Actions</h2>
          <div className="space-y-3">
            {can('projects.create') && <QuickAction
              href="/dashboard/projects/new"
              icon={FolderOpen}
              label="New Project"
              description="Create a new assessment"
            />}
            {can('vulns.view') && <QuickAction
              href="/dashboard/vulnerabilities"
              icon={ShieldCheck}
              label="Vuln Database"
              description="Browse vulnerability DB"
            />}
            {can('vulns.review_requests') && (
              <QuickAction
                href="/dashboard/vulnerabilities?tab=pending"
                icon={AlertCircle}
                label="Pending Approvals"
                description="Review pending vuln requests"
              />
            )}
            {can('reports.page') && <QuickAction
              href="/dashboard/reports"
              icon={FileText}
              label="Reports"
              description="View generated reports"
            />}
          </div>
        </motion.div>
      </RevealSection>
</>
      )}
      </Slot>

      <Slot layout={layout} id="activity">
      {/* Activity */}
      {can('dashboard.activity_log') && <RecentActivity delay={0.2} />}
      </Slot>
    </div>
  );
}

/** Counts 0 → `to` over 0.8s; skipped under prefers-reduced-motion. */
function CountUp({ to }: { to: number }) {
  const reduce = useReducedMotion();
  const [n, setN] = useState(reduce ? to : 0);
  useEffect(() => {
    if (reduce) return setN(to);
    const controls = animate(0, to, { duration: 0.8, ease: 'easeOut', onUpdate: (v) => setN(Math.round(v)) });
    return () => controls.stop();
  }, [to, reduce]);
  return <>{formatNumber(n)}</>;
}

function StatCard({ title, value, icon: Icon, color, href, context, trend }: any) {
  const colorMap: any = {
    emerald: 'text-emerald-400 bg-emerald-500/10',
    cyan: 'text-cyan-400 bg-cyan-500/10',
    amber: 'text-amber-400 bg-amber-500/10',
    violet: 'text-violet-400 bg-violet-500/10',
  };

  const card = (
    <motion.div
      whileHover={href ? { scale: 1.02, y: -2 } : undefined}
      className={`glass-card rounded-xl p-5 group ${href ? 'cursor-pointer' : ''}`}
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-gray-400">{title}</p>
          <p className="text-2xl font-bold text-white mt-1 tabular-nums"><CountUp to={Number(value) || 0} /></p>
        </div>
        <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${colorMap[color]}`}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
      {trend && (
        <div className={`mt-3 flex items-center justify-between gap-2 ${colorMap[color].split(' ')[0]}`}>
          <span className={`text-xs tabular-nums ${trend.delta > 0 ? 'text-emerald-400' : 'text-gray-500'}`}>
            {trend.delta > 0 ? '+' : ''}{trend.delta} this week
          </span>
          <Sparkline values={trend.values} />
        </div>
      )}
      {context && (
        <p className="text-xs text-gray-500 mt-3 group-hover:text-gray-300 transition-colors">{context}</p>
      )}
    </motion.div>
  );

  return href ? <Link href={href}>{card}</Link> : card;
}

function QuickAction({ href, icon: Icon, label, description }: any) {
  return (
    <Link
      href={href}
      className="flex items-center gap-3 p-3 rounded-lg bg-white/5 hover:bg-white/10 transition-all group"
    >
      <div className="w-10 h-10 rounded-lg bg-emerald-500/10 flex items-center justify-center group-hover:bg-emerald-500/20 transition-all">
        <Icon className="w-5 h-5 text-emerald-400" />
      </div>
      <div>
        <p className="text-sm font-medium text-white">{label}</p>
        <p className="text-xs text-gray-400">{description}</p>
      </div>
    </Link>
  );
}

const ROLE_LABELS: Record<string, string> = { ADMIN: 'Admin', AVP: 'AVP', TEAM_LEAD: 'Team Lead', TESTER: 'Tester' };

/** What was done, in words; anything not listed falls back to the action name in lower case. */
const ACTION_TEXT: Record<string, string> = {
  LOGIN: 'logged in',
  LOGOUT: 'logged out',
  PASSWORD_CHANGE: 'changed their password',
  PASSWORD_RESET: 'reset a password',
  USER_CREATED: 'created a user',
  USER_UPDATED: 'updated a user',
  USER_DELETED: 'deleted a user',
  TEAM_ASSIGNED: 'assigned a team',
  PROJECT_CREATED: 'created a project',
  PROJECT_EXPORTED: 'exported a project',
  PROJECT_IMPORTED: 'imported a project',
  PROJECT_UPDATED: 'updated a project',
  PROJECT_REASSIGNED: 'reassigned a project',
  PROJECT_SUBMITTED: 'submitted a project',
  PROJECT_APPROVED: 'approved a project',
  PROJECT_REJECTED: 'rejected a project',
  PROJECT_DELETED: 'deleted a project',
  REPORT_GENERATED: 'generated a report',
  REPORT_DELETED: 'deleted a report',
  TEMPLATE_UPLOADED: 'uploaded a report template',
  TEMPLATE_ACTIVATED: 'activated a report template',
  TEMPLATE_DEACTIVATED: 'deactivated a report template',
  TEMPLATE_DELETED: 'deleted a report template',
  TEMPLATE_FIELD_ADDED: 'added a template field',
  VULNERABILITY_REQUESTED: 'requested a new vulnerability',
  VULNERABILITY_APPROVED: 'approved a vulnerability',
  VULNERABILITY_REJECTED: 'rejected a vulnerability',
  VULNERABILITY_CREATED: 'added a vulnerability',
  VULNERABILITY_UPDATED: 'updated a vulnerability',
  VULNERABILITY_DELETED: 'deleted a vulnerability',
  SETTINGS_UPDATED: 'changed the settings',
  ACCOUNT_LOCKED: 'was temporarily locked',
  ACCOUNT_LOCK_EXPIRED: 'was unlocked automatically',
  ACCOUNT_UNLOCKED: 'unlocked an account',
};

/** Admin-only activity log: who (name and role), what they did, and exactly when. */
function RecentActivity({ delay }: { delay?: number }) {
  const [activity, setActivity] = useState<any[]>([]);

  useEffect(() => {
    api.get('/dashboard/activity?limit=15')
      .then((res) => setActivity(res.data))
      .catch(() => setActivity([]));
  }, []);

  if (activity.length === 0) return null;

  return (
    <RevealSection delay={delay}>
      <SectionHeading>Activity Log</SectionHeading>
      <div className="glass-card rounded-xl p-6">
        <div className="space-y-3">
          {activity.map((log: any) => {
            const name = log.actor?.fullName || log.actor?.username || 'Deleted user';
            const role = log.actor?.role ? ROLE_LABELS[log.actor.role] || log.actor.role : null;
            return (
              <div key={log.id} className="flex items-start gap-3 pb-3 border-b border-gray-800 last:border-0 last:pb-0">
                <div className="w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center shrink-0 mt-0.5">
                  <Clock className="w-4 h-4 text-gray-400" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-white">
                    <span className="font-medium">{name}</span>
                    {role && <span className="text-gray-500"> ({role})</span>}{' '}
                    <span className="text-gray-300">{ACTION_TEXT[log.action] || String(log.action).replace(/_/g, ' ').toLowerCase()}</span>
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5 tabular-nums">
                    <time dateTime={new Date(log.timestamp).toISOString()}>{formatDateTimeSeconds(log.timestamp)}</time>
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </RevealSection>
  );
}

/** Layout-matching placeholder so the page doesn't jump when data arrives. */
/** Placeholder for a stats-dependent section while /dashboard stats load — the rest of the page is already usable. */
function SectionSkeleton({ rows = 1, cards = 0, h = 'h-72' }: { rows?: number; cards?: number; h?: string }) {
  const block = (cls: string, key?: number) => <div key={key} className={`${cls} rounded-xl bg-white/5 animate-pulse`} />;
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      {cards > 0 && <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">{Array.from({ length: cards }).map((_, i) => block('h-32', i))}</div>}
      {cards === 0 && Array.from({ length: rows }).map((_, i) => block(h, i))}
    </div>
  );
}
