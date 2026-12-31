'use client';
export const dynamic = 'force-dynamic';
import { ScopeWarning, OutOfScopeBadge } from '@/components/scope-warning';
import { shows, categoryOptions } from '@/lib/compliance';
import { AiFeaturesField } from '@/components/ai-features-field';
import { asksAboutAiFeatures } from '@/lib/ai-features';
import { useEffect, useState, useCallback, useRef } from 'react';
import { ExportProjectButton } from '@/components/project-transfer';
import { createPortal } from 'react-dom';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { READINESS, readinessOf } from '@/lib/finding-readiness';
import { PocThumbnail } from '@/components/poc-thumbnail';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft,
  Plus,
  Search,
  X,
  Loader2,
  ShieldAlert,
  Trash2,
  Pencil,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Image as ImageIcon,
  Save,
  FileText,
  AlertTriangle,
  CheckCircle,
  AlertCircle,
  Eye,
  Download,
  Upload,
} from 'lucide-react';
import { api, useAuth } from '@/contexts/auth-context';
import { NetworkLimitationCaution } from '@/components/network-limitation-caution';
import { ScopeImportButton } from '@/components/scope-import-button';
import { ScopeToggle } from '@/components/scope-toggle';
import { triggerDownload } from '@/lib/download';
import { useConfirm } from '@/components/confirm-provider';
import { useToast } from '@/components/toast-provider';
import { PasswordGeneratorButton } from '@/components/password-generator-button';
import { NessusImportDialog } from '@/components/nessus-import-dialog';
import { FortifyImportDialog } from '@/components/fortify-import-dialog';
import { AsvDetailFields, AsvReportPanel, type AsvDetails } from '@/components/asv';
import { PillSwitch } from '@/components/pill-switch';
import { useSeverity } from '@/lib/severity';
import { ProjectFindingsImportDialog, ImportFormatInfo, IMPORT_MAX_BYTES, IMPORT_MAX_FILES } from '@/components/project-findings-import-dialog';
import { stripCvssPrefix } from '@/lib/cvss';
import { toDateInputValue, formatDate, formatDateTime } from '@/lib/datetime';
import { formatReportDate } from '@/lib/report-date';
import { TRANSITION_VARIANTS, TRANSITION_TIMING } from '@/lib/page-transitions';
import { useBranding } from '@/contexts/branding-context';

const severityColors: Record<string, string> = {
  Critical: 'bg-red-500/10 text-red-400 border-red-500/20',
  High: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
  Medium: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20',
  Low: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  Info: 'bg-gray-500/10 text-gray-400 border-gray-500/20',
};

const statusColors: Record<string, string> = {
  DRAFT: 'bg-gray-700 text-gray-300',
  SUBMITTED: 'bg-blue-900/50 text-blue-400',
  APPROVED: 'bg-emerald-900/50 text-emerald-400',
  REJECTED: 'bg-red-900/50 text-red-400',
};

const complianceStatusColors: Record<string, string> = {
  'Compliant': 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  'Non-Compliant': 'bg-red-500/10 text-red-400 border-red-500/20',
  'In-Progress': 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20',
};

interface Vulnerability {
  id: string;
  name: string;
  severity: string;
  cvssScore: number | null;
  cvssVector: string | null;
  // Only set on project-scoped (Nessus) records: nessus | calculated | unresolved.
  cvssVectorSource?: 'nessus' | 'calculated' | 'unresolved' | null;
  description: string;
  impact: string;
  remediation: string;
  references: string;
  cveId: string | null;
  cweId: string | null;
  category?: 'APPLICATION_API' | 'NETWORK';
}

interface PocStep {
  id?: string;
  stepNo: number;
  description: string;
  imagePath?: string | null;
  // Further PoCs of the step, in order; `imagePath` is the first.
  extraImagePaths?: string[];
}

/** A step's PoC images in order: the first one, then the rest. */
const stepImages = (s: PocStep): string[] => [s.imagePath, ...(s.extraImagePaths ?? [])].filter((p): p is string => !!p);
const withStepImages = (s: PocStep, list: string[]): PocStep => ({ ...s, imagePath: list[0] ?? null, extraImagePaths: list.slice(1) });
const MAX_POC_IMAGES = 20;
/** `poc/<uuid>_name.png` -> `name.png` */
const pocFileLabel = (path: string) => path.replace(/^poc\/[0-9a-f-]{36}_/, '');

interface Finding {
  id: string;
  /** Affected instances that are not in the project's scope. */
  outOfScope?: string[];
  projectId: string;
  vulnId: string;
  vulnerability: Vulnerability;
  // 'VA Finding' for scan imports (Nessus); null for findings from the Vulnerability DB.
  classification?: string | null;
  // 'VA' = Nessus import (project-scoped), 'PT' = added from the Vulnerability DB.
  findingType?: 'VA' | 'PT';
  testerNotes: string;
  evidencePaths: string[];
  status: string;
  affectedInstances: string[];
  authenticationType: string | null;
  proofOfConcept: string | null;
  vulnerabilityDependency: string | null;
  closureRemarks: string | null;
  reportStatus: string;
  cvssScoreOverride: number | null;
  cvssVectorOverride: string | null;
  pocSteps: PocStep[];
  pocComplete: boolean;
  pocReadiness: 'ready' | 'steps_missing' | 'poc_missing' | 'both_missing';
  createdAt: string;
}

interface Project {
  scopeUnchecked?: boolean;
  id: string;
  name: string;
  clientName: string;
  scope: string;
  status: string;
  complianceStatus: string | null;
  startDate: string;
  startDateChangedAt?: string | null;
  endDate?: string;
  category: string;
  subType: string;
  appVersion?: string;
  location?: string;
  clientSpocName?: string;
  clientSpocDesignation?: string;
  clientSpocEmail?: string;
  asvDetails?: AsvDetails | null;
  asvScanName?: string | null;
  asvPdfName?: string | null;
  documentVersion?: string;
  toolsUsed?: string;
  testingEnvironment?: string;
  qaReviewerName?: string;
  applicationDetails?: string;
  testingType?: string;
  loginSystemTypes?: string;
  applicationNature?: string;
  testingLimitation?: string;
  aiFeatures?: boolean;
  mobilePlatform?: string;
  sha1?: string;
  codeLocation?: string;
  systemUsername?: string;
  systemHostname?: string;
  loc?: string;
  externalInternal?: string;
  networkActivityType?: string;
  totalScopeCount?: number;
  networkScope?: { ip: string; domainHostname: string; purpose: string }[];
  toolsUsedTable?: { name: string; version: string; licenseType: string }[];
  /** The first rows only; the full Site Map can be 100k rows. */
  siteMap?: { directoryName: string; fileName: string }[] | null;
  siteMapCount?: number;
  nmapPorts?: { id: string; ip: string; port: string; protocol: string; service: string; status: string; sources?: string[]; bySource?: Record<string, { service: string; status: string }> }[];
  quarter?: string;
  complianceType?: string;
  tester: { id: string; username: string; email: string; fullName?: string | null };
  tl: { id: string; username: string; email: string; fullName?: string | null };
  template?: { id: string; name: string; projectType: string } | null;
  findings: Finding[];
  // Post-completion edits, oldest first. Only sent to Team Leads / Admins.
  changes?: ProjectChange[];
}

interface ProjectChange {
  id: string;
  field: string;
  oldValue: unknown;
  newValue: unknown;
  changedByName: string;
  changedAt: string;
}

const CHANGE_LABELS: Record<string, string> = {
  name: 'Project Name', clientName: 'Client', scope: 'Scope', startDate: 'Start Date', endDate: 'End Date',
  templateId: 'Template', complianceStatus: 'Compliance Status', complianceType: 'Compliance Type',
  appVersion: 'App Version', location: 'Location', clientSpocName: 'Client SPOC Name', clientSpocDesignation: 'Client SPOC Designation', clientSpocEmail: 'Client SPOC Email ID', documentVersion: 'Document Version',
  toolsUsedTable: 'Tools Used', testingEnvironment: 'Testing Environment', qaReviewerName: 'QA Reviewer',
  applicationDetails: 'Application Details', testingType: 'Testing Type', loginSystemTypes: 'Login Systems',
  applicationNature: 'Application Nature', testingLimitation: 'Testing Limitation', mobilePlatform: 'Android/iOS',
  sha1: 'SHA-1', codeLocation: 'Code Location', systemUsername: 'Scanning System Username', systemHostname: 'Scanning System Hostname', loc: 'Line of Code (LOC)', externalInternal: 'Scope Exposure', networkActivityType: 'Network Activity Type',
  totalScopeCount: 'Total Scope Count', networkScope: 'Network Scope', quarter: 'Quarter/Frequency', aiFeatures: 'AI Features',
};

const REPORT_BLOCKED_MESSAGE = 'Add findings, or set the project status to Compliant, before generating a report.';

const changeLabel = (field: string) =>
  field.startsWith('customFieldValues.') ? field.slice('customFieldValues.'.length) : CHANGE_LABELS[field] || field;

const changeValue = (v: unknown) =>
  v === null || v === undefined ? 'empty' : typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : JSON.stringify(v);

interface SiteMapImportStatus {
  id: string;
  fileName: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  totalRows: number | null;
  processedRows: number;
  importedRows: number;
  duplicateRows: number;
  rejectedRows: number;
  rejections: { line: number; value: string; reason: string }[] | null;
  error: string | null;
}

function SiteMapImportPanel({ imp, onRetry }: { imp: SiteMapImportStatus; onRetry: () => void }) {
  const running = imp.status === 'QUEUED' || imp.status === 'PROCESSING';
  const pct = imp.totalRows ? Math.min(99, Math.round((imp.processedRows / imp.totalRows) * 100)) : null;
  return (
    <div className="pt-3 border-t border-gray-700/50 text-sm" role="status">
      <div className="flex items-center justify-between gap-3">
        <p className="text-white break-all">{imp.fileName}</p>
        <span className={`text-xs px-2 py-0.5 rounded ${imp.status === 'FAILED' ? 'bg-red-500/20 text-red-300' : 'bg-cyan-500/20 text-cyan-300'}`}>
          {imp.status === 'QUEUED' ? 'Queued' : imp.status === 'PROCESSING' ? 'Processing' : 'Failed'}
        </span>
      </div>
      {running && (
        <>
          <div className="h-1.5 bg-gray-700 rounded mt-2 overflow-hidden">
            <div className={`h-full bg-cyan-400 ${pct === null ? 'w-1/3 animate-pulse' : ''}`} style={pct === null ? undefined : { width: `${pct}%` }} />
          </div>
          <p className="text-gray-500 text-xs mt-1">
            {imp.processedRows.toLocaleString()} rows read{imp.totalRows ? ` of about ${imp.totalRows.toLocaleString()}` : ''}{pct !== null ? ` (${pct}%)` : ''}. You can keep using PMIS while this runs.
          </p>
        </>
      )}
      {imp.status === 'FAILED' && (
        <div className="mt-2">
          <p className="text-red-300 text-xs">{imp.error || 'The import failed.'} The previous Site Map was not changed.</p>
          <button onClick={onRetry} className="mt-1 text-xs text-cyan-300 hover:underline">Retry import</button>
        </div>
      )}
    </div>
  );
}

export default function ProjectDetailPage() {
  const { id } = useParams();
  const router = useRouter();
  const { user } = useAuth();
  const { settings: appSettings, can } = useBranding();
  const confirmDialog = useConfirm();
  const showToast = useToast();
  const [project, setProject] = useState<Project | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false); // Network Scope list: collapsed until asked for
  const [portsOpen, setPortsOpen] = useState(false); // Port Results: collapsed until asked for (the data is already loaded with the project)
  const [selectedPorts, setSelectedPorts] = useState<Set<string>>(new Set());
  const [deletingPorts, setDeletingPorts] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingFinding, setEditingFinding] = useState<Finding | null>(null);
  const [savingCompliance, setSavingCompliance] = useState(false);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [reportResult, setReportResult] = useState<any>(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showFormatMenu, setShowFormatMenu] = useState(false);
  const [nessusCount, setNessusCount] = useState(0);
  const [deletingNessus, setDeletingNessus] = useState(false);
  const [fortifyCount, setFortifyCount] = useState(0);
  const [deletingFortify, setDeletingFortify] = useState(false);
  const [ptCount, setPtCount] = useState(0);
  const [deletingPt, setDeletingPt] = useState(false);
  const [findingFilter, setFindingFilter] = useState<'ALL' | 'VA' | 'PT'>('ALL');
  const command = useSearchParams().get('do');
  // Set while moving from one finding to another, so the panel does not slide in again each time.
  const [switched, setSwitched] = useState(false);

  const fetchProject = useCallback(async () => {
    try {
      const response = await api.get(`/projects/${id}`);
      setProject(response.data);
      // How many Nessus-imported VA findings the caller may bulk-delete (drives the "Delete All VA Findings" button).
      if (response.data.subType === 'NETWORK') {
        api.get(`/findings/project/${id}/nessus-count`).then((r) => setNessusCount(r.data.count)).catch(() => setNessusCount(0));
      }
      api.get(`/findings/project/${id}/pt-count`).then((r) => setPtCount(r.data.count)).catch(() => setPtCount(0));
      if (response.data.subType === 'SCR') {
        api.get(`/findings/project/${id}/fortify-count`).then((r) => setFortifyCount(r.data.count)).catch(() => setFortifyCount(0));
      }
    } catch (error) {
      console.error('Failed to fetch project:', error);
      showToast('Could not refresh project data — showing may be out of date', 'error');
    } finally {
      setLoading(false);
    }
  }, [id, showToast]);

  useEffect(() => {
    fetchProject();
  }, [fetchProject]);

  // Port Results: delete one or several (one request, all-or-nothing on the server). The list changes only after the server says so.
  const handleDeletePorts = async (ids: string[]) => {
    if (!project || ids.length === 0 || deletingPorts) return;
    const ok = await confirmDialog({
      title: ids.length === 1 ? 'Delete this port result?' : `Delete ${ids.length} port results?`,
      message: ids.length === 1
        ? 'This removes the selected port result from the project and from future reports. Findings, scan files and the Network Scope are not affected.'
        : `This removes ${ids.length} selected port results from the project and from future reports. The other port results, findings, scan files and the Network Scope are not affected.`,
      confirmLabel: ids.length === 1 ? 'Delete port result' : `Delete ${ids.length} port results`,
      danger: true,
    });
    if (!ok) return;
    setDeletingPorts(true);
    try {
      const res = await api.post(`/projects/${project.id}/ports/delete`, { ids });
      showToast(`Deleted ${res.data.deleted} port result${res.data.deleted === 1 ? '' : 's'}.`, 'success');
      setSelectedPorts((prev) => new Set([...prev].filter((x) => !ids.includes(x))));
    } catch (error: any) {
      // Nothing was removed on the server; the list is reloaded so it shows what is really stored.
      showToast(error.response?.data?.message || 'Failed to delete port results — nothing was changed.', 'error');
    } finally {
      setDeletingPorts(false);
      await fetchProject();
    }
  };

  // Deletes ALL of this project's Nessus-imported VA findings (server-side, every page / filter), after an explicit confirm.
  const handleDeleteAllNessus = async () => {
    if (!project) return;
    const ok = await confirmDialog({
      title: 'Delete all VA findings?',
      message: `This will permanently delete all ${nessusCount} Nessus-imported VA finding${nessusCount === 1 ? '' : 's'} in this project, with their POC steps. PT findings, the Vulnerability Database, Nmap ports, Network Scope and reports are not affected. This cannot be undone through the UI.`,
      confirmLabel: `Delete ${nessusCount} VA finding${nessusCount === 1 ? '' : 's'}`,
      danger: true,
    });
    if (!ok) return;
    setDeletingNessus(true);
    try {
      const res = await api.delete(`/findings/project/${project.id}/nessus`);
      showToast(res.data.deleted === 0 ? 'No Nessus-imported VA findings were left to delete.' : `Deleted ${res.data.deleted} Nessus-imported VA finding${res.data.deleted === 1 ? '' : 's'}.`, 'success');
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to delete VA findings — nothing was changed.', 'error');
    } finally {
      setDeletingNessus(false);
      await fetchProject();
    }
  };

  // Deletes ALL of this project's PT findings (from the Vulnerability DB, added manually or imported from a file), after an explicit confirm.
  const handleDeleteAllPt = async () => {
    if (!project) return;
    const ok = await confirmDialog({
      title: 'Delete all PT findings?',
      message: `This will permanently delete all ${ptCount} PT finding${ptCount === 1 ? '' : 's'} in this project (those picked from the Vulnerability Database, added manually or imported from a file), with their POC steps and screenshots. VA findings, the Vulnerability Database and reports are not affected. This cannot be undone through the UI.`,
      confirmLabel: `Delete ${ptCount} PT finding${ptCount === 1 ? '' : 's'}`,
      danger: true,
    });
    if (!ok) return;
    setDeletingPt(true);
    try {
      const res = await api.delete(`/findings/project/${project.id}/pt`);
      showToast(res.data.deleted === 0 ? 'No PT findings were left to delete.' : `Deleted ${res.data.deleted} PT finding${res.data.deleted === 1 ? '' : 's'}.`, 'success');
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to delete PT findings — nothing was changed.', 'error');
    } finally {
      setDeletingPt(false);
      await fetchProject();
    }
  };

  // Deletes ALL of this project's Fortify-imported findings (server-side), after an explicit confirm.
  const handleDeleteAllFortify = async () => {
    if (!project) return;
    const ok = await confirmDialog({
      title: 'Delete all Fortify findings?',
      message: `This will permanently delete all ${fortifyCount} Fortify-imported finding${fortifyCount === 1 ? '' : 's'} in this project. Other findings, the Vulnerability Database and reports are not affected. This cannot be undone.`,
      confirmLabel: `Delete ${fortifyCount} Fortify finding${fortifyCount === 1 ? '' : 's'}`,
      danger: true,
    });
    if (!ok) return;
    setDeletingFortify(true);
    try {
      const res = await api.delete(`/findings/project/${project.id}/fortify`);
      showToast(res.data.deleted === 0 ? 'No Fortify-imported findings were left to delete.' : `Deleted ${res.data.deleted} Fortify-imported finding${res.data.deleted === 1 ? '' : 's'}.`, 'success');
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to delete Fortify findings — nothing was changed.', 'error');
    } finally {
      setDeletingFortify(false);
      await fetchProject();
    }
  };

  const handleDeleteFinding = async (findingId: string) => {
    const ok = await confirmDialog({ title: 'Delete finding?', message: 'This finding and its POC steps will be permanently deleted.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api.delete(`/findings/${findingId}`);
      fetchProject();
    } catch (error) {
      console.error('Failed to delete finding:', error);
    }
  };

  const handleComplianceChange = async (newStatus: string) => {
    if (!project) return;
    setSavingCompliance(true);
    try {
      await api.put(`/projects/${project.id}`, { complianceStatus: newStatus });
      setProject({ ...project, complianceStatus: newStatus });
    } catch (error: any) {
      alert(error.response?.data?.message || 'Failed to update compliance status');
    } finally {
      setSavingCompliance(false);
    }
  };

  const handleGenerateIssueLog = async () => {
    if (!project) return;
    try {
      const { data } = await api.get(`/reports/issue-log/${project.id}`);
      const url = window.URL.createObjectURL(new Blob([data.csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = data.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to generate issue log', 'error');
    }
  };

  const nmapInputRef = useRef<HTMLInputElement>(null);
  const [uploadingNmap, setUploadingNmap] = useState(false);
  const handleNmapFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !project) return;
    setUploadingNmap(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post(`/projects/${project.id}/nmap-import`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      showToast(`Imported ${res.data.recordsImported} port(s).`, 'success');
      await fetchProject();
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to import Nmap scan', 'error');
    } finally {
      setUploadingNmap(false);
    }
  };

  const nessusInputRef = useRef<HTMLInputElement>(null);
  const [nessusFile, setNessusFile] = useState<File | null>(null);
  const handleNessusFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // Matches the server's limit for a .nessus or .csv scan export (it is read as it arrives and never stored);
    // checked here so nothing is uploaded just to be rejected.
    if (file.size > 500 * 1024 * 1024) {
      showToast('This file is larger than 500 MB, which is the upload limit.', 'error');
      return;
    }
    setNessusFile(file);
  };

  const siteMapInputRef = useRef<HTMLInputElement>(null);
  const [uploadingSiteMap, setUploadingSiteMap] = useState(false);
  const [siteMapImport, setSiteMapImport] = useState<SiteMapImportStatus | null>(null);
  const [siteMapPollKey, setSiteMapPollKey] = useState(0);
  const siteMapRunning = uploadingSiteMap || siteMapImport?.status === 'QUEUED' || siteMapImport?.status === 'PROCESSING';
  const projectId = project?.id;
  const isScr = project?.subType === 'SCR';
  const lastSiteMapStatus = useRef<string | null>(null);
  // Poll the import status only while one is running (every 2 s), and once on load to show the last result.
  useEffect(() => {
    if (!projectId || !isScr) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await api.get(`/projects/${projectId}/site-map/import`);
        if (stop) return;
        const imp: SiteMapImportStatus | null = res.data.import;
        setSiteMapImport(imp);
        const was = lastSiteMapStatus.current;
        lastSiteMapStatus.current = imp?.status ?? null;
        const wasRunning = was === 'QUEUED' || was === 'PROCESSING';
        if (imp && wasRunning && imp.status === 'COMPLETED') {
          showToast(`Site Map imported: ${imp.importedRows.toLocaleString()} rows.`, 'success');
          fetchProject();
        }
        if (imp && wasRunning && imp.status === 'FAILED') showToast(imp.error || 'The Site Map import failed.', 'error');
        if (imp && (imp.status === 'QUEUED' || imp.status === 'PROCESSING')) timer = setTimeout(tick, 2000);
      } catch {
        if (!stop) timer = setTimeout(tick, 5000);
      }
    };
    tick();
    return () => { stop = true; clearTimeout(timer); };
    // siteMapPollKey restarts the poll when a new import or a retry is queued.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, isScr, siteMapPollKey]);
  const handleSiteMapFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !project || siteMapRunning) return;
    setUploadingSiteMap(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post(`/projects/${project.id}/site-map`, formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      lastSiteMapStatus.current = res.data.status;
      setSiteMapImport(res.data);
      setSiteMapPollKey((k) => k + 1);
      showToast('Site Map uploaded. It is being imported in the background; you can keep working.', 'success');
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to upload the Site Map — nothing was changed.', 'error');
    } finally {
      setUploadingSiteMap(false);
    }
  };
  const retrySiteMapImport = async () => {
    if (!project || !siteMapImport) return;
    try {
      const res = await api.post(`/projects/${project.id}/site-map/import/${siteMapImport.id}/retry`);
      lastSiteMapStatus.current = res.data.status;
      setSiteMapImport(res.data);
      setSiteMapPollKey((k) => k + 1);
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Could not retry the import.', 'error');
    }
  };

  const fortifyInputRef = useRef<HTMLInputElement>(null);
  const [fortifyFile, setFortifyFile] = useState<File | null>(null);
  const handleFortifyFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // The most an Admin can allow for a Fortify result file (Settings > Attachments); the server checks the limit actually set.
    if (file.size > 1024 * 1024 * 1024) {
      showToast('This file is larger than 1 GB, which is the highest upload limit.', 'error');
      return;
    }
    setFortifyFile(file);
  };

  const handleGenerateReport = async (reportFormat: 'WORD' | 'EXCEL' = 'WORD') => {
    if (!project) return;
    setShowFormatMenu(false);
    setGeneratingReport(true);
    try {
      // Generation runs in a background queue so it doesn't block other
      // users generating reports at the same time — poll until it's done.
      const queued = await api.post('/reports/generate', reportFormat === 'EXCEL' ? { projectId: project.id, reportFormat } : { projectId: project.id });
      const reportId = queued.data.reportId;

      let status = queued.data.status;
      while (status === 'PENDING') {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const poll = await api.get(`/reports/generate/${reportId}/status`);
        status = poll.data.status;
        if (status === 'COMPLETED') {
          setReportResult(poll.data);
          if (poll.data.docxUrl) triggerDownload(poll.data.docxUrl, poll.data.fileName);
        } else if (status === 'FAILED') {
          alert(poll.data.error || 'Report generation failed');
        }
      }
    } catch (error: any) {
      alert(error.response?.data?.message || 'Report generation failed');
    } finally {
      setGeneratingReport(false);
    }
  };

  // A command chosen in Ctrl+K (?do=...), carried out once the project is here and then dropped from the address.
  useEffect(() => {
    if (!command || !project || project.id !== id) return;
    router.replace(`/dashboard/projects/${id}`, { scroll: false });
    const mayEdit = user?.role === 'ADMIN' || user?.role === 'AVP' || user?.role === 'TEAM_LEAD' || project.tester.id === user?.id;
    if (command === 'add-finding' && mayEdit && can('findings.add') && shows(project.category, 'findings')) {
      setSwitched(false);
      setEditingFinding(null);
      setShowAddModal(true);
    }
    if (command === 'report' && can('reports.generate')) {
      if (project.findings.length === 0 && project.complianceStatus !== 'Compliant') showToast(REPORT_BLOCKED_MESSAGE, 'error');
      else if (project.subType === 'NETWORK') setShowFormatMenu(true);
      else handleGenerateReport();
    }
  }, [command, project, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-emerald-500/30 border-t-emerald-500 rounded-full animate-spin" />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-400">Project not found</p>
        <button
          aria-label="Back to Projects"
          onClick={() => ((window as any).pmisLeave ?? ((go: () => void) => go()))(() => router.push('/dashboard/projects'))}
          className="mt-4 text-emerald-400 hover:text-emerald-300"
        >
          Back to Projects
        </button>
      </div>
    );
  }

  const changes = project.changes ?? [];
  const changesFor = (field: string) => changes.filter((c) => c.field === field);
  const reportReady = project.findings.length > 0 || project.complianceStatus === 'Compliant';
  const canEditFindings = user?.role === 'ADMIN' || user?.role === 'AVP' || user?.role === 'TEAM_LEAD' || project.tester.id === user?.id;

  const handleDeleteProject = async () => {
    const ok = await confirmDialog({
      title: 'Permanently delete project?',
      message: `"${project.name}" and all its findings, reports, PoCs/attachments, and issue logs will be permanently deleted. This cannot be undone.`,
      confirmLabel: 'Delete Permanently',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/projects/${project.id}`);
      showToast('Project permanently deleted', 'success');
      router.push('/dashboard/projects');
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to delete project', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <button
          aria-label="Back to Projects"
          onClick={() => ((window as any).pmisLeave ?? ((go: () => void) => go()))(() => router.push('/dashboard/projects'))}
          className="p-2 rounded-lg bg-gray-800/50 hover:bg-gray-800 text-gray-400 transition-all"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-white">{project.name}</h1>
          <p className="text-gray-400 text-sm">{project.clientName}</p>
        </div>
        {can('reports.generate') && <ExportProjectButton projectId={project.id} />}
        {can('projects.delete') && (
          <button
            onClick={handleDeleteProject}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 transition-all text-sm"
            title="Permanently delete this project"
          >
            <Trash2 className="w-4 h-4" />
            Delete Project
          </button>
        )}
      </div>

      {/* Report Result Toast */}
      <AnimatePresence>
        {reportResult && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="glass-card rounded-xl p-4 border border-emerald-500/30"
          >
            <div className="flex items-center gap-3">
              <CheckCircle className="w-5 h-5 text-emerald-400" />
              <div className="flex-1">
                <p className="text-sm text-white font-medium">Report Generated!</p>
                <p className="text-xs text-gray-400">{reportResult.fileName} (v{reportResult.version})</p>
              </div>
              <a
                href={reportResult.docxUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
              >
                Download DOCX
              </a>
              <button
                onClick={() => setReportResult(null)}
                className="p-1 rounded-lg hover:bg-gray-800 text-gray-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Above the details, so that it is seen when the project is opened. */}
      <ScopeWarning findings={project.findings} unchecked={project.scopeUnchecked} />

      {/* Project Info Card */}
      <div className="glass-card rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Project Details<ChangedMark changes={[...changesFor('name'), ...changesFor('clientName')]} /></h2>
          <div className="flex items-center gap-2">
            {can('projects.edit') && (
              <button
                onClick={() => setShowEditModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 text-xs font-medium transition-all"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
            )}
            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusColors[project.status] || 'bg-gray-700 text-gray-300'}`}>
              {project.status.replace('_', ' ')}
            </span>
          </div>
        </div>

        {/* Compliance Status */}
        <div className="flex items-center gap-3 p-3 rounded-lg bg-white/5">
          <span className="text-sm text-gray-400">Compliance Status:</span>
          {savingCompliance ? (
            <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          ) : (
            <select aria-label="Compliance Status"
              value={project.complianceStatus || 'In-Progress'}
              onChange={(e) => handleComplianceChange(e.target.value)}
              className={`px-3 py-1 rounded-lg text-sm font-medium bg-gray-800 border border-gray-700 focus:border-emerald-500 outline-none ${
                complianceStatusColors[project.complianceStatus || 'In-Progress'] || ''
              }`}
            >
              <option value="Compliant">Compliant</option>
              <option value="Non-Compliant">Non-Compliant</option>
              <option value="In-Progress">In-Progress</option>
            </select>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
          <div className="min-w-0">
            <p className="text-gray-500 text-xs">Start Date<ChangedMark changes={changesFor('startDate')} /></p>
            <p className="text-white font-medium flex items-center gap-1.5">
              {formatDate(project.startDate)}
              {user?.role !== 'TESTER' && project.startDateChangedAt && (
                <span title="Start date changed after project creation"><AlertTriangle className="w-3.5 h-3.5 text-amber-400" /></span>
              )}
            </p>
          </div>
          <InfoField label="End Date" value={project.endDate ? formatDate(project.endDate) : 'Not set'} changes={changesFor('endDate')} />
          <InfoField label="Sub Type" value={project.subType} />
          {shows(project.category, 'appVersion') && <InfoField label="App Version" value={project.appVersion || 'N/A'} changes={changesFor('appVersion')} />}
          <InfoField label={project.category === 'ASV' ? 'Client Address' : 'Location'} value={project.location || 'N/A'} changes={changesFor('location')} />
          {(project.complianceType === 'CERT_IN' || project.complianceType === 'ASV') && (
            <>
          <InfoField label="Client SPOC Name" value={project.clientSpocName || 'N/A'} changes={changesFor('clientSpocName')} />
          <InfoField label="Client SPOC Designation" value={project.clientSpocDesignation || 'N/A'} changes={changesFor('clientSpocDesignation')} />
          <InfoField label="Client SPOC Email ID" value={project.clientSpocEmail || 'N/A'} changes={changesFor('clientSpocEmail')} />
            </>
          )}
          {shows(project.category, 'documentVersion') && <InfoField label="Document Version" value={project.documentVersion || 'N/A'} changes={changesFor('documentVersion')} />}
          {shows(project.category, 'toolsUsed') && (!project.toolsUsedTable || project.toolsUsedTable.length === 0) && (
            <InfoField label="Tools Used" value={project.toolsUsed || 'N/A'} />
          )}
          {shows(project.category, 'testingEnvironment') && <InfoField label="Testing Environment" value={project.testingEnvironment || 'N/A'} changes={changesFor('testingEnvironment')} />}
          {shows(project.category, 'qaReviewer') && <InfoField label="QA Reviewer" value={project.qaReviewerName || 'N/A'} changes={changesFor('qaReviewerName')} />}
          {project.subType !== 'SCR' && (
            <>
              {shows(project.category, 'testingApproach') && <InfoField label="Testing Type" value={project.testingType || 'N/A'} changes={changesFor('testingType')} />}
              <InfoField label="Login Systems" value={project.loginSystemTypes || 'N/A'} changes={changesFor('loginSystemTypes')} />
            </>
          )}
          {asksAboutAiFeatures(project.subType) && (
            <InfoField label="AI Features" value={project.aiFeatures ? 'Yes' : 'No'} changes={changesFor('aiFeatures')} />
          )}
          {project.subType === 'MOBILE' && (
            <InfoField label="Android/iOS" value={project.mobilePlatform || 'N/A'} changes={changesFor('mobilePlatform')} />
          )}
          {project.subType === 'SCR' && (
            <>
              <InfoField label="Code Location" value={project.codeLocation || 'N/A'} changes={changesFor('codeLocation')} />
              <InfoField label="Scanning System Username" value={project.systemUsername || 'N/A'} changes={changesFor('systemUsername')} />
              <InfoField label="Scanning System Hostname" value={project.systemHostname || 'N/A'} changes={changesFor('systemHostname')} />
              <InfoField label="Line of Code (LOC)" value={project.loc || 'N/A'} changes={changesFor('loc')} />
            </>
          )}
          {(project.subType === 'MOBILE' || project.subType === 'THICK_CLIENT' || project.subType === 'SCR') && (
            <InfoField label="SHA-1" value={project.sha1 || 'N/A'} changes={changesFor('sha1')} />
          )}
          {project.subType === 'NETWORK' && (
            <>
              {shows(project.category, 'scopeExposure') && <InfoField label="Scope Exposure" value={project.externalInternal || 'N/A'} changes={changesFor('externalInternal')} />}
              {shows(project.category, 'networkActivityType') && <InfoField label="Network Activity Type" value={project.networkActivityType || 'N/A'} changes={changesFor('networkActivityType')} />}
              <InfoField label="Total Scope Count" value={project.totalScopeCount != null ? String(project.totalScopeCount) : 'N/A'} changes={changesFor('totalScopeCount')} />
            </>
          )}
          <InfoField label="Quarter/Frequency" value={project.quarter || 'N/A'} changes={changesFor('quarter')} />
          <InfoField label="Compliance Type" value={project.complianceType || 'N/A'} changes={changesFor('complianceType')} />
          {can('projects.reassign') ? (
            <AssignedTesterField project={project} onChanged={fetchProject} />
          ) : (
            <InfoField label="Tester" value={project.tester.fullName || project.tester.username} />
          )}
          <InfoField label="Team Lead" value={project.tl.fullName || project.tl.username} />
          {shows(project.category, 'template') && <InfoField label="Template" value={project.template?.name || 'None - no matching template uploaded'} changes={changesFor('templateId')} />}
        </div>

        {changes.length > 0 && (
          <details className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
            <summary className="cursor-pointer text-amber-400 text-xs font-medium">
              Changed after completion — {new Set(changes.map((c) => c.field)).size} field(s), {changes.length} edit(s)
            </summary>
            <ul className="mt-2 space-y-1.5">
              {[...changes].reverse().map((c) => (
                <li key={c.id} className="text-xs text-gray-300">
                  <span className="font-medium text-white">{changeLabel(c.field)}</span>:{' '}
                  <span className="text-gray-400 break-all">{changeValue(c.oldValue)}</span> →{' '}
                  <span className="text-white break-all">{changeValue(c.newValue)}</span>
                  <span className="text-gray-500"> · {c.changedByName} · {formatDateTime(c.changedAt)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {project.scope && (
          <div className="pt-3 border-t border-gray-700/50">
            <p className="text-gray-500 text-xs mb-1">Scope<ChangedMark changes={changesFor('scope')} /></p>
            <p className="text-white text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{project.scope}</p>
          </div>
        )}
        {project.applicationDetails && (
          <div>
            <p className="text-gray-500 text-xs mb-1">Application Details<ChangedMark changes={changesFor('applicationDetails')} /></p>
            <p className="text-white text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{project.applicationDetails}</p>
          </div>
        )}
        {project.subType === 'NETWORK' && project.networkScope && project.networkScope.length > 0 && (
          <div className="pt-3 border-t border-gray-700/50">
            <p className="text-gray-500 text-xs mb-2">Network Scope<ChangedMark changes={changesFor('networkScope')} /></p>
            <ScopeToggle open={scopeOpen} onToggle={() => setScopeOpen((v) => !v)} count={project.networkScope.length} />
            {scopeOpen && <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-gray-500 text-xs">
                  <th className="text-left font-normal pb-1 w-12">S.No</th>
                  <th className="text-left font-normal pb-1">IP</th>
                  <th className="text-left font-normal pb-1">Domain/Hostname</th>
                  <th className="text-left font-normal pb-1">Purpose</th>
                </tr>
              </thead>
              <tbody>
                {project.networkScope.map((row, i) => (
                  <tr key={i} className="text-white border-t border-gray-800">
                    <td className="py-1 text-gray-400">{i + 1}</td>
                    <td className="py-1">{row.ip || 'NA'}</td>
                    <td className="py-1">{row.domainHostname || 'NA'}</td>
                    <td className="py-1">{row.purpose || 'NA'}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>}
          </div>
        )}
        {shows(project.category, 'toolsUsed') && project.toolsUsedTable && project.toolsUsedTable.length > 0 && (
          <div className="pt-3 border-t border-gray-700/50">
            <p className="text-gray-500 text-xs mb-2">Tools Used<ChangedMark changes={changesFor('toolsUsedTable')} /></p>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-gray-500 text-xs">
                  <th className="text-left font-normal pb-1">Name</th>
                  <th className="text-left font-normal pb-1">Version</th>
                  <th className="text-left font-normal pb-1">Open Source/Licensed</th>
                </tr>
              </thead>
              <tbody>
                {project.toolsUsedTable.map((row, i) => (
                  <tr key={i} className="text-white border-t border-gray-800">
                    <td className="py-1">{row.name || 'NA'}</td>
                    <td className="py-1">{row.version || 'NA'}</td>
                    <td className="py-1">{row.licenseType || 'NA'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {project.subType === 'SCR' && siteMapImport && siteMapImport.status !== 'COMPLETED' && (
          <SiteMapImportPanel imp={siteMapImport} onRetry={retrySiteMapImport} />
        )}
        {project.subType === 'SCR' && siteMapImport?.status === 'COMPLETED' && (siteMapImport.duplicateRows > 0 || siteMapImport.rejectedRows > 0) && (
          <p className="text-gray-500 text-xs pt-3 border-t border-gray-700/50">
            Last import ({siteMapImport.fileName}): {siteMapImport.importedRows.toLocaleString()} imported
            {siteMapImport.duplicateRows > 0 && `, ${siteMapImport.duplicateRows.toLocaleString()} duplicates skipped`}
            {siteMapImport.rejectedRows > 0 && `, ${siteMapImport.rejectedRows.toLocaleString()} rejected (${(siteMapImport.rejections ?? []).slice(0, 3).map((r) => `line ${r.line}: ${r.reason}`).join('; ')}${siteMapImport.rejectedRows > 3 ? '…' : ''})`}
          </p>
        )}
        {project.subType === 'SCR' && project.siteMap && project.siteMap.length > 0 && (
          <div className="pt-3 border-t border-gray-700/50">
            <p className="text-gray-500 text-xs mb-2">
              Site Map ({(project.siteMapCount ?? project.siteMap.length).toLocaleString()})
              {(project.siteMapCount ?? 0) > project.siteMap.length && ` — showing the first ${project.siteMap.length.toLocaleString()}`}
            </p>
            <div className="max-h-64 overflow-y-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-gray-500 text-xs">
                    <th className="text-left font-normal pb-1">Directory Name</th>
                    <th className="text-left font-normal pb-1">File Name</th>
                  </tr>
                </thead>
                <tbody>
                  {project.siteMap.map((row, i) => (
                    <tr key={i} className="text-white border-t border-gray-800">
                      <td className="py-1 break-all">{row.directoryName}</td>
                      <td className="py-1 break-all">{row.fileName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {project.subType === 'NETWORK' && project.nmapPorts && project.nmapPorts.length > 0 && (() => {
          const ports = project.nmapPorts!;
          const listed = new Set(ports.map((r) => r.id));
          const chosen = ports.filter((r) => selectedPorts.has(r.id)); // only rows that still exist count
          const allChosen = chosen.length === ports.length;
          const canDeletePorts = can('projects.port_delete') && canEditFindings;
          return (
            <div className="pt-3 border-t border-gray-700/50">
              <div className="flex flex-wrap items-center gap-3 mb-2">
                <button
                  type="button"
                  onClick={() => setPortsOpen((v) => !v)}
                  aria-expanded={portsOpen}
                  className="inline-flex items-center gap-1 rounded text-xs text-gray-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                >
                  {portsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  {project.category === 'ASV' ? 'Nmap/Qualys Port Results' : 'Port Results'} ({ports.length})
                </button>
                {canDeletePorts && chosen.length > 0 && (
                  <>
                    <span className="text-xs text-gray-400">{chosen.length} selected</span>
                    <button
                      type="button"
                      disabled={deletingPorts}
                      onClick={() => handleDeletePorts(chosen.map((r) => r.id))}
                      className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                    >
                      Delete selected ({chosen.length})
                    </button>
                  </>
                )}
              </div>
              {portsOpen && (
                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-gray-500 text-xs">
                        {canDeletePorts && (
                          <th className="w-8 pb-1 text-left font-normal">
                            <input
                              type="checkbox"
                              aria-label="Select all port results"
                              checked={allChosen}
                              onChange={() => setSelectedPorts(allChosen ? new Set() : new Set(ports.map((r) => r.id)))}
                              className="accent-emerald-500"
                            />
                          </th>
                        )}
                        <th className="text-left font-normal pb-1">IP</th>
                        <th className="text-left font-normal pb-1">Port</th>
                        <th className="text-left font-normal pb-1">Protocol</th>
                        <th className="text-left font-normal pb-1">Service</th>
                        <th className="text-left font-normal pb-1">Status</th>
                        {canDeletePorts && <th className="pb-1 w-16"><span className="sr-only">Actions</span></th>}
                      </tr>
                    </thead>
                    <tbody>
                      {ports.map((row) => (
                        <tr key={row.id} className="text-white border-t border-gray-800">
                          {canDeletePorts && (
                            <td className="py-1">
                              <input
                                type="checkbox"
                                aria-label={`Select ${row.ip} ${row.protocol}/${row.port}`}
                                checked={selectedPorts.has(row.id) && listed.has(row.id)}
                                onChange={() => setSelectedPorts((prev) => { const n = new Set(prev); if (n.has(row.id)) n.delete(row.id); else n.add(row.id); return n; })}
                                className="accent-emerald-500"
                              />
                            </td>
                          )}
                          <td className="py-1" title={row.sources?.length ? `Reported by: ${row.sources.join(', ')}` : undefined}>{row.ip || 'NA'}</td>
                          <td className="py-1">{row.port || 'NA'}</td>
                          <td className="py-1">{row.protocol || 'NA'}</td>
                          <td className="py-1">{row.service || 'NA'}</td>
                          <td className="py-1">{row.status || 'NA'}</td>
                          {canDeletePorts && (
                            <td className="py-1 text-right">
                              <button
                                type="button"
                                disabled={deletingPorts}
                                onClick={() => handleDeletePorts([row.id])}
                                aria-label={`Delete ${row.ip} ${row.protocol}/${row.port}`}
                                className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                              >
                                Delete
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}
        {project.applicationNature && (
          <div>
            <p className="text-gray-500 text-xs mb-1">Application Nature</p>
            <p className="text-white text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{project.applicationNature}</p>
          </div>
        )}
        {project.category !== 'ASV' && project.testingLimitation && (
          <div>
            <p className="text-gray-500 text-xs mb-1">Testing Limitation</p>
            <p className="text-white text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{project.testingLimitation}</p>
          </div>
        )}
      </div>

      {/* Findings Section */}
      <div className="space-y-4">
        {project.category === 'ASV' && (
          <AsvReportPanel projectId={project.id} scanName={project.asvScanName} pdfName={project.asvPdfName} canGenerate={can('reports.generate')} onChanged={fetchProject} />
        )}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <h2 className="text-lg font-semibold text-white">{shows(project.category, 'findings') ? `Findings (${project.findings.length})` : 'Scan & port results'}</h2>
          <div className="flex items-center gap-2">
            {shows(project.category, 'findings') && canEditFindings && can('findings.add') && (
              <button
                onClick={() => { setEditingFinding(null); setShowAddModal(true); }}
                className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-all text-sm"
              >
                <Plus className="w-4 h-4" />
                Add Finding
              </button>
            )}
            {canEditFindings && project.subType === 'NETWORK' && (can('projects.scope_import') || can('findings.nessus_import')) && (
              <>
                <input
                  ref={nmapInputRef}
                  type="file"
                  accept=".xml,.txt,.nmap,.csv"
                  className="hidden"
                  onChange={handleNmapFileSelected}
                />
                {can('projects.scope_import') && <button
                  onClick={() => nmapInputRef.current?.click()}
                  disabled={uploadingNmap}
                  title="Upload an Nmap result or a Qualys Open Services CSV (adds ports)"
                  className="flex items-center gap-2 px-4 py-2 bg-gray-700/50 hover:bg-gray-700 text-white rounded-lg transition-all text-sm disabled:opacity-50"
                >
                  {uploadingNmap ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {project.category === 'ASV' ? 'Nmap/Qualys Port Results' : 'Nmap Ports'}
                </button>}
                <input
                  ref={nessusInputRef}
                  type="file"
                  accept=".nessus,.csv"
                  className="hidden"
                  onChange={handleNessusFileSelected}
                />
                {shows(project.category, 'findings') && can('findings.nessus_import') && <button
                  onClick={() => nessusInputRef.current?.click()}
                  title="Import VA findings from a Nessus scan. Supported formats: .nessus (XML), .csv"
                  className="flex items-center gap-2 px-4 py-2 bg-gray-700/50 hover:bg-gray-700 text-white rounded-lg transition-all text-sm"
                >
                  <ShieldAlert className="w-4 h-4" />
                  Nessus
                </button>}
                {nessusFile && (
                  <NessusImportDialog
                    projectId={project.id}
                    file={nessusFile}
                    onClose={() => setNessusFile(null)}
                    onImported={fetchProject}
                  />
                )}
              </>
            )}
            {canEditFindings && project.subType === 'SCR' && can('projects.scope_import') && (
              <>
                <input ref={siteMapInputRef} type="file" accept=".csv,.xlsx" className="hidden" onChange={handleSiteMapFileSelected} />
                <button
                  onClick={() => siteMapInputRef.current?.click()}
                  disabled={siteMapRunning}
                  title={'Upload the Site Map. Accepted formats: .csv, .xlsx\nHeader row: Directory Name, File Name\nA new upload replaces the previous Site Map.'}
                  className="flex items-center gap-2 px-4 py-2 bg-gray-700/50 hover:bg-gray-700 text-white rounded-lg transition-all text-sm disabled:opacity-50"
                >
                  {siteMapRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  Site Map{project.siteMapCount ? ` (${project.siteMapCount.toLocaleString()})` : ''}
                </button>
              </>
            )}
            {canEditFindings && project.subType === 'SCR' && can('findings.fortify_import') && (
              <>
                <input ref={fortifyInputRef} type="file" accept=".fpr,.xml,.fvdl" className="hidden" onChange={handleFortifyFileSelected} />
                <button
                  onClick={() => fortifyInputRef.current?.click()}
                  title="Import SCR findings from a Fortify scan. Supported formats: .fpr, .xml, .fvdl (FVDL)"
                  className="flex items-center gap-2 px-4 py-2 bg-gray-700/50 hover:bg-gray-700 text-white rounded-lg transition-all text-sm"
                >
                  <ShieldAlert className="w-4 h-4" />
                  Fortify
                </button>
                {fortifyFile && (
                  <FortifyImportDialog projectId={project.id} file={fortifyFile} onClose={() => setFortifyFile(null)} onImported={fetchProject} />
                )}
              </>
            )}
            {shows(project.category, 'issueLog') && can('reports.issue_log') && <button
              onClick={handleGenerateIssueLog}
              className="flex items-center gap-2 px-4 py-2 bg-amber-600/20 hover:bg-amber-600/30 text-amber-400 border border-amber-500/20 rounded-lg transition-all text-sm"
            >
              <AlertTriangle className="w-4 h-4" />
              Issue Log
            </button>}
            {can('reports.generate') && project.category !== 'ASV' && <div className="relative">
              <button
                onClick={() => (project.subType === 'NETWORK' ? setShowFormatMenu((v) => !v) : handleGenerateReport())}
                disabled={generatingReport || !reportReady}
                title={reportReady ? undefined : REPORT_BLOCKED_MESSAGE}
                aria-haspopup={project.subType === 'NETWORK' ? 'menu' : undefined}
                aria-expanded={project.subType === 'NETWORK' ? showFormatMenu : undefined}
                className="flex items-center gap-2 px-4 py-2 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/20 rounded-lg transition-all text-sm disabled:opacity-50"
              >
                {generatingReport ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
                {generatingReport ? 'Generating...' : 'Report'}
                {project.subType === 'NETWORK' && !generatingReport && <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              {project.subType === 'NETWORK' && showFormatMenu && (
                <div role="menu" className="absolute right-0 mt-1 z-20 w-56 rounded-lg border border-gray-700 bg-gray-900 shadow-xl overflow-hidden">
                  <button role="menuitem" onClick={() => handleGenerateReport('WORD')} className="w-full text-left px-4 py-2.5 text-sm text-gray-200 hover:bg-white/5">
                    Word Report (.docx)
                  </button>
                  <button role="menuitem" onClick={() => handleGenerateReport('EXCEL')} className="w-full text-left px-4 py-2.5 text-sm text-gray-200 hover:bg-white/5 border-t border-gray-800">
                    Excel Report (.xlsx)
                  </button>
                </div>
              )}
            </div>}
            <PasswordGeneratorButton />
          </div>
        </div>


        {shows(project.category, 'findings') && project.subType === 'NETWORK' && (
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter findings">
            {(['ALL', 'VA', 'PT'] as const).map((key) => {
              const count = key === 'ALL' ? project.findings.length : project.findings.filter((f) => f.findingType === key).length;
              const label = key === 'ALL' ? 'All' : key === 'VA' ? 'VA Findings' : 'PT Findings';
              return (
                <button
                  key={key}
                  role="tab"
                  aria-selected={findingFilter === key}
                  onClick={() => setFindingFilter(key)}
                  className={`px-3 py-1.5 rounded-lg text-sm border transition-all ${
                    findingFilter === key
                      ? 'bg-emerald-600/20 text-emerald-400 border-emerald-500/30'
                      : 'bg-gray-800/50 text-gray-400 border-gray-700 hover:text-white'
                  }`}
                >
                  {label} ({count})
                </button>
              );
            })}
            <div className="ml-auto flex flex-wrap items-center gap-2">
            {canEditFindings && can('findings.nessus_delete_all') && nessusCount > 0 && (
              <button
                onClick={handleDeleteAllNessus}
                disabled={deletingNessus}
                title="Permanently delete every Nessus-imported VA finding in this project"
                className="flex items-center gap-2 px-3 py-1.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/20 rounded-lg transition-all text-sm disabled:opacity-50"
              >
                {deletingNessus ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Delete All VA Findings ({nessusCount})
              </button>
            )}
              {canEditFindings && can('findings.pt_delete_all') && ptCount > 0 && (
              <button
                onClick={handleDeleteAllPt}
                disabled={deletingPt}
                title="Permanently delete every PT finding in this project (from the Vulnerability Database, added manually or imported from a file)"
                className="flex items-center gap-2 px-3 py-1.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/20 rounded-lg transition-all text-sm disabled:opacity-50"
              >
                {deletingPt ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Delete All PT Findings ({ptCount})
              </button>
              )}
            </div>
          </div>
        )}

        {project.subType !== 'NETWORK' && canEditFindings && can('findings.pt_delete_all') && ptCount > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              onClick={handleDeleteAllPt}
              disabled={deletingPt}
              title="Permanently delete every PT finding in this project (from the Vulnerability Database, added manually or imported from a file)"
              className="flex items-center gap-2 px-3 py-1.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/20 rounded-lg transition-all text-sm disabled:opacity-50"
            >
              {deletingPt ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              Delete All PT Findings ({ptCount})
            </button>
          </div>
        )}

        {project.subType === 'SCR' && canEditFindings && can('findings.fortify_delete_all') && fortifyCount > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleDeleteAllFortify}
              disabled={deletingFortify}
              title="Permanently delete every Fortify-imported finding in this project"
              className="ml-auto flex items-center gap-2 px-3 py-1.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/20 rounded-lg transition-all text-sm disabled:opacity-50"
            >
              {deletingFortify ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              Delete All Fortify Findings ({fortifyCount})
            </button>
          </div>
        )}

        {shows(project.category, 'findings') && (project.findings.length === 0 ? (
          <div className="text-center py-12 glass-card rounded-xl">
            <ShieldAlert className="w-12 h-12 text-gray-600 mx-auto mb-3" />
            <p className="text-gray-400">No findings yet</p>
            {canEditFindings && can('findings.add') && (
              <button
                onClick={() => { setEditingFinding(null); setShowAddModal(true); }}
                className="mt-2 text-emerald-400 hover:text-emerald-300 text-sm"
              >
                Add your first finding
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {(project.subType === 'NETWORK' && findingFilter !== 'ALL'
              ? project.findings.filter((f) => f.findingType === findingFilter)
              : project.findings
            ).map((finding, index) => (
              <FindingCard
                key={finding.id}
                finding={finding}
                index={index}
                canEdit={canEditFindings && can('findings.edit')}
                canDelete={canEditFindings && can('findings.delete')}
                network={project.subType === 'NETWORK'}
                typeIndicator={project.subType === 'NETWORK' && findingFilter === 'ALL' ? finding.findingType ?? null : null}
                onEdit={() => { setSwitched(false); setEditingFinding(finding); setShowAddModal(true); }}
                onDelete={() => handleDeleteFinding(finding.id)}
              />
            ))}
          </div>
        ))}
      </div>

      {can('reports.history') && (
        <GeneratedReportsSection
          projectId={project.id}
          refreshKey={reportResult}
          canDelete={can('reports.delete') && (user?.role === 'ADMIN' || user?.id === project.tester.id)}
        />
      )}

      {/* Add/Edit Finding Modal */}
      {showAddModal && (
        <FindingModal
          // A fresh form for each finding: nothing typed for one can be saved to another.
          key={editingFinding?.id ?? 'new'}
          others={project.subType === 'NETWORK' && findingFilter !== 'ALL' ? project.findings.filter((f) => f.findingType === findingFilter) : project.findings}
          onSwitch={(next) => { setSwitched(true); setEditingFinding(next); }}
          switched={switched}
          projectId={project.id}
          projectSubType={project.subType}
          finding={editingFinding}
          onClose={() => { setShowAddModal(false); setEditingFinding(null); }}
          onSaved={async () => { await fetchProject(); setShowAddModal(false); setEditingFinding(null); }}
          onPersisted={fetchProject}
        />
      )}

      {/* Edit Project Modal */}
      {showEditModal && project && (
        <EditProjectModal
          project={project}
          onClose={() => setShowEditModal(false)}
          onSaved={() => { fetchProject(); setShowEditModal(false); }}
        />
      )}
    </div>
  );
}

function EditProjectModal({ project, onClose, onSaved }: { project: any; onClose: () => void; onSaved: () => void }) {
  const { user } = useAuth();
  // The server only lets the assigned tester change the start date, so the field is shown to them alone.
  const canEditStartDate = user?.id === project.tester?.id;
  const [submitting, setSubmitting] = useState(false);
  const [customFields, setCustomFields] = useState<any[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string>>(project.customFieldValues || {});
  const [form, setForm] = useState({
    name: project.name,
    clientName: project.clientName,
    scope: project.scope || '',
    startDate: toDateInputValue(project.startDate),
    endDate: project.endDate ? toDateInputValue(project.endDate) : '',
    appVersion: project.appVersion || '',
    location: project.location || '',
    clientSpocName: project.clientSpocName || '',
    clientSpocDesignation: project.clientSpocDesignation || '',
    clientSpocEmail: project.clientSpocEmail || '',
    documentVersion: project.documentVersion || '',
    toolsUsed: project.toolsUsed || '',
    testingEnvironment: project.testingEnvironment || '',
    qaReviewerName: project.qaReviewerName || '',
    applicationDetails: project.applicationDetails || '',
    testingType: project.testingType || '',
    loginSystemTypes: project.loginSystemTypes || '',
    applicationNature: project.applicationNature || '',
    testingLimitation: project.testingLimitation || '',
    mobilePlatform: project.mobilePlatform || '',
    sha1: project.sha1 || '',
    codeLocation: project.codeLocation || '',
    systemUsername: project.systemUsername || '',
    systemHostname: project.systemHostname || '',
    loc: project.loc || '',
    externalInternal: project.externalInternal || '',
    networkActivityType: project.networkActivityType || '',
    totalScopeCount: project.totalScopeCount != null ? String(project.totalScopeCount) : '',
    quarter: project.quarter || '',
    complianceType: project.complianceType || 'VAPT',
  });

  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const [asvDetails, setAsvDetails] = useState<AsvDetails>(project.asvDetails ?? {});
  const [aiFeatures, setAiFeatures] = useState(Boolean(project.aiFeatures));

  // Defends against rows saved before a past validation bug, which could
  // store malformed entries (e.g. []) instead of {ip, domainHostname, purpose}.
  const [networkScope, setNetworkScope] = useState<{ ip: string; domainHostname: string; purpose: string }[]>(
    (project.networkScope || []).map((r: any) => ({
      ip: r?.ip || '',
      domainHostname: r?.domainHostname || '',
      purpose: r?.purpose || '',
    })),
  );
  // Imported rows are appended after any rows the user has actually filled in (untouched blank rows are dropped).
  const importScopeRows = (added: { ip: string; domainHostname: string; purpose: string }[]) =>
    setNetworkScope((rows) => [...rows.filter((r) => r.ip || r.domainHostname || r.purpose), ...added]);
  const [scopeOpen, setScopeOpen] = useState(false); // Network Scope rows: collapsed until asked for (a new row opens it)
  const addScopeRow = () => {
    setScopeOpen(true);
    setNetworkScope((rows) => [...rows, { ip: '', domainHostname: '', purpose: '' }]);
  };
  const removeScopeRow = (i: number) => setNetworkScope((rows) => rows.filter((_, idx) => idx !== i));
  const setScopeRow = (i: number, key: 'ip' | 'domainHostname' | 'purpose', value: string) =>
    setNetworkScope((rows) => rows.map((r, idx) => (idx === i ? { ...r, [key]: value } : r)));

  const [toolsUsedTable, setToolsUsedTable] = useState<{ name: string; version: string; licenseType: string }[]>(
    (project.toolsUsedTable || []).map((r: any) => ({
      name: r?.name || '',
      version: r?.version || '',
      licenseType: r?.licenseType || 'Open Source',
    })),
  );
  const addToolRow = () => setToolsUsedTable((rows) => [...rows, { name: '', version: '', licenseType: 'Open Source' }]);
  const removeToolRow = (i: number) => setToolsUsedTable((rows) => rows.filter((_, idx) => idx !== i));
  const setToolRow = (i: number, key: 'name' | 'version' | 'licenseType', value: string) =>
    setToolsUsedTable((rows) => rows.map((r, idx) => (idx === i ? { ...r, [key]: value } : r)));

  // Network projects have no "Project Name" field — the project still
  // needs an identifying name (project lists, file names), so derive one
  // from client + quarter instead of asking for it.
  useEffect(() => {
    if (project.subType !== 'NETWORK') return;
    const derived = [form.clientName, 'Network', form.quarter].filter(Boolean).join(' - ');
    if (derived && derived !== form.name) set('name', derived);
  }, [project.subType, form.clientName, form.quarter]);

  useEffect(() => {
    if (!project.template?.id) {
      setCustomFields([]);
      return;
    }
    api.get(`/reports/templates/${project.template.id}/fields`)
      .then((res) => setCustomFields(res.data.filter((f: any) => f.isCustom)))
      .catch(() => setCustomFields([]));
  }, [project.template?.id]);

  const setCustomFieldValue = (name: string, value: string) =>
    setCustomFieldValues((prev) => ({ ...prev, [name]: value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (canEditStartDate && form.startDate && form.endDate && form.endDate < form.startDate) {
      alert('End Date cannot be earlier than Start Date');
      return;
    }
    setSubmitting(true);
    try {
      const payload: any = { ...form, customFieldValues, ...(form.complianceType === 'ASV' && { asvDetails }) };
      if (asksAboutAiFeatures(project.subType)) payload.aiFeatures = aiFeatures;
      if (!canEditStartDate || !form.startDate) delete payload.startDate;
      payload.totalScopeCount = form.totalScopeCount ? parseInt(form.totalScopeCount, 10) : undefined;
      if (project.subType === 'NETWORK') payload.networkScope = networkScope;
      payload.toolsUsedTable = toolsUsedTable;
      await api.put(`/projects/${project.id}`, payload);
      onSaved();
    } catch (error: any) {
      alert(error.response?.data?.message || 'Failed to update project');
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls = 'w-full min-w-0 px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 focus:border-emerald-500 text-sm text-white';
  const labelCls = 'block text-xs text-gray-400 mb-1';

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="bg-gray-900 rounded-2xl border border-gray-700 w-full max-w-5xl max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between p-6 border-b border-gray-700 sticky top-0 bg-gray-900 z-10">
          <h2 className="text-lg font-semibold text-white">Edit Project</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 rounded-lg hover:bg-gray-800 text-gray-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Testing Type (Platform) is fixed at creation and not editable here;
                Compliance Category leads the form to mirror the creation dialog's
                field order as closely as an immutable subType allows. */}
            <div>
              <label htmlFor="f-project-compliance-type" className={labelCls}>Compliance Type</label>
              <select id="f-project-compliance-type" value={form.complianceType} onChange={(e) => set('complianceType', e.target.value)} className={inputCls}>
                {categoryOptions(form.complianceType, project.subType).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </div>
            {project.subType !== 'NETWORK' && (
              <div>
                <label htmlFor="f-project-project-name" className={labelCls}>Project Name</label>
                <input id="f-project-project-name" type="text" required value={form.name} onChange={(e) => set('name', e.target.value)} className={inputCls} placeholder={project.subType === 'SCR' ? 'Enter Application Name' : undefined} />
              </div>
            )}
            <div>
              <label htmlFor="f-project-client-name" className={labelCls}>Client Name</label>
              <input id="f-project-client-name" type="text" required value={form.clientName} onChange={(e) => set('clientName', e.target.value)} className={inputCls} />
            </div>
            {shows(form.complianceType, 'appVersion') && (
            <div>
              <label htmlFor="f-project-app-version" className={labelCls}>App Version</label>
              <input id="f-project-app-version" type="text" value={form.appVersion} onChange={(e) => set('appVersion', e.target.value)} className={inputCls} />
            </div>
            )}
            <div>
              <label htmlFor="f-project-location" className={labelCls}>{form.complianceType === 'ASV' ? 'Client Address' : 'Location'}</label>
              <input id="f-project-location" type="text" value={form.location} onChange={(e) => set('location', e.target.value)} className={inputCls} />
            </div>
            {(form.complianceType === 'CERT_IN' || form.complianceType === 'ASV') && (
              <>
            <div>
              <label htmlFor="f-project-client-spoc-name" className={labelCls}>Client SPOC Name</label>
              <input id="f-project-client-spoc-name" type="text" value={form.clientSpocName} onChange={(e) => set('clientSpocName', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="f-project-client-spoc-designation" className={labelCls}>Client SPOC Designation</label>
              <input id="f-project-client-spoc-designation" type="text" value={form.clientSpocDesignation} onChange={(e) => set('clientSpocDesignation', e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="f-project-client-spoc-email-id" className={labelCls}>Client SPOC Email ID</label>
              <input id="f-project-client-spoc-email-id" type="email" value={form.clientSpocEmail} onChange={(e) => set('clientSpocEmail', e.target.value)} className={inputCls} />
            </div>
                {form.complianceType === 'ASV' && <AsvDetailFields value={asvDetails} onChange={setAsvDetails} labelCls={labelCls} inputCls={inputCls} />}
              </>
            )}
            {shows(form.complianceType, 'documentVersion') && (
            <div>
              <label htmlFor="f-project-document-version" className={labelCls}>Document Version</label>
              <input id="f-project-document-version" type="text" value={form.documentVersion} onChange={(e) => set('documentVersion', e.target.value)} className={inputCls} placeholder="e.g. 1.0" />
            </div>
            )}
            {shows(form.complianceType, 'qaReviewer') && (
            <div>
              <label htmlFor="f-project-qa-reviewer-name" className={labelCls}>QA Reviewer Name</label>
              <input id="f-project-qa-reviewer-name" type="text" value={form.qaReviewerName} onChange={(e) => set('qaReviewerName', e.target.value)} className={inputCls} />
            </div>
            )}
            {canEditStartDate && (
              <div>
                <label htmlFor="f-project-start-date" className={labelCls}>Start Date</label>
                <input id="f-project-start-date" type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} className={inputCls} />
              </div>
            )}
            <div>
              <label htmlFor="f-project-end-date" className={labelCls}>End Date</label>
              <input id="f-project-end-date" type="date" value={form.endDate} min={canEditStartDate ? form.startDate || undefined : undefined} onChange={(e) => set('endDate', e.target.value)} className={inputCls} />
            </div>
            {shows(form.complianceType, 'testingEnvironment') && (
            <div>
              <label htmlFor="f-project-testing-environment" className={labelCls}>Testing Environment</label>
              <select id="f-project-testing-environment" value={form.testingEnvironment} onChange={(e) => set('testingEnvironment', e.target.value)} className={inputCls}>
                <option value="">Select</option>
                <option value="Staging">Staging</option>
                <option value="UAT">UAT</option>
                <option value="Pre-Prod">Pre-Prod</option>
                <option value="Production">Production</option>
              </select>
            </div>
            )}
            {shows(form.complianceType, 'testingApproach') && project.subType !== 'SCR' && (
              <div>
                <label htmlFor="f-project-testing-approach" className={labelCls}>Testing Approach</label>
                <select id="f-project-testing-approach" value={form.testingType} onChange={(e) => set('testingType', e.target.value)} className={inputCls}>
                  <option value="">Select</option>
                  <option value="Black Box">Black Box</option>
                  <option value="Grey Box">Grey Box</option>
                  <option value="White Box">White Box</option>
                </select>
              </div>
            )}
            {project.subType !== 'NETWORK' && project.subType !== 'SCR' && (
              <div>
                <label htmlFor="f-project-types-of-login-system" className={labelCls}>Types of Login System</label>
                <input id="f-project-types-of-login-system" type="text" value={form.loginSystemTypes} onChange={(e) => set('loginSystemTypes', e.target.value)} className={inputCls} />
              </div>
            )}
            {project.subType === 'MOBILE' && (
              <div>
                <label htmlFor="f-project-android-ios" className={labelCls}>Android/iOS</label>
                <select id="f-project-android-ios" value={form.mobilePlatform} onChange={(e) => set('mobilePlatform', e.target.value)} className={inputCls}>
                  <option value="">Select platform</option>
                  <option value="Android">Android</option>
                  <option value="iOS">iOS</option>
                </select>
              </div>
            )}
            {project.subType === 'SCR' && (
              <>
                <div>
                  <label htmlFor="f-project-code-location" className={labelCls}>Code Location</label>
                  <input id="f-project-code-location" type="text" maxLength={500} value={form.codeLocation} onChange={(e) => set('codeLocation', e.target.value)} className={inputCls} placeholder="Enter location of source code" />
                </div>
                <div>
                  <label htmlFor="f-project-scanning-system-username" className={labelCls}>Scanning System Username</label>
                  <input id="f-project-scanning-system-username" type="text" maxLength={255} value={form.systemUsername} onChange={(e) => set('systemUsername', e.target.value)} className={inputCls} placeholder="Logged in Username of user during scanning." />
                </div>
                <div>
                  <label htmlFor="f-project-scanning-system-hostname" className={labelCls}>Scanning System Hostname</label>
                  <input id="f-project-scanning-system-hostname" type="text" maxLength={255} value={form.systemHostname} onChange={(e) => set('systemHostname', e.target.value)} className={inputCls} placeholder="Hostname of system where scanning was performed." />
                </div>
                <div>
                  <label htmlFor="f-project-line-of-code-loc" className={labelCls}>Line of Code (LOC)</label>
                  <input id="f-project-line-of-code-loc" type="text" inputMode="numeric" maxLength={30} value={form.loc} onChange={(e) => set('loc', e.target.value)} className={inputCls} placeholder="e.g. 125000" />
                </div>
              </>
            )}
            {asksAboutAiFeatures(project.subType) && <AiFeaturesField checked={aiFeatures} onChange={setAiFeatures} />}
            {(project.subType === 'MOBILE' || project.subType === 'THICK_CLIENT' || project.subType === 'SCR') && (
              <div>
                <label htmlFor="f-project-sha-1" className={labelCls}>SHA-1</label>
                <input id="f-project-sha-1" type="text" value={form.sha1} onChange={(e) => set('sha1', e.target.value)} className={inputCls} />
              </div>
            )}
            {project.subType === 'NETWORK' && (
              <>
                {shows(form.complianceType, 'scopeExposure') && (
                <div>
                  <label htmlFor="f-project-scope-exposure" className={labelCls}>Scope Exposure</label>
                  <select id="f-project-scope-exposure" value={form.externalInternal} onChange={(e) => set('externalInternal', e.target.value)} className={inputCls}>
                    <option value="">Select exposure</option>
                    <option value="External">External</option>
                    <option value="Internal">Internal</option>
                  </select>
                </div>
                )}
                {shows(form.complianceType, 'networkActivityType') && (
                <div>
                  <label htmlFor="f-project-network-activity-type" className={labelCls}>Network Activity Type</label>
                  <select id="f-project-network-activity-type" value={form.networkActivityType} onChange={(e) => set('networkActivityType', e.target.value)} className={inputCls}>
                    <option value="">Select activity type</option>
                    <option value="VA">VA</option>
                    <option value="PT">PT</option>
                    <option value="VAPT">VAPT</option>
                  </select>
                </div>
                )}
                <div>
                  <label htmlFor="f-project-total-scope-count" className={labelCls}>Total Scope Count</label>
                  <input id="f-project-total-scope-count" type="number" min="0" value={form.totalScopeCount} onChange={(e) => set('totalScopeCount', e.target.value)} className={inputCls} />
                </div>
              </>
            )}
          </div>

          {project.subType === 'NETWORK' && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className={labelCls}>Network Scope</label>
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <ScopeImportButton rows={networkScope} onImport={importScopeRows} />
                  <button type="button" onClick={addScopeRow} className="text-xs text-emerald-400 hover:text-emerald-300">+ Add Row</button>
                </div>
              </div>
              <ScopeToggle open={scopeOpen} onToggle={() => setScopeOpen((v) => !v)} count={networkScope.length} />
              <div className="space-y-2">
                {scopeOpen && networkScope.map((row, i) => (
                  <div key={i} className="grid grid-cols-1 md:grid-cols-[2rem_1fr_1fr_1fr_auto] gap-2 items-center">
                    <span className="text-xs text-gray-500 md:text-right" aria-label="S.No">{i + 1}</span>
                    <input type="text" value={row.ip || ''} onChange={(e) => setScopeRow(i, 'ip', e.target.value)} className={inputCls} placeholder="IP" />
                    <input type="text" value={row.domainHostname || ''} onChange={(e) => setScopeRow(i, 'domainHostname', e.target.value)} className={inputCls} placeholder="Domain / Hostname" />
                    <input type="text" value={row.purpose || ''} onChange={(e) => setScopeRow(i, 'purpose', e.target.value)} className={inputCls} placeholder="Purpose" />
                    <button type="button" onClick={() => removeScopeRow(i)} className="text-xs text-red-400 hover:text-red-300 px-2">Remove</button>
                  </div>
                ))}
                {scopeOpen && networkScope.length === 0 && <p className="text-xs text-gray-500">No scope rows added yet.</p>}
              </div>
            </div>
          )}

          {shows(form.complianceType, 'toolsUsed') && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className={labelCls}>Tools Used</label>
              <button type="button" onClick={addToolRow} className="text-xs text-emerald-400 hover:text-emerald-300">+ Add Row</button>
            </div>
            <div className="space-y-2">
              {toolsUsedTable.map((row, i) => (
                <div key={i} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center">
                  <input type="text" value={row.name || ''} onChange={(e) => setToolRow(i, 'name', e.target.value)} className={inputCls} placeholder="Name" />
                  <input type="text" value={row.version || ''} onChange={(e) => setToolRow(i, 'version', e.target.value)} className={inputCls} placeholder="Version" />
                  <select value={row.licenseType || 'Open Source'} onChange={(e) => setToolRow(i, 'licenseType', e.target.value)} className={inputCls}>
                    <option value="Open Source">Open Source</option>
                    <option value="Licensed">Licensed</option>
                  </select>
                  <button type="button" onClick={() => removeToolRow(i)} className="text-xs text-red-400 hover:text-red-300 px-2">Remove</button>
                </div>
              ))}
              {toolsUsedTable.length === 0 && <p className="text-xs text-gray-500">No tools added yet.</p>}
            </div>
          </div>
          )}

          {project.subType !== 'NETWORK' && (
            <div>
              <label htmlFor="f-project-scope" className={labelCls}>Scope</label>
              <textarea id="f-project-scope" rows={2} value={form.scope} onChange={(e) => set('scope', e.target.value)} className={inputCls} placeholder={project.subType === 'SCR' ? 'Enter File/zip name whose SHA1 is calculated.' : undefined} />
            </div>
          )}
          {project.subType !== 'NETWORK' && (
            <div>
              <label htmlFor="f-project-application-build-details" className={labelCls}>Application / Build Details</label>
              <textarea id="f-project-application-build-details" rows={2} value={form.applicationDetails} onChange={(e) => set('applicationDetails', e.target.value)} className={inputCls} />
            </div>
          )}
          <div>
            <label htmlFor="f-project-quarter-frequency" className={labelCls}>Quarter/Frequency</label>
            <input id="f-project-quarter-frequency" type="text" value={form.quarter} onChange={(e) => set('quarter', e.target.value)} className={inputCls} placeholder="e.g. Q1, H1, Annually, Half-yearly" />
          </div>
          {project.subType !== 'NETWORK' && (
            <div>
              <label htmlFor="f-project-nature-purpose-of-the-application" className={labelCls}>Nature / Purpose of the Application</label>
              <textarea id="f-project-nature-purpose-of-the-application" rows={8} value={form.applicationNature} onChange={(e) => set('applicationNature', e.target.value)} className={`${inputCls} min-h-[10rem] max-h-[60vh] resize-y`} />
            </div>
          )}
          {form.complianceType !== 'ASV' && (
            <div>
              <label htmlFor="f-project-testing-limitation" className={labelCls}>Testing Limitation</label>
              <textarea id="f-project-testing-limitation" rows={8} value={form.testingLimitation} onChange={(e) => set('testingLimitation', e.target.value)} className={`${inputCls} min-h-[10rem] max-h-[60vh] resize-y`} placeholder="Leave empty for N/A" />
              {project.subType === 'NETWORK' && <NetworkLimitationCaution />}
            </div>
          )}

          {customFields.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-gray-700">
              <p className="text-sm font-medium text-gray-300 pt-2">Additional Template Fields</p>
              {customFields.map((field) => (
                <div key={field.id}>
                  <label className="block text-sm text-gray-300 mb-1">{field.name}</label>
                  <input
                    value={customFieldValues[field.normalizedName] || ''}
                    onChange={(e) => setCustomFieldValue(field.normalizedName, e.target.value)}
                    className={inputCls}
                  />
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm disabled:opacity-50"
            >
              {submitting ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </motion.div>
    </div>,
    document.body
  );
}

// Admin: every active tester. TL/AVP: GET /users already returns only their own team, and the
// server re-checks the team on save.
function AssignedTesterField({ project, onChanged }: {
  project: { id: string; tester: { id: string; username: string; fullName?: string | null } };
  onChanged: () => void;
}) {
  const showToast = useToast();
  const [editing, setEditing] = useState(false);
  const [testers, setTesters] = useState<{ id: string; username: string; fullName?: string | null }[]>([]);
  const [selected, setSelected] = useState(project.tester.id);
  const [saving, setSaving] = useState(false);

  const startEditing = async () => {
    try {
      const { data } = await api.get('/users');
      setTesters(data.filter((u: any) => u.role === 'TESTER' && u.isActive && !u.deletedAt));
      setSelected(project.tester.id);
      setEditing(true);
    } catch {
      showToast('Could not load testers', 'error');
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await api.post(`/projects/${project.id}/reassign`, { testerId: selected });
      showToast('Tester reassigned', 'success');
      setEditing(false);
      onChanged();
    } catch (e: any) {
      showToast(e.response?.data?.message || 'Could not reassign project', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <div>
        <p className="text-gray-500 text-xs">Assigned Tester</p>
        <p className="text-white font-medium">
          {project.tester.fullName || project.tester.username}{' '}
          <button onClick={startEditing} className="ml-1 text-xs text-emerald-400 hover:text-emerald-300">Change</button>
        </p>
      </div>
    );
  }
  return (
    <div>
      <p className="text-gray-500 text-xs">Assigned Tester</p>
      <div className="flex items-center gap-2">
        <select
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          className="px-2 py-1 rounded-lg text-sm bg-gray-800 border border-gray-700 focus:border-emerald-500 outline-none text-white"
        >
          {!testers.some((t) => t.id === project.tester.id) && (
            <option value={project.tester.id}>{project.tester.fullName || project.tester.username}</option>
          )}
          {testers.map((t) => (
            <option key={t.id} value={t.id}>{t.fullName || t.username}</option>
          ))}
        </select>
        <button onClick={save} disabled={saving || selected === project.tester.id} className="text-xs text-emerald-400 hover:text-emerald-300 disabled:opacity-50">Save</button>
        <button onClick={() => setEditing(false)} className="text-xs text-gray-400 hover:text-gray-300">Cancel</button>
      </div>
    </div>
  );
}

function ChangedMark({ changes }: { changes: ProjectChange[] }) {
  if (!changes.length) return null;
  const last = changes[changes.length - 1];
  return (
    <span title={`Changed after completion (${changes.length}×). Latest: ${changeValue(last.oldValue)} → ${changeValue(last.newValue)}`}>
      <Pencil className="inline w-3 h-3 ml-1 text-amber-400" aria-label="Changed after completion" />
    </span>
  );
}

function InfoField({ label, value, changes = [] }: { label: string; value: string; changes?: ProjectChange[] }) {
  return (
    <div className="min-w-0">
      <p className="text-gray-500 text-xs">{label}<ChangedMark changes={changes} /></p>
      <p className="text-white font-medium break-words [overflow-wrap:anywhere]">{value}</p>
    </div>
  );
}

function FindingCard({ finding, index, canEdit, canDelete, network, typeIndicator, onEdit, onDelete }: {
  finding: Finding;
  index: number;
  canEdit: boolean;
  canDelete: boolean;
  // Network projects: show CVSS vector and CVE IDs, and the VA/PT indicator instead of the classification badge.
  network: boolean;
  // 'VA' | 'PT' only while the All tab is selected; null under a VA/PT tab (the tab already says which).
  typeIndicator: 'VA' | 'PT' | null;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const sev = useSeverity();
  const [expanded, setExpanded] = useState(false);
  const cvss = finding.cvssScoreOverride ?? finding.vulnerability.cvssScore ?? '-';
  // An overridden CVSS score (e.g. from the calculator) decides the severity, as it does in the reports.
  const severity = finding.cvssScoreOverride != null ? (cvssSeverity(finding.cvssScoreOverride) === 'None' ? 'Info' : cvssSeverity(finding.cvssScoreOverride)) : finding.vulnerability.severity;

  // PoC completion indicator — backend getPocReadiness is the single source of truth
  const pocComplete = finding.pocComplete;
  const pocIndicatorText: Record<Finding['pocReadiness'], string> = {
    ready: 'Steps/POC Present',
    steps_missing: 'Steps Missing',
    poc_missing: 'PoC Missing',
    both_missing: 'Steps & PoC Missing',
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.05 }}
      className="glass-card rounded-xl overflow-hidden"
    >
      <div
        className="p-4 flex items-center gap-4 cursor-pointer hover:bg-white/5 transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="w-8 h-8 rounded-lg bg-gray-800 flex items-center justify-center text-sm font-bold text-gray-400">
          {index + 1}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h3 className="text-sm font-medium text-white truncate">{finding.vulnerability.name}</h3>
            <span className="px-2 py-0.5 rounded-full text-xs font-medium border" style={sev.badgeStyle(severity)}>
              {sev.label(severity)}
            </span>
            <OutOfScopeBadge instances={finding.outOfScope} />
            {!network && finding.classification && (
              <span className="px-2 py-0.5 rounded-full text-xs font-medium border bg-cyan-500/10 text-cyan-400 border-cyan-500/20">
                {finding.classification}
              </span>
            )}
            {typeIndicator && (
              <span
                title={typeIndicator === 'VA' ? 'VA finding (imported from a Nessus scan)' : 'PT finding (added from the Vulnerability DB)'}
                className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${
                  typeIndicator === 'VA'
                    ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20'
                    : 'bg-violet-500/10 text-violet-400 border-violet-500/20'
                }`}
              >
                {typeIndicator}
              </span>
            )}
            {finding.vulnerability.cvssVectorSource === 'calculated' && (
              <span
                title={`Calculated from the imported score and the project's exposure; several vectors can give this score. Review before relying on it.\n${stripCvssPrefix(finding.vulnerability.cvssVector)}`}
                className="px-2 py-0.5 rounded-full text-xs font-medium border bg-amber-500/10 text-amber-400 border-amber-500/20"
              >
                CVSS vector: calculated, review
              </span>
            )}
            {finding.vulnerability.cvssVectorSource === 'unresolved' && (
              <span
                title="No vector in the scan, and none could be determined from the score and the project's exposure."
                className="px-2 py-0.5 rounded-full text-xs font-medium border bg-gray-500/10 text-gray-400 border-gray-500/20"
              >
                CVSS vector: unresolved
              </span>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-0.5 truncate">
            CVSS: {cvss} {finding.cvssScoreOverride !== null && finding.cvssScoreOverride !== undefined && (
              <span className="text-amber-400">(overridden)</span>
            )}
            {finding.classification && finding.vulnerability.cvssScore == null && finding.cvssScoreOverride == null && (
              <span className="inline-flex align-middle ml-1 text-amber-400" title="No CVSS score in Nessus" aria-label="No CVSS score in Nessus">
                <AlertCircle className="w-3 h-3" />
              </span>
            )}
            {network && (
              <>
                {' | '}
                <span className="font-mono" title="CVSS vector">{stripCvssPrefix(finding.cvssVectorOverride ?? finding.vulnerability.cvssVector) || '-'}</span>
              </>
            )}
            {finding.vulnerability.cveId && <span className="text-cyan-400 ml-2">{finding.vulnerability.cveId}</span>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* PoC Indicator (#5) */}
          <span
            title={pocIndicatorText[finding.pocReadiness]}
            className={`p-1.5 rounded-lg transition-all ${
              pocComplete
                ? 'text-emerald-400 bg-emerald-500/10'
                : 'text-amber-400 bg-amber-500/10'
            }`}
          >
            {pocComplete ? <CheckCircle className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
          </span>
          {canEdit && (
            <button
              onClick={(e) => { e.stopPropagation(); onEdit(); }}
              className="p-1.5 rounded-lg text-gray-400 hover:text-emerald-400 hover:bg-emerald-500/10 transition-all"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
          {canDelete && (
            <button
              onClick={(e) => { e.stopPropagation(); onDelete(); }}
              className="p-1.5 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-all"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {expanded ? <ChevronUp className="w-4 h-4 text-gray-500" /> : <ChevronDown className="w-4 h-4 text-gray-500" />}
        </div>
      </div>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 pt-2 border-t border-gray-700/50 space-y-3">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-gray-500 text-xs">Authentication Type</p>
                  <p className="text-white">{finding.authenticationType || 'N/A'}</p>
                </div>
                <div>
                  <p className="text-gray-500 text-xs">Status</p>
                  <p className="text-white">{finding.reportStatus}</p>
                </div>
              </div>
              {network && finding.vulnerability.cveId && (
                <div>
                  <p className="text-gray-500 text-xs">CVE ID(s)</p>
                  <p className="text-cyan-400 text-sm mt-1 break-words">{finding.vulnerability.cveId}</p>
                </div>
              )}
              {finding.affectedInstances.length > 0 && (
                <div>
                  <p className="text-gray-500 text-xs">Affected Instances</p>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {finding.affectedInstances.map((inst, i) => {
                      const out = finding.outOfScope?.includes(inst);
                      return (
                        <span key={i} title={out ? 'Not in the project scope' : undefined} className={`px-2 py-0.5 rounded text-xs ${out ? 'border border-amber-500/60 bg-amber-500/15 text-amber-300' : 'bg-gray-800 text-gray-300'}`}>
                          {inst}{out && <span className="sr-only"> (not in the project scope)</span>}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <p className="text-gray-500 text-xs">Description</p>
                <p className="text-gray-300 text-sm mt-1 whitespace-pre-wrap">{finding.vulnerability.description}</p>
              </div>
              <div>
                <p className="text-gray-500 text-xs">Impact</p>
                <p className="text-gray-300 text-sm mt-1 whitespace-pre-wrap">{finding.vulnerability.impact}</p>
              </div>
              <div>
                <p className="text-gray-500 text-xs">Remediation</p>
                <p className="text-gray-300 text-sm mt-1 whitespace-pre-wrap">{finding.vulnerability.remediation}</p>
              </div>
              {finding.proofOfConcept?.trim() && (
                <div>
                  <p className="text-gray-500 text-xs">POC/Results</p>
                  <pre className="mt-1 max-h-96 overflow-auto rounded bg-gray-900/60 p-3 text-xs text-gray-300 whitespace-pre-wrap break-words font-mono">{finding.proofOfConcept}</pre>
                </div>
              )}
              {finding.testerNotes && (
                <div>
                  <p className="text-gray-500 text-xs">Tester Notes</p>
                  <p className="text-gray-300 text-sm mt-1 whitespace-pre-wrap">{finding.testerNotes}</p>
                </div>
              )}
              {finding.pocSteps.length > 0 && (
                <div>
                  <p className="text-gray-500 text-xs mb-2">POC Steps ({finding.pocSteps.length})</p>
                  <div className="space-y-2">
                    {finding.pocSteps.map((step) => (
                      <div key={step.id} className="flex gap-3 p-2 rounded-lg bg-gray-800/50">
                        <span className="w-6 h-6 rounded bg-emerald-500/10 text-emerald-400 text-xs flex items-center justify-center font-medium shrink-0">
                          {step.stepNo}
                        </span>
                        <div className="flex-1">
                          <p className="text-sm text-gray-300">{step.description}</p>
                          {stepImages(step).length > 0 && (
                            <p className="text-xs text-cyan-400 mt-1">
                              {stepImages(step).length === 1 ? 'Screenshot' : `Screenshots (${stepImages(step).length})`}: {stepImages(step).map(pocFileLabel).join(', ')}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function FindingModal({ projectId, projectSubType, finding, others, onSwitch, switched, onClose, onSaved, onPersisted }: {
  /** The findings beside the one being edited, in the order of the page. */
  others: Finding[];
  onSwitch: (finding: Finding) => void;
  switched: boolean;
  projectId: string;
  projectSubType: string;
  finding: Finding | null;
  onClose: () => void;
  onSaved: () => void;
  /** A change was saved while the modal stays open (CVSS Apply to Finding): refresh the data behind it. */
  onPersisted?: () => void;
}) {
  const sev = useSeverity();
  const { can } = useBranding();
  const showToast = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [applyingCvss, setApplyingCvss] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCategory, setSearchCategory] = useState<'BOTH' | 'APPLICATION_API' | 'NETWORK'>('BOTH');
  const [searchResults, setSearchResults] = useState<Vulnerability[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [selectedVuln, setSelectedVuln] = useState<Vulnerability | null>(finding?.vulnerability || null);
  // Batch-add: pick several vulnerabilities at once, each created as a bare
  // finding (no CVSS override / POC yet) — tester fills those in later via
  // the existing Edit Finding flow, same as any other incomplete finding.
  const [batchVulns, setBatchVulns] = useState<Vulnerability[]>([]);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  // New findings walk through Search -> Preview -> Configure as distinct steps
  // instead of one long scrolling form. Editing an existing finding skips
  // straight to Configure since the vulnerability is already fixed.
  const [step, setStep] = useState<'search' | 'configure'>(finding ? 'configure' : 'search');

  const [form, setForm] = useState({
    testerNotes: finding?.testerNotes || '',
    affectedInstances: finding?.affectedInstances?.join('\n') || '',
    authenticationType: finding?.authenticationType || '',
    proofOfConcept: finding?.proofOfConcept || '',
    vulnerabilityDependency: finding?.vulnerabilityDependency || '',
    closureRemarks: finding?.closureRemarks || '',
    reportStatus: finding?.reportStatus || 'Open',
    cvssScoreOverride: finding?.cvssScoreOverride?.toString() || '',
    cvssVectorOverride: finding?.cvssVectorOverride || '',
  });

  const [pocSteps, setPocSteps] = useState<PocStep[]>(
    finding?.pocSteps?.map(s => ({ ...s })) || []
  );
  const [uploadingStep, setUploadingStep] = useState<number | null>(null);
  // Pictures of the screenshots added in this form, by stored key: the server shows only those already on a finding.
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const previewUrls = useRef<string[]>([]);
  useEffect(() => () => previewUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);
  const confirm = useConfirm();
  const snapshot = JSON.stringify([form, pocSteps]);
  const saved = useRef(snapshot);
  const currentItem = useRef<HTMLButtonElement>(null);
  // In braces: newer browsers return a promise from scrollIntoView, which React would take for a clean-up function.
  useEffect(() => {
    currentItem.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  const position = finding ? others.findIndex((f) => f.id === finding.id) : -1;
  const switchTo = async (next: Finding | undefined) => {
    if (!next || next.id === finding?.id || uploadingStep !== null || submitting) return;
    if (snapshot !== saved.current) {
      const leave = await confirm({ title: 'Leave without saving?', message: 'What you changed in this finding has not been saved.', confirmLabel: 'Leave', danger: true });
      if (!leave) return;
    }
    onSwitch(next);
  };
  const [showCvssCalc, setShowCvssCalc] = useState(false);
  const [moreOpen, setMoreOpen] = useState(Boolean(finding?.cvssScoreOverride != null || finding?.cvssVectorOverride || finding?.vulnerabilityDependency || finding?.closureRemarks));
  // "Add Manually": a vulnerability that is not in the Vulnerability DB, created for this project only.
  const [showManual, setShowManual] = useState(false);
  // "Import Project Findings" (.csv / .xlsx): project-only findings, never added to the Vulnerability DB.
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importFiles, setImportFiles] = useState<File[]>([]);
  const handleImportSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (chosen.length === 0) return;
    if (chosen.length > IMPORT_MAX_FILES) {
      alert(`Choose at most ${IMPORT_MAX_FILES} files at once.`);
      return;
    }
    if (chosen.some((f) => !/\.(csv|xlsx)$/i.test(f.name))) {
      alert('Choose .csv or .xlsx files.');
      return;
    }
    if (chosen.some((f) => f.size > IMPORT_MAX_BYTES)) {
      alert('A file is larger than 100 MB, the upload limit.');
      return;
    }
    setImportFiles(chosen);
  };

  const uploadStepImages = async (index: number, files: File[], existing?: string[]) => {
    setUploadingStep(index);
    try {
      let list = existing ?? stepImages(pocSteps[index]);
      for (const file of files) {
        if (list.length >= MAX_POC_IMAGES) {
          alert(`A step can have at most ${MAX_POC_IMAGES} PoC images.`);
          break;
        }
        const data = new FormData();
        data.append('file', file);
        const res = await api.post('/findings/upload-poc-image', data, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
        list = [...list, res.data.path];
        const url = URL.createObjectURL(file);
        previewUrls.current.push(url);
        setPreviews((shown) => ({ ...shown, [res.data.path]: url }));
        setPocSteps((prev) => prev.map((s, i) => (i === index ? withStepImages(s, list) : s)));
      }
    } catch (error: any) {
      alert(error.response?.data?.message || 'Image upload failed');
    } finally {
      setUploadingStep(null);
    }
  };

  /** Screenshots dropped on a step, or (index null) below the steps to start a new one. */
  const dropImages = (event: React.DragEvent, index: number | null) => {
    event.preventDefault();
    event.stopPropagation(); // or the desktop app's page-wide drop would add them a second time
    const files = Array.from(event.dataTransfer.files).filter((file) => file.type.startsWith('image/'));
    if (files.length === 0) return showToast('Drop image files (screenshots) here.', 'error');
    if (uploadingStep !== null) return showToast('Wait for the current upload to finish.', 'error');
    if (index !== null) return void uploadStepImages(index, files);
    setPocSteps((prev) => [...prev, { stepNo: prev.length + 1, description: '', id: `temp-${Date.now()}` }]);
    uploadStepImages(pocSteps.length, files, []);
  };

  const removeStepImage = (index: number, imageIndex: number) =>
    setPocSteps((prev) => prev.map((s, i) => (i === index ? withStepImages(s, stepImages(s).filter((_, j) => j !== imageIndex)) : s)));

  const moveStepImage = (index: number, imageIndex: number, delta: -1 | 1) =>
    setPocSteps((prev) =>
      prev.map((s, i) => {
        if (i !== index) return s;
        const list = stepImages(s);
        const to = imageIndex + delta;
        if (to < 0 || to >= list.length) return s;
        [list[imageIndex], list[to]] = [list[to], list[imageIndex]];
        return withStepImages(s, list);
      }),
    );

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Search vulnerabilities
  useEffect(() => {
    if (!searchQuery || searchQuery.length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ search: searchQuery });
        if (searchCategory !== 'BOTH') params.set('category', searchCategory);
        const response = await api.get(`/vulnerabilities?${params.toString()}`);
        setSearchResults(response.data);
        setShowDropdown(true);
      } catch (error) {
        console.error('Search failed:', error);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, searchCategory]);

  const selectVulnerability = (vuln: Vulnerability) => {
    setSelectedVuln(vuln);
    setSearchQuery(vuln.name);
    setShowDropdown(false);
  };

  const goToConfigure = () => {
    if (!selectedVuln) return;
    setStep('configure');
  };

  const toggleBatchVuln = (vuln: Vulnerability) => {
    setBatchVulns((prev) =>
      prev.some((v) => v.id === vuln.id) ? prev.filter((v) => v.id !== vuln.id) : [...prev, vuln]
    );
  };

  const handleBatchAdd = async () => {
    if (batchVulns.length === 0) return;
    setBatchSubmitting(true);
    try {
      for (const vuln of batchVulns) {
        await api.post('/findings', {
          projectId,
          vulnId: vuln.id,
          testerNotes: '',
          affectedInstances: [],
          reportStatus: 'Open',
        });
      }
      onSaved();
    } catch (error: any) {
      alert(error.response?.data?.message || 'Failed to add findings');
    } finally {
      setBatchSubmitting(false);
    }
  };

  // Apply to Finding: an existing finding saves the CVSS pair at once (only those two fields, through the normal
  // update endpoint, so nothing else in the form is written); a finding not created yet just fills the form.
  const applyCvss = async (score: number, vector: string) => {
    if (!finding) {
      setForm((f) => ({ ...f, cvssScoreOverride: score.toString(), cvssVectorOverride: vector }));
      return;
    }
    if (applyingCvss) return;
    setApplyingCvss(true);
    try {
      const res = await api.put(`/findings/${finding.id}`, { cvssScoreOverride: score, cvssVectorOverride: vector });
      // What the form shows is what the server confirmed.
      setForm((f) => ({
        ...f,
        cvssScoreOverride: res.data?.cvssScoreOverride?.toString() ?? score.toString(),
        cvssVectorOverride: res.data?.cvssVectorOverride ?? vector,
      }));
      // Already stored, so not an unsaved change.
      const [before, steps] = JSON.parse(saved.current);
      saved.current = JSON.stringify([{
        ...before,
        cvssScoreOverride: res.data?.cvssScoreOverride?.toString() ?? score.toString(),
        cvssVectorOverride: res.data?.cvssVectorOverride ?? vector,
      }, steps]);
      showToast('CVSS saved to the finding', 'success');
      onPersisted?.();
    } catch (error: any) {
      // The calculated values stay in the calculator so the user can apply again.
      showToast(error.response?.data?.message || 'Could not save the CVSS values — nothing was changed. Try Apply to Finding again.', 'error');
    } finally {
      setApplyingCvss(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVuln && !finding) {
      alert('Please select a vulnerability');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        projectId,
        vulnId: selectedVuln?.id || finding?.vulnId,
        testerNotes: form.testerNotes,
        affectedInstances: form.affectedInstances.split('\n').filter(s => s.trim()),
        authenticationType: form.authenticationType || undefined,
        proofOfConcept: form.proofOfConcept || undefined,
        vulnerabilityDependency: form.vulnerabilityDependency || undefined,
        ...(finding && { closureRemarks: form.closureRemarks }),
        reportStatus: form.reportStatus,
        cvssScoreOverride: form.cvssScoreOverride ? parseFloat(form.cvssScoreOverride) : undefined,
        cvssVectorOverride: form.cvssVectorOverride || undefined,
      };

      if (finding) {
        await api.put(`/findings/${finding.id}`, payload);
        const keptIds = new Set(pocSteps.filter(s => s.id && !s.id.startsWith('temp-')).map(s => s.id));
        for (const original of finding.pocSteps) {
          if (original.id && !keptIds.has(original.id)) {
            await api.delete(`/findings/${finding.id}/poc-steps/${original.id}`);
          }
        }
        for (const step of pocSteps) {
          if (step.id && !step.id.startsWith('temp-')) {
            await api.put(`/findings/${finding.id}/poc-steps/${step.id}`, {
              stepNo: step.stepNo,
              description: step.description,
              imagePaths: stepImages(step),
            });
          } else {
            await api.post(`/findings/${finding.id}/poc-steps`, {
              stepNo: step.stepNo,
              description: step.description,
              imagePaths: stepImages(step),
            });
          }
        }
      } else {
        const res = await api.post('/findings', payload);
        const newFindingId = res.data.id;
        for (const step of pocSteps) {
          await api.post(`/findings/${newFindingId}/poc-steps`, {
            stepNo: step.stepNo,
            description: step.description,
            imagePaths: stepImages(step),
          });
        }
      }

      onSaved();
    } catch (error: any) {
      alert(error.response?.data?.message || 'Failed to save finding');
    } finally {
      setSubmitting(false);
    }
  };

  const addPocStep = () => {
    setPocSteps([...pocSteps, { stepNo: pocSteps.length + 1, description: '', id: `temp-${Date.now()}` }]);
  };

  const updatePocStep = (index: number, field: 'description', value: string) => {
    const updated = [...pocSteps];
    updated[index] = { ...updated[index], [field]: value };
    setPocSteps(updated);
  };

  const removePocStep = (index: number) => {
    const updated = pocSteps.filter((_, i) => i !== index);
    updated.forEach((s, i) => { s.stepNo = i + 1; });
    setPocSteps(updated);
  };

  // Scan-imported (VA) findings take their evidence from the scan; steps and screenshots are for the others.
  const hasSteps = finding?.findingType !== 'VA' || projectSubType === 'SCR';
  const readiness = readinessOf(pocSteps);
  // A finding imported with its own POC/Results text is ready without steps (the server's rule).
  const fromText = readiness !== 'ready' && pocSteps.length === 0 && finding?.pocSteps.length === 0 && finding.pocReadiness === 'ready';
  const ready = readiness === 'ready' || fromText;
  const banner = fromText ? { title: 'POC/Results imported', help: 'This finding is ready for the report.' } : READINESS[readiness];

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm"
      // A file that misses the drop areas must not make the browser open it in place of PMIS.
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={(e) => e.preventDefault()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="finding-panel-title"
        initial={switched ? false : { opacity: 0, x: 48 }}
        animate={{ opacity: 1, x: 0 }}
        className="flex h-full w-full max-w-6xl border-l border-gray-700 bg-gray-900 shadow-2xl"
      >
        {finding && others.length > 1 && (
          <nav aria-label="Findings of this project" className="hidden w-72 shrink-0 space-y-2 overflow-y-auto border-r border-gray-700 p-3 lg:block">
            {others.map((other) => {
              const current = other.id === finding.id;
              const done = current ? ready : other.pocReadiness === 'ready';
              const severity = other.cvssScoreOverride != null ? (cvssSeverity(other.cvssScoreOverride) === 'None' ? 'Info' : cvssSeverity(other.cvssScoreOverride)) : other.vulnerability.severity;
              return (
                <button
                  key={other.id}
                  ref={current ? currentItem : undefined}
                  type="button"
                  aria-current={current ? 'true' : undefined}
                  onClick={() => switchTo(other)}
                  className={`w-full rounded-xl border px-3 py-2.5 text-left transition-colors ${current ? 'border-emerald-500 bg-emerald-500/10' : 'border-gray-800 hover:bg-white/5'}`}
                >
                  <span className="block truncate text-sm font-medium text-white">{other.vulnerability.name}</span>
                  <span className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                    <span className="rounded-full border px-2 py-0.5" style={sev.badgeStyle(severity)}>{sev.label(severity)}</span>
                    <span className={done ? 'text-emerald-400' : 'text-amber-400'}>{done ? 'Ready' : READINESS[current ? readiness : other.pocReadiness].title}</span>
                  </span>
                </button>
              );
            })}
          </nav>
        )}
        <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-gray-700 bg-gray-900 px-6 py-4">
          <h2 id="finding-panel-title" className="text-lg font-semibold text-white">
            {finding ? 'Edit Finding' : 'Add Finding'}
          </h2>
          <div className="flex items-center gap-1">
            {finding && others.length > 1 && (
              <>
                <button type="button" onClick={() => switchTo(others[position - 1])} disabled={position <= 0} aria-label="Previous finding" className="rounded-lg p-2 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"><ChevronUp className="h-5 w-5" /></button>
                <button type="button" onClick={() => switchTo(others[position + 1])} disabled={position >= others.length - 1} aria-label="Next finding" className="rounded-lg p-2 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"><ChevronDown className="h-5 w-5" /></button>
              </>
            )}
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-gray-400 hover:bg-gray-800">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <AnimatePresence mode="wait">
            {step === 'search' && (
              <motion.div
                key="search"
                variants={TRANSITION_VARIANTS.scaleFade}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={TRANSITION_TIMING}
                className="space-y-4"
              >
                <div className="relative" ref={searchRef}>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-sm text-gray-300">Search Vulnerability Database *</label>
                    <div className="flex items-center gap-1 text-xs">
                      {(['BOTH', 'APPLICATION_API', 'NETWORK'] as const).map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setSearchCategory(c)}
                          className={`px-2 py-1 rounded-md transition-all ${
                            searchCategory === c
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                              : 'bg-gray-800/50 text-gray-400 border border-gray-700 hover:text-white'
                          }`}
                        >
                          {c === 'BOTH' ? 'Both' : c === 'APPLICATION_API' ? 'Application/API' : 'Network'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                    <input aria-label="Search the vulnerability library"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Type to search vulnerabilities..."
                      className="w-full pl-10 pr-4 py-2 rounded-lg bg-gray-800/50 border border-gray-700 focus:border-emerald-500 text-sm text-white"
                    />
                  </div>
                  {showDropdown && searchResults.length > 0 && (
                    <div className="absolute z-20 w-full mt-1 bg-gray-800 border border-gray-700 rounded-lg shadow-xl max-h-96 overflow-y-auto">
                      {searchResults.map((vuln) => {
                        const inBatch = batchVulns.some((v) => v.id === vuln.id);
                        return (
                          <div
                            key={vuln.id}
                            className="flex items-center gap-1 px-2 hover:bg-gray-700 transition-colors border-b border-gray-700/50 last:border-0"
                          >
                            <button
                              type="button"
                              onClick={() => selectVulnerability(vuln)}
                              className="flex-1 min-w-0 text-left py-2"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-sm text-white">{vuln.name}</span>
                                <div className="flex items-center gap-1.5">
                                  <span className="px-1.5 py-0.5 rounded text-xs border border-gray-600 text-gray-400">
                                    {vuln.category === 'NETWORK' ? 'Network' : 'App/API'}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded text-xs border" style={sev.badgeStyle(vuln.severity)}>
                                    {sev.label(vuln.severity)}
                                  </span>
                                </div>
                              </div>
                              <p className="text-xs text-gray-500 truncate">CVSS: {vuln.cvssScore ?? '-'} {vuln.cveId}</p>
                            </button>
                            {!finding && (
                              <button
                                type="button"
                                title={inBatch ? 'Remove from batch' : 'Add to batch'}
                                onClick={() => toggleBatchVuln(vuln)}
                                className={`shrink-0 p-1.5 rounded-lg transition-colors ${
                                  inBatch ? 'bg-emerald-500/20 text-emerald-400' : 'bg-gray-700/50 text-gray-400 hover:text-white'
                                }`}
                              >
                                {inBatch ? <CheckCircle className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Vulnerabilities queued for batch-add — each becomes a bare
                    finding on submit, filled in individually later via Edit */}
                {batchVulns.length > 0 && (
                  <div className="p-3 rounded-lg bg-gray-800/50 border border-gray-700 space-y-2">
                    <p className="text-xs text-gray-400">Selected for batch add ({batchVulns.length})</p>
                    <div className="flex flex-wrap gap-1.5">
                      {batchVulns.map((vuln) => (
                        <span
                          key={vuln.id}
                          className="flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-400"
                        >
                          {vuln.name}
                          <button type="button" onClick={() => toggleBatchVuln(vuln)} className="hover:text-white">
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Preview of the selected canonical vulnerability, before it
                    becomes a project-specific finding */}
                {batchVulns.length === 0 && selectedVuln && (
                  <div className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/20 space-y-3">
                    <div>
                      <p className="text-sm text-emerald-400 font-medium">{selectedVuln.name}</p>
                      <p className="text-xs text-gray-400 mt-1">{selectedVuln.description.substring(0, 200)}...</p>
                    </div>
                    <div className="grid grid-cols-3 gap-3 text-xs">
                      <div className="p-2 rounded bg-gray-800/50">
                        <span className="text-gray-500">Severity</span>
                        <p className="text-white">{sev.label(selectedVuln.severity)}</p>
                      </div>
                      <div className="p-2 rounded bg-gray-800/50">
                        <span className="text-gray-500">CVSS</span>
                        <p className="text-white">{selectedVuln.cvssScore ?? '-'}</p>
                      </div>
                      <div className="p-2 rounded bg-gray-800/50">
                        <span className="text-gray-500">CVE/CWE</span>
                        <p className="text-white">{selectedVuln.cveId || selectedVuln.cweId || '-'}</p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 pt-2">
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => setShowManual(true)}
                      title="Create a finding for a vulnerability that is not in the Vulnerability Database"
                      className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-sm"
                    >
                      Add Manually
                    </button>
                    {can('findings.file_import') && (
                      <>
                        <input ref={importInputRef} type="file" multiple accept=".csv,.xlsx" className="hidden" onChange={handleImportSelected} />
                        <button
                          type="button"
                          onClick={() => importInputRef.current?.click()}
                          title="Import findings for this project from a .csv or .xlsx file (project only; not added to the Vulnerability Database)"
                          className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm"
                        >
                          Import Project Findings
                        </button>
                        <ImportFormatInfo />
                      </>
                    )}
                  </div>
                  <div className="flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm"
                  >
                    Cancel
                  </button>
                  {batchVulns.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleBatchAdd}
                      disabled={batchSubmitting}
                      className="px-6 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm disabled:opacity-50"
                    >
                      {batchSubmitting ? 'Adding...' : `Add ${batchVulns.length} Finding${batchVulns.length > 1 ? 's' : ''}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={goToConfigure}
                      disabled={!selectedVuln}
                      className="px-6 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm disabled:opacity-50"
                    >
                      Continue
                    </button>
                  )}
                  </div>
                </div>
              </motion.div>
            )}

            {step === 'configure' && (
              <motion.div
                key="configure"
                variants={TRANSITION_VARIANTS.scaleFade}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={TRANSITION_TIMING}
                className="space-y-5"
              >

          {hasSteps && (
            <div role="status" className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm ${ready ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-amber-500/40 bg-amber-500/10 text-amber-300'}`}>
              <span className="flex items-center gap-2 font-semibold">{ready ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}{banner.title}</span>
              <span>{banner.help}</span>
            </div>
          )}

          {finding && (
            <div className="p-3 rounded-lg bg-gray-800/50 border border-gray-700">
              <p className="text-sm text-white font-medium">
                {finding.vulnerability.name}
                {finding.classification && <span className="ml-2 px-2 py-0.5 rounded-full text-xs border bg-cyan-500/10 text-cyan-400 border-cyan-500/20">{finding.classification}</span>}
              </p>
              <p className="text-xs text-gray-500">{finding.vulnerability.description.substring(0, 120)}...</p>
            </div>
          )}

          {selectedVuln && !finding && (
            <div className="flex items-center justify-between p-3 rounded-lg bg-gray-800/50 border border-gray-700">
              <div>
                <p className="text-sm text-white font-medium">{selectedVuln.name}</p>
                <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-xs border" style={sev.badgeStyle(selectedVuln.severity)}>
                  {sev.label(selectedVuln.severity)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setStep('search')}
                className="text-xs text-gray-400 hover:text-white underline"
              >
                Change vulnerability
              </button>
            </div>
          )}

          {/* Scan-imported (VA) findings take their evidence from the Nessus plugin output; steps/PoC are for PT findings.
              SCR projects (Fortify imports are VA findings there) keep steps and screenshots like Application projects. */}
          {hasSteps && (
            <div className="border border-gray-700 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium text-white">POC Steps</h3>
                <button
                  type="button"
                  onClick={addPocStep}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-400 text-xs hover:bg-emerald-600/30 transition-all"
                >
                  <Plus className="w-3 h-3" /> Add Step
                </button>
              </div>

              <p role="note" className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
                <span>Make sure no sensitive information is included in screenshots/steps (passwords, tokens, personal or customer data). Mask or crop it before adding.</span>
              </p>

              {pocSteps.length === 0 && (
                <p className="text-xs text-gray-500">No POC steps added yet.</p>
              )}

              <div className="space-y-2">
                {pocSteps.map((step, index) => (
                  <div key={step.id || index} className="flex gap-3 items-start p-3 rounded-lg bg-gray-800/50">
                    <span className="w-7 h-7 rounded bg-emerald-500/10 text-emerald-400 text-xs flex items-center justify-center font-medium shrink-0 mt-1">
                      {step.stepNo}
                    </span>
                    <div className="flex-1 space-y-2">
                      <textarea
                        rows={2}
                        value={step.description}
                        onChange={(e) => updatePocStep(index, 'description', e.target.value)}
                        placeholder="Describe this step..."
                        className="w-full px-3 py-2 rounded-lg bg-gray-900/50 border border-gray-700 text-sm text-white"
                      />
                      <div
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => dropImages(e, index)}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-gray-600 p-2 transition-colors hover:border-emerald-500/60"
                      >
                        <span className="text-xs text-gray-400">Drag screenshots here, or</span>
                        <label className="flex items-center gap-1 px-2 py-1 rounded bg-gray-700 text-xs text-gray-300 hover:bg-gray-600 transition-all cursor-pointer">
                          {uploadingStep === index ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <ImageIcon className="w-3 h-3" />
                          )}
                          {stepImages(step).length > 0 ? 'Add Screenshots' : 'Upload Screenshots'}
                          <input
                            type="file"
                            accept="image/*"
                            multiple
                            className="hidden"
                            disabled={uploadingStep !== null || stepImages(step).length >= MAX_POC_IMAGES}
                            onChange={(e) => {
                              const files = Array.from(e.target.files ?? []);
                              if (files.length > 0) uploadStepImages(index, files);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {stepImages(step).length > 0 && (
                          <span className="text-xs text-cyan-400">{stepImages(step).length} screenshot{stepImages(step).length === 1 ? '' : 's'} attached</span>
                        )}
                      </div>
                      {stepImages(step).length > 0 && (
                        <ol className="space-y-1" aria-label={`Screenshots of step ${step.stepNo}, in report order`}>
                          {stepImages(step).map((path, imageIndex, list) => (
                            <li key={path} className="flex items-center gap-2 text-xs text-gray-300 bg-gray-900/50 rounded px-2 py-1">
                              <span className="w-5 text-gray-500 tabular-nums">{imageIndex + 1}.</span>
                              <PocThumbnail findingId={finding?.id} path={path} preview={previews[path]} label={`screenshot ${imageIndex + 1} of step ${step.stepNo}`} />
                              <span className="flex-1 truncate" title={pocFileLabel(path)}>{pocFileLabel(path)}</span>
                              <button type="button" onClick={() => moveStepImage(index, imageIndex, -1)} disabled={imageIndex === 0} aria-label="Move up" className="px-1 text-gray-400 hover:text-white disabled:opacity-30">↑</button>
                              <button type="button" onClick={() => moveStepImage(index, imageIndex, 1)} disabled={imageIndex === list.length - 1} aria-label="Move down" className="px-1 text-gray-400 hover:text-white disabled:opacity-30">↓</button>
                              <button type="button" onClick={() => removeStepImage(index, imageIndex)} aria-label="Remove screenshot" className="px-1 text-gray-400 hover:text-red-400">✕</button>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => removePocStep(index)}
                      className="p-1.5 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-all mt-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => dropImages(e, null)}
                className="rounded-lg border border-dashed border-gray-700 px-3 py-5 text-center text-xs text-gray-400"
              >
                Drop screenshots here to start a new step
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="f-project-authentication-type" className="block text-xs text-gray-400 mb-1">Authentication Type</label>
              <input id="f-project-authentication-type"
                type="text"
                value={form.authenticationType}
                onChange={(e) => setForm({ ...form, authenticationType: e.target.value })}
                placeholder="e.g. Form-based, OAuth, JWT"
                className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white"
              />
            </div>
            <div>
              <label htmlFor="f-project-status" className="block text-xs text-gray-400 mb-1">Status</label>
              <select id="f-project-status"
                value={form.reportStatus}
                onChange={(e) => setForm({ ...form, reportStatus: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white"
              >
                <option value="Open">Open</option>
                <option value="Fixed">Fixed</option>
                <option value="Accepted Risk">Accepted Risk</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="f-project-affected-instances-one-per-line" className="block text-xs text-gray-400 mb-1">Affected Instances (one per line)</label>
            <textarea id="f-project-affected-instances-one-per-line"
              rows={3}
              value={form.affectedInstances}
              onChange={(e) => setForm({ ...form, affectedInstances: e.target.value })}
              placeholder="/api/v1/users&#10;https://example.com/login"
              className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white"
            />
          </div>

          {/* Used now and then, so folded away. Open when the finding already has something in it. */}
          <details open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)} className="rounded-lg border border-gray-700">
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-white">
              More details <span className="font-normal text-gray-400">(CVSS override, dependency{finding ? ', closure remarks' : ''})</span>
            </summary>
            <div className="space-y-5 px-4 pb-4">
          <div className="border border-gray-700 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-white">CVSS Override (optional)</h3>
              <button
                type="button"
                onClick={() => setShowCvssCalc(!showCvssCalc)}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-600/20 text-cyan-400 text-xs hover:bg-cyan-600/30 transition-all"
              >
                <ShieldAlert className="w-3 h-3" />
                {showCvssCalc ? 'Hide Calculator' : 'CVSS Calculator'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="f-project-cvss-score-override" className="block text-xs text-gray-400 mb-1">CVSS Score Override</label>
                <input id="f-project-cvss-score-override"
                  type="number"
                  step="0.1"
                  min="0"
                  max="10"
                  value={form.cvssScoreOverride}
                  onChange={(e) => setForm({ ...form, cvssScoreOverride: e.target.value })}
                  placeholder={selectedVuln?.cvssScore?.toString() || 'Default from DB'}
                  className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white"
                />
              </div>
              <div>
                <label htmlFor="f-project-cvss-vector-override" className="block text-xs text-gray-400 mb-1">CVSS Vector Override</label>
                <input id="f-project-cvss-vector-override"
                  type="text"
                  value={stripCvssPrefix(form.cvssVectorOverride)}
                  onChange={(e) => setForm({ ...form, cvssVectorOverride: e.target.value })}
                  placeholder={stripCvssPrefix(selectedVuln?.cvssVector) || 'Default from DB'}
                  className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white font-mono text-xs"
                />
              </div>
            </div>
            {showCvssCalc && (
              <CvssCalculator
                initialVector={form.cvssVectorOverride || selectedVuln?.cvssVector || ''}
                busy={applyingCvss}
                onApply={(score, vector) => applyCvss(score, vector)}
              />
            )}
          </div>

          <div>
            <label htmlFor="f-project-vulnerability-dependency" className="block text-xs text-gray-400 mb-1">Vulnerability Dependency</label>
            <input id="f-project-vulnerability-dependency"
              type="text"
              value={form.vulnerabilityDependency}
              onChange={(e) => setForm({ ...form, vulnerabilityDependency: e.target.value })}
              placeholder="e.g. Requires authentication bypass"
              className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white"
            />
          </div>

          {finding && (
            <div>
              <label className="block text-xs text-gray-400 mb-1">Closure Remarks <span className="text-gray-500">(printed in the report when the project is Compliant)</span></label>
              <textarea
                rows={2}
                value={form.closureRemarks}
                onChange={(e) => setForm({ ...form, closureRemarks: e.target.value })}
                placeholder="During revalidation this vulnerability was fixed hence marked as closed by default."
                className="w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 text-sm text-white"
              />
              <p className="mt-1 text-xs text-gray-500">Leave empty to use the default sentence shown above.</p>
            </div>
          )}

            </div>
          </details>

          <div className="sticky bottom-0 z-10 -mx-6 -mb-6 flex justify-end gap-3 border-t border-gray-700 bg-gray-900 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm disabled:opacity-50 flex items-center gap-2"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {submitting ? 'Saving...' : (finding ? 'Update Finding' : 'Add Finding')}
            </button>
          </div>
              </motion.div>
            )}
          </AnimatePresence>
        </form>
        </div>
      </motion.div>
      {importFiles.length > 0 && <ProjectFindingsImportDialog projectId={projectId} files={importFiles} onClose={() => setImportFiles([])} onImported={onSaved} />}
      {showManual && <ManualFindingModal projectId={projectId} onClose={() => setShowManual(false)} onSaved={onSaved} />}
    </div>,
    document.body
  );
}

// ---------------------------------------------------------------------------
// CVSS 3.1 Base Score Calculator
// ---------------------------------------------------------------------------

const CVSS_METRICS: { key: string; label: string; options: { v: string; l: string }[] }[] = [
  { key: 'AV', label: 'Attack Vector', options: [{ v: 'N', l: 'Network' }, { v: 'A', l: 'Adjacent' }, { v: 'L', l: 'Local' }, { v: 'P', l: 'Physical' }] },
  { key: 'AC', label: 'Attack Complexity', options: [{ v: 'L', l: 'Low' }, { v: 'H', l: 'High' }] },
  { key: 'PR', label: 'Privileges Required', options: [{ v: 'N', l: 'None' }, { v: 'L', l: 'Low' }, { v: 'H', l: 'High' }] },
  { key: 'UI', label: 'User Interaction', options: [{ v: 'N', l: 'None' }, { v: 'R', l: 'Required' }] },
  { key: 'S', label: 'Scope', options: [{ v: 'U', l: 'Unchanged' }, { v: 'C', l: 'Changed' }] },
  { key: 'C', label: 'Confidentiality', options: [{ v: 'N', l: 'None' }, { v: 'L', l: 'Low' }, { v: 'H', l: 'High' }] },
  { key: 'I', label: 'Integrity', options: [{ v: 'N', l: 'None' }, { v: 'L', l: 'Low' }, { v: 'H', l: 'High' }] },
  { key: 'A', label: 'Availability', options: [{ v: 'N', l: 'None' }, { v: 'L', l: 'Low' }, { v: 'H', l: 'High' }] },
];

const CVSS_WEIGHTS: Record<string, Record<string, number>> = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  PR_U: { N: 0.85, L: 0.62, H: 0.27 },
  PR_C: { N: 0.85, L: 0.68, H: 0.5 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
};

function cvssRoundup(x: number): number {
  const i = Math.round(x * 100000);
  if (i % 10000 === 0) return i / 100000;
  return (Math.floor(i / 10000) + 1) / 10;
}

function computeCvss31(m: Record<string, string>): number {
  const iscBase = (1 - CVSS_WEIGHTS.CIA[m.C]) * (1 - CVSS_WEIGHTS.CIA[m.I]) * (1 - CVSS_WEIGHTS.CIA[m.A]);
  const iss = 1 - iscBase;
  const impact = m.S === 'U'
    ? 6.42 * iss
    : 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15);
  const pr = CVSS_WEIGHTS[m.S === 'U' ? 'PR_U' : 'PR_C'][m.PR];
  const exploitability = 8.22 * CVSS_WEIGHTS.AV[m.AV] * CVSS_WEIGHTS.AC[m.AC] * pr * CVSS_WEIGHTS.UI[m.UI];
  if (impact <= 0) return 0;
  return m.S === 'U'
    ? cvssRoundup(Math.min(impact + exploitability, 10))
    : cvssRoundup(Math.min(1.08 * (impact + exploitability), 10));
}

function cvssSeverity(score: number): string {
  if (score >= 9.0) return 'Critical';
  if (score >= 7.0) return 'High';
  if (score >= 4.0) return 'Medium';
  if (score >= 0.1) return 'Low';
  return 'None';
}

function CvssCalculator({ initialVector, onApply, busy = false }: {
  initialVector: string;
  onApply: (score: number, vector: string) => void;
  busy?: boolean;
}) {
  const parseVector = (v: string): Record<string, string> => {
    const defaults: Record<string, string> = { AV: 'N', AC: 'L', PR: 'N', UI: 'N', S: 'U', C: 'H', I: 'H', A: 'H' };
    const parts = v.split('/');
    for (const part of parts) {
      const [key, val] = part.split(':');
      if (key in defaults && val) defaults[key] = val;
    }
    return defaults;
  };

  const [metrics, setMetrics] = useState<Record<string, string>>(() => parseVector(initialVector));

  const vector = `CVSS:3.1/AV:${metrics.AV}/AC:${metrics.AC}/PR:${metrics.PR}/UI:${metrics.UI}/S:${metrics.S}/C:${metrics.C}/I:${metrics.I}/A:${metrics.A}`;
  const score = computeCvss31(metrics);
  const severity = cvssSeverity(score);

  return (
    <div className="rounded-lg bg-gray-900/60 border border-cyan-500/20 p-4 space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {CVSS_METRICS.map((metric) => (
          <div key={metric.key}>
            <label className="block text-xs text-gray-400 mb-1">{metric.label}</label>
            <select
              value={metrics[metric.key]}
              onChange={(e) => setMetrics({ ...metrics, [metric.key]: e.target.value })}
              className="w-full px-2 py-1.5 rounded bg-gray-800 border border-gray-700 text-xs text-white"
            >
              {metric.options.map((opt) => (
                <option key={opt.v} value={opt.v}>{opt.l} ({opt.v})</option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-gray-700/50">
        <div className="flex items-center gap-3">
          <span className={`text-lg font-bold ${
            severity === 'Critical' ? 'text-red-400' :
            severity === 'High' ? 'text-orange-400' :
            severity === 'Medium' ? 'text-yellow-400' :
            severity === 'Low' ? 'text-blue-400' : 'text-gray-400'
          }`}>
            {score.toFixed(1)} {severity}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onApply(score, vector)}
          disabled={busy}
          className="px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-medium transition-all"
        >
          {busy ? 'Saving…' : 'Apply to Finding'}
        </button>
      </div>
      <p className="text-xs text-gray-500 font-mono break-all">{stripCvssPrefix(vector)}</p>
    </div>
  );
}

const MANUAL_EMPTY = {
  name: '', severity: 'Medium', cvssScore: '', cvssVector: '', description: '', impact: '', remediation: '',
  references: '', cveId: '', cweId: '', affectedInstances: '', testerNotes: '',
};

/**
 * Add Manually: a vulnerability that is not in the Vulnerability Database. It is always created in this project.
 * With "Sync Vuln DB" on (the default) a separate request is also sent through the existing approval flow; the
 * project finding is saved either way and is not affected by the decision.
 */
function ManualFindingModal({ projectId, onClose, onSaved }: { projectId: string; onClose: () => void; onSaved: () => void }) {
  const showToast = useToast();
  const sev = useSeverity();
  const [form, setForm] = useState(MANUAL_EMPTY);
  const [syncVulnDb, setSyncVulnDb] = useState(true);
  const [showCvssCalc, setShowCvssCalc] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const set = (key: keyof typeof MANUAL_EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const input = 'w-full px-3 py-2 rounded-lg bg-gray-800/50 border border-gray-700 focus:border-emerald-500 text-sm text-white';
  const label = 'block text-xs text-gray-400 mb-1';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrors([]);
    try {
      const res = await api.post('/findings/manual', {
        projectId,
        name: form.name,
        severity: form.severity,
        cvssScore: form.cvssScore === '' ? undefined : form.cvssScore,
        cvssVector: form.cvssVector || undefined,
        description: form.description,
        impact: form.impact,
        remediation: form.remediation,
        references: form.references,
        cveId: form.cveId || undefined,
        cweId: form.cweId || undefined,
        affectedInstances: form.affectedInstances.split('\n').filter((x) => x.trim()),
        testerNotes: form.testerNotes,
        syncVulnDb,
      });
      const sync = res.data.sync?.status;
      const note: Record<string, string> = {
        requested: ' A Vulnerability Database request was sent for approval.',
        already_pending: ' The Vulnerability Database already has a pending request for it.',
        not_permitted: ' Your role cannot send Vulnerability Database requests, so none was sent.',
        failed: ' The Vulnerability Database request could not be created; the finding is saved in this project.',
      };
      showToast(`Finding added to this project.${note[sync] ?? ''}`, sync === 'failed' ? 'error' : 'success');
      onSaved();
    } catch (error: any) {
      const msg = error.response?.data?.message;
      setErrors(Array.isArray(msg) ? msg : [msg || 'Failed to add the finding']);
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="manual-finding-title" className="bg-gray-900 rounded-2xl border border-gray-700 w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-6 border-b border-gray-700 sticky top-0 bg-gray-900 z-10">
          <h2 id="manual-finding-title" className="text-lg font-semibold text-white">Add Finding Manually</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 rounded-lg hover:bg-gray-800 text-gray-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label htmlFor="mf-name" className={label}>Vulnerability Name *</label>
            <input id="mf-name" required maxLength={300} value={form.name} onChange={set('name')} className={input} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="mf-severity" className={label}>Severity *</label>
              <select id="mf-severity" value={form.severity} onChange={set('severity')} className={input}>
                {Object.keys(severityColors).map((key) => <option key={key} value={key}>{sev.label(key)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="mf-score" className={label}>CVSS Score</label>
              <input id="mf-score" type="number" step="0.1" min="0" max="10" value={form.cvssScore} onChange={set('cvssScore')} className={input} />
            </div>
            <div>
              <label htmlFor="mf-vector" className={label}>CVSS Vector</label>
              <input id="mf-vector" value={form.cvssVector} onChange={set('cvssVector')} placeholder="CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N" className={`${input} font-mono text-xs`} />
            </div>
          </div>
          <div>
            <button
              type="button"
              onClick={() => setShowCvssCalc(!showCvssCalc)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-600/20 text-cyan-400 text-xs hover:bg-cyan-600/30 transition-all"
            >
              <ShieldAlert className="w-3 h-3" />
              {showCvssCalc ? 'Hide Calculator' : 'CVSS Calculator'}
            </button>
            {showCvssCalc && (
              <div className="mt-2">
                <CvssCalculator
                  initialVector={form.cvssVector}
                  onApply={(score, vector) => setForm((f) => ({ ...f, cvssScore: score.toString(), cvssVector: vector, severity: cvssSeverity(score) in severityColors ? cvssSeverity(score) : f.severity }))}
                />
              </div>
            )}
          </div>

          {([
            ['description', 'Description *', 'mf-description'],
            ['impact', 'Impact *', 'mf-impact'],
            ['remediation', 'Remediation *', 'mf-remediation'],
            ['references', 'Reference *', 'mf-references'],
          ] as const).map(([key, text, id]) => (
            <div key={key}>
              <label htmlFor={id} className={label}>{text}</label>
              <textarea id={id} required rows={key === 'references' ? 2 : 3} value={form[key]} onChange={set(key)} className={input} />
            </div>
          ))}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="mf-cve" className={label}>CVE ID (optional)</label>
              <input id="mf-cve" value={form.cveId} onChange={set('cveId')} placeholder="CVE-2024-12345" className={input} />
            </div>
            <div>
              <label htmlFor="mf-cwe" className={label}>CWE ID (optional)</label>
              <input id="mf-cwe" value={form.cweId} onChange={set('cweId')} placeholder="CWE-79" className={input} />
            </div>
          </div>

          <div>
            <label htmlFor="mf-affected" className={label}>Affected URLs / hosts (optional, one per line)</label>
            <textarea id="mf-affected" rows={2} value={form.affectedInstances} onChange={set('affectedInstances')} className={input} />
          </div>
          <div>
            <label htmlFor="mf-notes" className={label}>Tester notes (optional)</label>
            <textarea id="mf-notes" rows={2} value={form.testerNotes} onChange={set('testerNotes')} className={input} />
          </div>

          <div className="p-3 rounded-lg bg-gray-800/50 border border-gray-700">
            <div className="flex items-start gap-3">
              <div className="mt-0.5"><PillSwitch checked={syncVulnDb} onChange={setSyncVulnDb} labelledBy="mf-sync-label" /></div>
              <div>
                <span id="mf-sync-label" className="block text-sm text-white font-medium">Sync Vuln DB</span>
                <span className="block text-xs text-gray-400 mt-0.5">
                  {syncVulnDb
                    ? 'On: the finding is added to this project now, and a separate request to add the vulnerability to the Vulnerability Database is sent for approval. The finding stays usable whatever the decision.'
                    : 'Off: the finding exists only in this project. Nothing is sent to the Vulnerability Database.'}
                </span>
              </div>
            </div>
          </div>

          {errors.length > 0 && (
            <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-300 space-y-1">
              {errors.map((m, i) => <p key={i}>{m}</p>)}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm">Cancel</button>
            <button type="submit" disabled={submitting} className="px-6 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm disabled:opacity-50 flex items-center gap-2">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {submitting ? 'Saving...' : 'Add Finding'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function GeneratedReportsSection({ projectId, refreshKey, canDelete }: { projectId: string; refreshKey: any; canDelete: boolean }) {
  const [reports, setReports] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const confirmDialog = useConfirm();
  const showToast = useToast();

  const load = () => {
    api.get(`/reports/history/${projectId}`)
      .then((res) => setReports(res.data))
      .catch(() => setReports([]))
      .finally(() => setLoading(false));
  };

  useEffect(load, [projectId, refreshKey]);

  const handleDelete = async (report: any) => {
    const name = report.fileName || report.template?.name || 'Report';
    const ok = await confirmDialog({
      title: 'Delete report?',
      message: `Report "${name}" is being deleted`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/reports/${report.id}`);
      load();
    } catch (error: any) {
      showToast(error.response?.data?.message || 'Failed to delete report', 'error');
    }
  };

  if (loading || reports.length === 0) return null;

  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold text-white">Generated Reports ({reports.length})</h2>
      <div className="glass-card rounded-xl divide-y divide-gray-800">
        {reports.map((r) => (
          <div key={r.id} className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-3 min-w-0">
              <FileText className="w-4 h-4 text-blue-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm text-white truncate">{r.fileName || r.template?.name || 'Report'}</p>
                <p className="text-xs text-gray-500">
                  Generated {formatDateTime(r.createdAt)} by {r.generatedBy?.fullName || r.generatedBy?.username || 'unknown'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {r.docxUrl ? (
                <a
                  href={r.docxUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/20 text-xs font-medium transition-all"
                >
                  <Download className="w-3.5 h-3.5" /> Download
                </a>
              ) : (
                <span className="text-xs text-gray-600">Unavailable</span>
              )}
              {canDelete && reports.length > 1 && (
                <button
                  onClick={() => handleDelete(r)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-all"
                  title="Delete report"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
