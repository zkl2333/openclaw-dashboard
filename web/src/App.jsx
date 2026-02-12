import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Cable,
  Clock3,
  Cpu,
  Gauge,
  Network,
  RefreshCw,
  Save,
  Server,
  Settings2,
  TerminalSquare,
  Users,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

const API = {
  snapshot: '/api/snapshot',
  config: '/api/config',
};

const METHOD_KEYS = [
  'health',
  'status',
  'agents.list',
  'channels.status',
  'usage.status',
  'models.list',
  'cron.status',
  'cron.list',
  'node.list',
  'logs.tail',
];

function fmtTs(ts) {
  if (!ts) return '--';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return String(ts);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function ago(ts) {
  if (!ts) return '--';
  const value = Number(ts);
  const ms = Number.isFinite(value) ? value : new Date(ts).getTime();
  if (!Number.isFinite(ms)) return '--';
  const diff = Date.now() - ms;
  if (diff < 0) return '刚刚';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  return `${day} 天前`;
}

function pickNodes(snapshot) {
  const raw = snapshot?.data?.['node.list'];
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.nodes)) return raw.nodes;
  return [];
}

function pickChannelAccounts(snapshot) {
  const accounts = [];
  const source = snapshot?.data?.['channels.status']?.channelAccounts;
  if (!source || typeof source !== 'object') return accounts;
  Object.entries(source).forEach(([channel, list]) => {
    if (!Array.isArray(list)) return;
    list.forEach((item) => accounts.push({ channel, ...(item || {}) }));
  });
  return accounts;
}

function pickCronJobs(snapshot) {
  const listRaw = snapshot?.data?.['cron.list'];
  if (Array.isArray(listRaw)) return listRaw;
  if (Array.isArray(listRaw?.jobs)) return listRaw.jobs;
  if (Array.isArray(listRaw?.items)) return listRaw.items;

  const raw = snapshot?.data?.['cron.status'];
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.jobs)) return raw.jobs;
  if (Array.isArray(raw?.items)) return raw.items;
  if (raw && typeof raw === 'object') {
    const jobs = [];
    Object.entries(raw).forEach(([id, value]) => {
      if (value && typeof value === 'object' && ('schedule' in value || 'nextRunAt' in value || 'enabled' in value)) {
        jobs.push({ id, ...value });
      }
    });
    return jobs;
  }
  return [];
}

function pickLogs(snapshot) {
  const raw = snapshot?.data?.['logs.tail'];
  if (Array.isArray(raw)) return raw.map((line) => String(line));
  if (Array.isArray(raw?.lines)) return raw.lines.map((line) => String(line));
  if (typeof raw === 'string' && raw.trim()) return raw.split('\n');
  return [];
}

function pct(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function fmtDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value)) return '-';
  if (value <= 0) return '即将';
  const totalMin = Math.round(value / 60000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}天${hours > 0 ? `${hours}小时` : ''}`;
  if (hours > 0) return `${hours}小时${mins > 0 ? `${mins}分` : ''}`;
  return `${mins}分钟`;
}

function parseWindowDurationMs(label) {
  if (typeof label !== 'string') return null;
  const text = label.trim().toLowerCase();
  if (!text) return null;

  const token = text.match(/(\d+)\s*(d|day|days|h|hour|hours|m|min|mins|minute|minutes)\b/);
  if (token) {
    const value = Number(token[1]);
    const unit = token[2];
    if (!Number.isFinite(value) || value <= 0) return null;
    if (unit === 'd' || unit === 'day' || unit === 'days') return value * 24 * 60 * 60 * 1000;
    if (unit === 'h' || unit === 'hour' || unit === 'hours') return value * 60 * 60 * 1000;
    return value * 60 * 1000;
  }

  if (text.includes('monthly') || text.includes('month')) return 30 * 24 * 60 * 60 * 1000;
  if (text.includes('weekly') || text.includes('week')) return 7 * 24 * 60 * 60 * 1000;
  if (text.includes('daily') || text.includes('day')) return 24 * 60 * 60 * 1000;
  return null;
}

function parseProviderFromModel(modelId) {
  if (typeof modelId !== 'string') return '';
  const value = modelId.trim();
  if (!value) return '';
  const idx = value.indexOf('/');
  if (idx <= 0) return '';
  return value.slice(0, idx);
}

function compactWindowLabel(label) {
  if (typeof label !== 'string') return '-';
  const text = label.trim();
  if (!text) return '-';
  if (text.length <= 28) return text;
  return `${text.slice(0, 25)}...`;
}

function normalizeLocalProviderStatus(local) {
  const status = local?.oauthStatus;
  if (status === 'ok') return { level: 'ok', label: '认证有效' };
  if (status === 'expiring') return { level: 'warn', label: '认证即将过期' };
  if (status === 'static') return { level: 'ok', label: '已配置密钥' };
  if (status === 'expired' || status === 'revoked' || status === 'error') return { level: 'err', label: '认证异常' };
  if (status === 'missing') return { level: 'err', label: '未配置认证' };
  if (local?.configured) return { level: 'ok', label: '已配置' };
  return { level: 'warn', label: '仅模型声明' };
}

function normalizeUsageStatus(provider, windows, peakPercent) {
  if (provider?.error) return { level: 'err', label: '探测异常' };
  if (!Array.isArray(windows) || windows.length === 0) return { level: 'warn', label: '未上报' };
  if (peakPercent !== null && peakPercent >= 95) return { level: 'warn', label: '额度紧张' };
  return { level: 'ok', label: '正常' };
}

function levelPriority(level) {
  if (level === 'unknown') return 0;
  if (level === 'err') return 3;
  if (level === 'warn') return 2;
  return 1;
}

function mergeProviderNote(base, extra) {
  if (!base) return extra || null;
  if (!extra) return base;
  return `${base} · ${extra}`;
}

function pickProviders(snapshot) {
  const usageSource = snapshot?.data?.['usage.status'];
  const usageList = Array.isArray(usageSource?.providers) ? usageSource.providers : [];
  const usageUpdatedAt = Number.isFinite(Number(usageSource?.updatedAt)) ? Number(usageSource.updatedAt) : Date.now();
  const catalogSource = snapshot?.data?.['models.list'];
  const catalogList = Array.isArray(catalogSource?.models) ? catalogSource.models : Array.isArray(catalogSource) ? catalogSource : [];
  const localSource = snapshot?.data?.['models.auth'];
  const localList = Array.isArray(localSource?.providers) ? localSource.providers : [];
  const merged = new Map();

  usageList.forEach((provider, index) => {
    const providerId = provider?.provider || provider?.displayName || `provider-${index + 1}`;
    const windows = Array.isArray(provider?.windows) ? provider.windows : [];
    const parsedWindows = windows
      .map((item) => ({
        label: typeof item?.label === 'string' ? item.label : '-',
        usedPercent: pct(item?.usedPercent),
        resetAt: Number.isFinite(Number(item?.resetAt)) ? Number(item.resetAt) : null,
      }))
      .filter((item) => item.usedPercent !== null);
    const topWindows =
      providerId === 'google-antigravity'
        ? parsedWindows
            .filter((item) => item.label !== 'Credits')
            .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true }))
            .slice(0, 8)
        : parsedWindows.sort((a, b) => (b.usedPercent ?? -1) - (a.usedPercent ?? -1)).slice(0, 4);
    const peakWindow = windows.reduce((best, item) => {
      const value = pct(item?.usedPercent);
      if (value === null) return best;
      if (!best) return { percent: value, window: item };

      if (value > best.percent) return { percent: value, window: item };
      if (value < best.percent) return best;

      const bestReset = Number(best.window?.resetAt);
      const currentReset = Number(item?.resetAt);
      if (Number.isFinite(currentReset) && (!Number.isFinite(bestReset) || currentReset > bestReset)) {
        return { percent: value, window: item };
      }
      return best;
    }, null);

    const peakPercent = peakWindow?.percent ?? null;
    const resetAtValue = Number(peakWindow?.window?.resetAt);
    const nextResetAt = Number.isFinite(resetAtValue) ? resetAtValue : null;
    const resetWindowLabel = typeof peakWindow?.window?.label === 'string' ? peakWindow.window.label : null;
    const resetWindowDurationMs = parseWindowDurationMs(resetWindowLabel);
    const rawResetInMs = Number.isFinite(nextResetAt) ? Math.max(0, nextResetAt - usageUpdatedAt) : null;
    const hasModelWindows = topWindows.some((item) => /[a-z0-9]-[a-z0-9]/i.test(item.label) || item.label.includes('/'));
    const isMultiModelQuota = providerId === 'google-antigravity' && hasModelWindows;
    const likelyRollingWindow =
      providerId === 'google-antigravity' && rawResetInMs !== null && rawResetInMs >= 3 * 60 * 60 * 1000 && rawResetInMs <= 8 * 60 * 60 * 1000;
    const resetInMs = likelyRollingWindow || isMultiModelQuota ? null : rawResetInMs;
    const resetProgressPercent =
      resetInMs !== null &&
      Number.isFinite(resetWindowDurationMs) &&
      resetWindowDurationMs > 0 &&
      resetInMs <= resetWindowDurationMs * 1.2
        ? Math.max(0, Math.min(100, Math.round(((resetWindowDurationMs - resetInMs) / resetWindowDurationMs) * 100)))
        : null;
    const resetHint = isMultiModelQuota ? '按模型配额分别计算（不做总重置）' : likelyRollingWindow ? '滚动窗口（近 5 小时）' : null;
    const resetCycleLabel = Number.isFinite(resetWindowDurationMs) ? resetWindowLabel : null;
    const usageState = normalizeUsageStatus(provider, windows, peakPercent);

    merged.set(providerId, {
      id: providerId,
      name: provider?.displayName || provider?.provider || '未知供应商',
      providerId,
      status: usageState.label,
      level: usageState.level,
      usageStatus: usageState.label,
      usageLevel: usageState.level,
      authStatus: '未发现本地认证',
      authLevel: 'unknown',
      peakPercent: peakPercent >= 0 ? peakPercent : null,
      nextResetAt,
      resetInMs,
      resetProgressPercent,
      resetCycleLabel,
      resetHint,
      topWindows,
      windowsCount: windows.length,
      plan: provider?.plan || null,
      error: provider?.error || null,
      note: null,
      source: 'usage',
      authExpiresAt: null,
    });
  });

  localList.forEach((local, index) => {
    const providerId = local?.provider || `local-${index + 1}`;
    const existing = merged.get(providerId);
    const localState = normalizeLocalProviderStatus(local);
    const credentialNote =
      Number.isFinite(local?.profileCount) && Number(local.profileCount) > 0 ? `凭证 ${Number(local.profileCount)} 个` : null;
    const sourceNote = local?.source && local.source !== 'models' ? String(local.source) : null;
    const note = mergeProviderNote(credentialNote, sourceNote);

    if (!existing) {
      merged.set(providerId, {
        id: providerId,
        name: providerId,
        providerId,
        status: localState.label,
        level: localState.level,
        usageStatus: '无配额数据',
        usageLevel: 'unknown',
        authStatus: localState.label,
        authLevel: localState.level,
        peakPercent: null,
        nextResetAt: null,
        resetInMs: null,
        resetProgressPercent: null,
        resetCycleLabel: null,
        resetHint: null,
        topWindows: [],
        windowsCount: 0,
        plan: null,
        error: null,
        note,
        source: 'models',
        authExpiresAt: Number.isFinite(Number(local?.expiresAt)) ? Number(local.expiresAt) : null,
      });
      return;
    }

    existing.note = mergeProviderNote(existing.note, note);
    existing.authExpiresAt = Number.isFinite(Number(local?.expiresAt)) ? Number(local.expiresAt) : existing.authExpiresAt;
    existing.authStatus = localState.label;
    existing.authLevel = localState.level;
    existing.source = 'both';

    const usagePriority = levelPriority(existing.usageLevel);
    const authPriority = levelPriority(existing.authLevel);
    if (authPriority >= usagePriority) {
      existing.status = existing.authStatus;
      existing.level = existing.authLevel;
    } else {
      existing.status = existing.usageStatus;
      existing.level = existing.usageLevel;
    }
  });

  const catalogProviderCount = new Map();
  catalogList.forEach((model) => {
    const providerRaw = typeof model?.provider === 'string' ? model.provider : parseProviderFromModel(model?.id);
    const providerId = String(providerRaw || '').trim();
    if (!providerId) return;
    catalogProviderCount.set(providerId, (catalogProviderCount.get(providerId) || 0) + 1);
  });

  catalogProviderCount.forEach((count, providerId) => {
    const catalogNote = `模型目录 ${count} 个模型`;
    const existing = merged.get(providerId);
    if (!existing) {
      merged.set(providerId, {
        id: providerId,
        name: providerId,
        providerId,
        status: '待配置',
        level: 'warn',
        usageStatus: '无配额数据',
        usageLevel: 'unknown',
        authStatus: '未配置认证',
        authLevel: 'warn',
        peakPercent: null,
        nextResetAt: null,
        resetInMs: null,
        resetProgressPercent: null,
        resetCycleLabel: null,
        resetHint: null,
        topWindows: [],
        windowsCount: 0,
        plan: null,
        error: null,
        note: catalogNote,
        source: 'catalog',
        authExpiresAt: null,
      });
      return;
    }

    existing.note = mergeProviderNote(existing.note, catalogNote);
    if (existing.source !== 'both') {
      existing.source = existing.source === 'usage' ? 'usage+catalog' : existing.source === 'models' ? 'models+catalog' : existing.source;
    }
  });

  const defaultProvider = parseProviderFromModel(localSource?.resolvedDefault || localSource?.defaultModel);
  if (defaultProvider && merged.has(defaultProvider)) {
    const item = merged.get(defaultProvider);
    item.note = mergeProviderNote('默认模型提供方', item.note);
  }

  return [...merged.values()].sort((a, b) => {
    const rank = { err: 0, warn: 1, ok: 2 };
    const diff = (rank[a.level] ?? 9) - (rank[b.level] ?? 9);
    if (diff !== 0) return diff;
    return String(a.providerId).localeCompare(String(b.providerId));
  });
}

function pickAgentSummary(snapshot) {
  const status = snapshot?.data?.status;
  const listPayload = snapshot?.data?.['agents.list'];
  const merged = new Map();

  const upsert = (id, patch) => {
    if (!id) return;
    const prev = merged.get(id) || { id };
    merged.set(id, { ...prev, ...patch });
  };

  if (Array.isArray(listPayload?.agents)) {
    listPayload.agents.forEach((agent) => {
      upsert(agent?.id, {
        id: agent?.id,
        name: agent?.name || agent?.id,
      });
    });
  } else if (Array.isArray(listPayload)) {
    listPayload.forEach((agent) => {
      upsert(agent?.id || agent?.agentId, {
        id: agent?.id || agent?.agentId,
        name: agent?.name || agent?.id || agent?.agentId,
      });
    });
  }

  if (Array.isArray(status?.heartbeat?.agents)) {
    status.heartbeat.agents.forEach((item) => {
      upsert(item?.agentId, {
        id: item?.agentId,
        enabled: item?.enabled !== false,
        schedule: item?.every || '-',
      });
    });
  }

  if (Array.isArray(status?.sessions?.byAgent)) {
    status.sessions.byAgent.forEach((item) => {
      const recent = Array.isArray(item?.recent) ? item.recent[0] : null;
      upsert(item?.agentId, {
        id: item?.agentId,
        sessionsCount: Number.isFinite(Number(item?.count)) ? Number(item.count) : 0,
        lastActiveAt: recent?.updatedAt || null,
        model: recent?.model || null,
        usagePercent: pct(recent?.percentUsed),
      });
    });
  }

  if (Array.isArray(status?.sessions?.recent)) {
    status.sessions.recent.forEach((item) => {
      const id = item?.agentId;
      const prev = merged.get(id);
      if (!prev || !prev.lastActiveAt) {
        upsert(id, {
          id,
          lastActiveAt: item?.updatedAt || null,
          model: item?.model || null,
          usagePercent: pct(item?.percentUsed),
        });
      }
    });
  }

  const defaultAgentId = listPayload?.defaultId || status?.heartbeat?.defaultAgentId || null;
  const agents = [...merged.values()]
    .map((agent) => ({
      ...agent,
      name: agent.name || agent.id,
    }))
    .sort((a, b) => {
      if (a.id === defaultAgentId) return -1;
      if (b.id === defaultAgentId) return 1;
      return String(a.id).localeCompare(String(b.id));
    });

  return { defaultAgentId, agents };
}

function providerVariant(level) {
  if (level === 'ok') return 'success';
  if (level === 'warn') return 'warning';
  if (level === 'err') return 'destructive';
  return 'secondary';
}

function agentState(agent) {
  if (agent?.enabled === false) return { level: 'warn', label: '停用' };
  const last = Number(agent?.lastActiveAt);
  if (Number.isFinite(last)) {
    const idleMs = Date.now() - last;
    if (idleMs <= 15 * 60 * 1000) return { level: 'ok', label: '活跃' };
    return { level: 'warn', label: '空闲' };
  }
  return { level: 'err', label: '无活动' };
}

function levelVariant(level) {
  if (level === 'ok') return 'success';
  if (level === 'warn') return 'warning';
  if (level === 'err') return 'destructive';
  return 'secondary';
}

function stateLabel(state) {
  if (state === 'ready' || state === 'connected') return '已连接';
  if (state === 'connecting') return '连接中';
  if (state === 'disconnected') return '未连接';
  return '异常';
}

function stateLevel(state) {
  if (state === 'ready' || state === 'connected') return 'ok';
  if (state === 'connecting') return 'warn';
  return 'err';
}

function EmptyBlock({ children }) {
  return <div className="rounded-lg border border-dashed border-border bg-white/80 px-4 py-6 text-sm text-muted-foreground">{children}</div>;
}

function MetricCard({ icon: Icon, title, value, subtitle, level = 'neutral' }) {
  const tones = {
    ok: 'from-emerald-100/90 to-emerald-50/70',
    warn: 'from-amber-100/90 to-amber-50/80',
    err: 'from-rose-100/90 to-rose-50/80',
    neutral: 'from-white/90 to-blue-50/70',
  };

  return (
    <Card className={`metric-card border-white/70 bg-gradient-to-br ${tones[level] || tones.neutral} animate-fade-up`}>
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
          <p className="mt-2 text-2xl font-black leading-none text-slate-900">{value}</p>
          <p className="mt-2 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className="rounded-xl bg-white/80 p-2 text-slate-700 shadow-sm">
          <Icon size={18} />
        </div>
      </CardContent>
    </Card>
  );
}

export default function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshMs, setRefreshMs] = useState(5000);
  const [showUnconfiguredProviders, setShowUnconfiguredProviders] = useState(false);

  const [gatewayUrlInput, setGatewayUrlInput] = useState('');
  const [gatewayTokenInput, setGatewayTokenInput] = useState('');
  const [gatewayPasswordInput, setGatewayPasswordInput] = useState('');
  const [forceDeviceAuthInput, setForceDeviceAuthInput] = useState(false);
  const [clearTokenInput, setClearTokenInput] = useState(false);
  const [clearPasswordInput, setClearPasswordInput] = useState(false);
  const [saveStatus, setSaveStatus] = useState('未保存');
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);

  const nodes = useMemo(() => pickNodes(snapshot), [snapshot]);
  const channels = useMemo(() => pickChannelAccounts(snapshot), [snapshot]);
  const cronJobs = useMemo(() => pickCronJobs(snapshot), [snapshot]);
  const logs = useMemo(() => pickLogs(snapshot), [snapshot]);
  const providers = useMemo(() => pickProviders(snapshot), [snapshot]);
  const unconfiguredProviders = useMemo(
    () => providers.filter((provider) => provider.authStatus === '未配置认证'),
    [providers]
  );
  const visibleProviders = useMemo(
    () => (showUnconfiguredProviders ? providers : providers.filter((provider) => provider.authStatus !== '未配置认证')),
    [providers, showUnconfiguredProviders]
  );
  const agentSummary = useMemo(() => pickAgentSummary(snapshot), [snapshot]);
  const agents = agentSummary.agents;

  const errors = useMemo(() => Object.entries(snapshot?.errors || {}), [snapshot]);

  const methodStats = useMemo(() => {
    let ok = 0;
    METHOD_KEYS.forEach((key) => {
      if (!snapshot?.errors?.[key]) ok += 1;
    });
    return { ok, total: METHOD_KEYS.length };
  }, [snapshot]);

  const connectionState = snapshot?.connection?.state || 'disconnected';
  const connectionLevel = stateLevel(connectionState);
  const connectedNodes = nodes.filter((node) => node?.connected === true).length;
  const connectedChannels = channels.filter((item) => item?.connected === true).length;
  const enabledJobs = cronJobs.filter((job) => job?.enabled !== false).length;
  const healthyProviders = providers.filter((provider) => provider.level !== 'err').length;
  const activeAgents = agents.filter((agent) => agentState(agent).level === 'ok').length;

  const healthStatus = snapshot?.data?.health?.status || snapshot?.data?.status?.status || '--';
  const gatewayVersion = snapshot?.data?.status?.server?.version || snapshot?.data?.status?.version || '--';

  const methodRate = methodStats.total > 0 ? Math.round((methodStats.ok / methodStats.total) * 100) : 0;
  const methodLevel = methodRate >= 85 ? 'ok' : methodRate >= 60 ? 'warn' : 'err';

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(() => {
      fetchSnapshot(false);
    }, refreshMs);
    return () => clearInterval(timer);
  }, [autoRefresh, refreshMs]);

  useEffect(() => {
    bootstrap();
  }, []);

  async function bootstrap() {
    setLoading(true);
    await Promise.all([fetchConfig(), fetchSnapshot(false)]);
    setLoading(false);
  }

  async function fetchSnapshot(showError = true) {
    try {
      setRefreshing(true);
      const res = await fetch(API.snapshot, { cache: 'no-store' });
      if (!res.ok) throw new Error(`snapshot 请求失败: HTTP ${res.status}`);
      const data = await res.json();
      setSnapshot(data);
    } catch (err) {
      if (showError) {
        setSaveError(true);
        setSaveStatus(err.message || '快照读取失败');
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function fetchConfig() {
    try {
      const res = await fetch(API.config, { cache: 'no-store' });
      if (!res.ok) throw new Error(`config 请求失败: HTTP ${res.status}`);
      const cfg = await res.json();
      setConfig(cfg);
      setGatewayUrlInput(cfg?.gatewayUrl || '');
      setForceDeviceAuthInput(Boolean(cfg?.forceDeviceAuth));
      setGatewayTokenInput('');
      setGatewayPasswordInput('');
      setClearTokenInput(false);
      setClearPasswordInput(false);
    } catch (err) {
      setSaveError(true);
      setSaveStatus(err.message || '配置读取失败');
    }
  }

  async function saveConfig() {
    setSaving(true);
    setSaveError(false);
    setSaveStatus('保存中...');

    const payload = {
      gatewayUrl: gatewayUrlInput.trim(),
      forceDeviceAuth: forceDeviceAuthInput,
    };

    if (gatewayTokenInput.trim() || clearTokenInput) {
      payload.gatewayToken = clearTokenInput ? '' : gatewayTokenInput.trim();
    }

    if (gatewayPasswordInput || clearPasswordInput) {
      payload.gatewayPassword = clearPasswordInput ? '' : gatewayPasswordInput;
    }

    try {
      const res = await fetch(API.config, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `保存失败: HTTP ${res.status}`);

      setConfig(data);
      setGatewayTokenInput('');
      setGatewayPasswordInput('');
      setClearTokenInput(false);
      setClearPasswordInput(false);
      setSaveStatus('已保存，网关正在重连');
      setSaveError(false);
      await fetchSnapshot(false);
    } catch (err) {
      setSaveError(true);
      setSaveStatus(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  }

  const connVariant = levelVariant(connectionLevel);

  return (
    <div className="dashboard-bg min-h-screen">
      <main className="mx-auto max-w-[1360px] space-y-4 p-4 md:p-6">
        <Card className="border-none bg-gradient-to-r from-blue-600/95 via-indigo-500/90 to-teal-500/90 text-white shadow-xl">
          <CardHeader className="space-y-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <CardTitle className="text-2xl font-black tracking-tight md:text-3xl">OpenClaw 指挥仪表盘</CardTitle>
                <CardDescription className="mt-1 text-white/90">
                  信息浓缩在一屏：连接、供应商、Agent、通道、节点、任务、日志
                </CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={connVariant} className="border-white/20 bg-white/15 text-white">
                  <Cable className="mr-1.5 h-3.5 w-3.5" /> {stateLabel(connectionState)}
                </Badge>
                <Button variant="secondary" size="sm" onClick={() => fetchSnapshot()} disabled={refreshing}>
                  <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> 立即刷新
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <div className="text-xs text-white/90">
                最近更新：{fmtTs(snapshot?.timestamp)} · 网关：{snapshot?.gatewayUrl || '--'}
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span>自动刷新</span>
                <Switch checked={autoRefresh} onCheckedChange={setAutoRefresh} />
                <select
                  className="rounded-md border border-white/30 bg-white/15 px-2 py-1 text-white outline-none"
                  value={refreshMs}
                  onChange={(event) => setRefreshMs(Number(event.target.value))}
                >
                  <option value={3000}>3 秒</option>
                  <option value={5000}>5 秒</option>
                  <option value={10000}>10 秒</option>
                  <option value={30000}>30 秒</option>
                </select>
              </div>
            </div>
          </CardHeader>
        </Card>

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <MetricCard
            icon={Network}
            title="网关连接"
            value={stateLabel(connectionState)}
            subtitle={`握手时间：${fmtTs(snapshot?.connection?.lastHelloAt)}`}
            level={connectionLevel}
          />
          <MetricCard
            icon={Gauge}
            title="方法成功率"
            value={`${methodRate}%`}
            subtitle={`${methodStats.ok}/${methodStats.total} 方法成功`}
            level={methodLevel}
          />
          <MetricCard
            icon={Cpu}
            title="在线节点"
            value={`${connectedNodes}/${nodes.length}`}
            subtitle="在线 / 总节点"
            level={connectedNodes > 0 ? 'ok' : nodes.length > 0 ? 'warn' : 'err'}
          />
          <MetricCard
            icon={Bot}
            title="在线通道"
            value={`${connectedChannels}/${channels.length}`}
            subtitle="在线 / 总账号"
            level={connectedChannels > 0 ? 'ok' : channels.length > 0 ? 'warn' : 'err'}
          />
          <MetricCard
            icon={Clock3}
            title="定时任务"
            value={String(cronJobs.length)}
            subtitle={`启用 ${enabledJobs} 个`}
            level={enabledJobs > 0 ? 'ok' : cronJobs.length > 0 ? 'warn' : 'neutral'}
          />
          <MetricCard
            icon={Bot}
            title="AI 供应商"
            value={`${healthyProviders}/${providers.length}`}
            subtitle={providers.length ? '可用 / 总供应商' : '等待 usage.status'}
            level={providers.length === 0 ? 'warn' : healthyProviders === providers.length ? 'ok' : 'warn'}
          />
          <MetricCard
            icon={Users}
            title="Agent 状态"
            value={`${activeAgents}/${agents.length}`}
            subtitle={agents.length ? '活跃 / 总 Agent' : '等待 agents.list'}
            level={agents.length === 0 ? 'warn' : activeAgents > 0 ? 'ok' : 'warn'}
          />
          <MetricCard
            icon={AlertTriangle}
            title="当前错误"
            value={String(errors.length)}
            subtitle={errors.length ? '需关注下方错误区' : '系统稳定'}
            level={errors.length === 0 ? 'ok' : errors.length < 3 ? 'warn' : 'err'}
          />
        </section>

        <section className="grid grid-cols-1 gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Bot className="h-4 w-4" /> AI 供应商状态
              </CardTitle>
              <CardDescription>来自 `usage.status` + `models.list` + 本地 `models status`，展示配额与认证状态</CardDescription>
            </CardHeader>
            <CardContent>
              {providers.length === 0 ? (
                <EmptyBlock>暂无 AI 供应商状态（请确认 `usage.status` 或本地 `openclaw models status` 可用）</EmptyBlock>
              ) : (
                <div className="space-y-3">
                  {unconfiguredProviders.length > 0 ? (
                    <div className="flex items-center justify-between rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                      <span>
                        已显示 {visibleProviders.length}/{providers.length} 个供应商
                      </span>
                      <Button variant="outline" size="sm" onClick={() => setShowUnconfiguredProviders((prev) => !prev)}>
                        {showUnconfiguredProviders ? '收起未配置认证' : '展开未配置认证'}（{unconfiguredProviders.length}）
                      </Button>
                    </div>
                  ) : null}

                  <Table className="table-fixed">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[170px]">供应商</TableHead>
                        <TableHead className="w-[130px]">认证状态</TableHead>
                        <TableHead className="w-[280px]">配额状态 / 重置窗口</TableHead>
                        <TableHead>备注</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleProviders.map((provider) => {
                        const hasAntigravityWindows = provider.providerId === 'google-antigravity' && provider.topWindows?.length > 0;
                        const hasUsageDetail = provider.peakPercent !== null || hasAntigravityWindows;
                        const hasResetDetail =
                          provider.resetInMs !== null || provider.resetProgressPercent !== null || Boolean(provider.resetHint) || Boolean(provider.resetCycleLabel);
                        const compactNoQuota = provider.usageStatus === '无配额数据' && !hasUsageDetail && !hasResetDetail;

                        return (
                        <TableRow key={provider.id}>
                          <TableCell>
                            <div className="font-medium">{provider.name}</div>
                            <div className="text-xs text-muted-foreground">{provider.providerId}</div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={providerVariant(provider.authLevel)}>{provider.authStatus}</Badge>
                          </TableCell>
                          <TableCell>
                            {compactNoQuota ? (
                              <div className="rounded-md border border-border/70 bg-muted/20 px-2 py-1.5">
                                <span className="text-xs text-muted-foreground">无配额数据</span>
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <div className="rounded-md border border-emerald-100 bg-emerald-50/50 p-2">
                                  <div className="mb-1 flex items-center justify-between gap-2">
                                    <span className="text-[11px] text-muted-foreground">配额</span>
                                    <Badge variant={providerVariant(provider.usageLevel)}>{provider.usageStatus}</Badge>
                                  </div>
                                  <div className="text-xs text-muted-foreground">{provider.peakPercent === null ? '-' : `峰值 ${provider.peakPercent}%`}</div>
                                  {provider.peakPercent !== null ? (
                                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                                      <div
                                        className={`h-full rounded-full ${
                                          provider.peakPercent >= 95
                                            ? 'bg-rose-500'
                                            : provider.peakPercent >= 80
                                              ? 'bg-amber-500'
                                              : 'bg-emerald-500'
                                        }`}
                                        style={{ width: `${provider.peakPercent}%` }}
                                      />
                                    </div>
                                  ) : null}
                                  {hasAntigravityWindows ? (
                                    <div className="mt-2 space-y-1">
                                      {provider.topWindows.map((item, idx) => (
                                        <div key={`${provider.id}-window-${idx}`}>
                                          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                            <span className="truncate" title={item.label}>
                                              {compactWindowLabel(item.label)}
                                            </span>
                                            <span>{item.usedPercent}%</span>
                                          </div>
                                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200">
                                            <div className="h-full rounded-full bg-emerald-500" style={{ width: `${item.usedPercent}%` }} />
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  ) : null}
                                </div>

                                <div className="rounded-md border border-sky-100 bg-sky-50/50 p-2">
                                  <div className="mb-1 text-[11px] text-muted-foreground">重置</div>
                                  <div className="text-sm">{provider.resetInMs === null ? provider.resetHint || '-' : `约 ${fmtDuration(provider.resetInMs)} 后`}</div>
                                  {provider.resetInMs !== null ? <div className="text-xs text-muted-foreground">{fmtTs(provider.nextResetAt)}</div> : null}
                                  {provider.resetProgressPercent !== null ? (
                                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                                      <div className="h-full rounded-full bg-sky-500" style={{ width: `${provider.resetProgressPercent}%` }} />
                                    </div>
                                  ) : null}
                                  {provider.resetCycleLabel ? <div className="mt-1 text-[11px] text-muted-foreground">周期：{provider.resetCycleLabel}</div> : null}
                                  </div>
                                </div>
                            )}
                          </TableCell>
                          <TableCell className="max-w-[340px] break-all text-sm" title={provider.error || provider.note || provider.plan || ''}>
                            {provider.error || provider.note || provider.plan || '-'}
                          </TableCell>
                        </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="h-4 w-4" /> Agent 状态
              </CardTitle>
              <CardDescription>来自 `agents.list` + `status`（心跳/会话）</CardDescription>
            </CardHeader>
            <CardContent>
              {agents.length === 0 ? (
                <EmptyBlock>暂无 Agent 数据（请确认 `agents.list` 可用）</EmptyBlock>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agent</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>默认</TableHead>
                      <TableHead>调度</TableHead>
                      <TableHead>最近活跃</TableHead>
                      <TableHead>会话</TableHead>
                      <TableHead>模型</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {agents.map((agent) => {
                      const state = agentState(agent);
                      return (
                        <TableRow key={agent.id}>
                          <TableCell className="font-medium">{agent.name || agent.id}</TableCell>
                          <TableCell>
                            <Badge variant={providerVariant(state.level)}>{state.label}</Badge>
                          </TableCell>
                          <TableCell>
                            {agent.id === agentSummary.defaultAgentId ? <Badge variant="secondary">默认</Badge> : '-'}
                          </TableCell>
                          <TableCell>{agent.schedule || '-'}</TableCell>
                          <TableCell>{agent.lastActiveAt ? ago(agent.lastActiveAt) : '-'}</TableCell>
                          <TableCell>{Number.isFinite(agent.sessionsCount) ? agent.sessionsCount : '-'}</TableCell>
                          <TableCell className="max-w-[220px] truncate" title={agent.model || ''}>
                            {agent.model || '-'}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </section>

        <section className="grid grid-cols-1 gap-4 xl:grid-cols-[1.15fr,0.85fr]">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Server className="h-4 w-4" /> 通道账号状态
              </CardTitle>
              <CardDescription>来自 `channels.status`，按账号展示连接健康</CardDescription>
            </CardHeader>
            <CardContent>
              {channels.length === 0 ? (
                <EmptyBlock>暂无通道账号数据</EmptyBlock>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>通道</TableHead>
                      <TableHead>账号</TableHead>
                      <TableHead>连接</TableHead>
                      <TableHead>运行</TableHead>
                      <TableHead>最近入站</TableHead>
                      <TableHead>最近错误</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {channels.map((item, index) => {
                      const connected = item.connected === true;
                      const running = item.running === true;
                      const connectedVariant = connected ? 'success' : item.connected === false ? 'destructive' : 'warning';
                      const runningVariant = running ? 'success' : item.running === false ? 'secondary' : 'warning';
                      return (
                        <TableRow key={`${item.channel || 'ch'}-${item.accountId || 'default'}-${index}`}>
                          <TableCell>{item.channel || '-'}</TableCell>
                          <TableCell>{item.name || item.accountId || 'default'}</TableCell>
                          <TableCell>
                            <Badge variant={connectedVariant}>{connected ? '已连接' : item.connected === false ? '未连接' : '未知'}</Badge>
                          </TableCell>
                          <TableCell>
                            <Badge variant={runningVariant}>{running ? '运行中' : item.running === false ? '已停止' : '未知'}</Badge>
                          </TableCell>
                          <TableCell>{item.lastInboundAt ? ago(item.lastInboundAt) : '-'}</TableCell>
                          <TableCell className="max-w-[260px] truncate" title={item.lastError || ''}>
                            {item.lastError || '-'}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <TerminalSquare className="h-4 w-4" /> 节点状态
              </CardTitle>
              <CardDescription>来自 `node.list`，关注在线、版本、IP</CardDescription>
            </CardHeader>
            <CardContent>
              {nodes.length === 0 ? (
                <EmptyBlock>暂无节点数据</EmptyBlock>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>节点</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>平台</TableHead>
                      <TableHead>版本</TableHead>
                      <TableHead>IP</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {nodes.map((node, index) => (
                      <TableRow key={`${node.nodeId || 'node'}-${index}`}>
                        <TableCell>{node.displayName || node.nodeId || '-'}</TableCell>
                        <TableCell>
                          <Badge variant={node.connected === true ? 'success' : node.connected === false ? 'destructive' : 'warning'}>
                            {node.connected === true ? '在线' : node.connected === false ? '离线' : '未知'}
                          </Badge>
                        </TableCell>
                        <TableCell>{node.platform || '-'}</TableCell>
                        <TableCell>{node.version || node.coreVersion || '-'}</TableCell>
                        <TableCell>{node.remoteIp || '-'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </section>

        <section className="grid grid-cols-1 gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Clock3 className="h-4 w-4" /> 定时任务
              </CardTitle>
              <CardDescription>来自 `cron.list`（只读展示）</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {cronJobs.length === 0 ? (
                <EmptyBlock>暂无可识别任务</EmptyBlock>
              ) : (
                cronJobs.slice(0, 24).map((job, index) => {
                  const id = job.id || job.name || `job-${index + 1}`;
                  const enabled = job.enabled !== false;
                  const schedule = job.schedule || job.cron || '-';
                  const nextRun = job.nextRunAt || job.nextAt || job.nextRun;
                  return (
                    <div key={`${id}-${index}`} className="rounded-lg border border-border/80 bg-white/80 p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="truncate text-sm font-semibold">{id}</div>
                        <Badge variant={enabled ? 'success' : 'secondary'}>{enabled ? '启用' : '停用'}</Badge>
                      </div>
                      <div className="grid gap-1 text-xs text-muted-foreground">
                        <div>计划：{typeof schedule === 'object' ? JSON.stringify(schedule) : schedule}</div>
                        <div>下次：{nextRun ? fmtTs(nextRun) : '-'}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </section>

        <section className="grid grid-cols-1 gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Activity className="h-4 w-4" /> 实时日志
              </CardTitle>
              <CardDescription>来自 `logs.tail` · 最多显示 80 行</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="max-h-[360px] min-h-[260px] overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200 whitespace-pre-wrap break-all">
                {logs.length ? logs.slice(-80).join('\n') : '暂无日志'}
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr,1fr]">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Settings2 className="h-4 w-4" /> 网关设置
              </CardTitle>
              <CardDescription>修改后直接写入 `/api/config` 并触发重连</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="gatewayUrl">网关地址</Label>
                  <Input
                    id="gatewayUrl"
                    placeholder="ws://127.0.0.1:18789"
                    value={gatewayUrlInput}
                    onChange={(event) => setGatewayUrlInput(event.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="gatewayToken">网关令牌（可选）</Label>
                  <Input
                    id="gatewayToken"
                    type="password"
                    placeholder="留空保留"
                    value={gatewayTokenInput}
                    onChange={(event) => setGatewayTokenInput(event.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="gatewayPassword">网关密码（可选）</Label>
                  <Input
                    id="gatewayPassword"
                    type="password"
                    placeholder="留空保留"
                    value={gatewayPasswordInput}
                    onChange={(event) => setGatewayPasswordInput(event.target.value)}
                  />
                </div>
              </div>

              <div className="grid gap-2 text-sm text-muted-foreground">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={forceDeviceAuthInput}
                    onChange={(event) => setForceDeviceAuthInput(event.target.checked)}
                  />
                  强制设备认证
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={clearTokenInput} onChange={(event) => setClearTokenInput(event.target.checked)} />
                  清除已保存令牌
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={clearPasswordInput}
                    onChange={(event) => setClearPasswordInput(event.target.checked)}
                  />
                  清除已保存密码
                </label>
                <p>
                  当前配置：令牌 {config?.hasToken ? '已保存' : '未设置'}，密码 {config?.hasPassword ? '已保存' : '未设置'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={saveConfig} disabled={saving || !gatewayUrlInput.trim()}>
                  <Save className="mr-2 h-4 w-4" /> 保存并重连
                </Button>
                <Button variant="outline" onClick={fetchConfig} disabled={saving}>
                  重新读取
                </Button>
                <span className={`text-xs font-semibold ${saveError ? 'text-red-600' : 'text-emerald-600'}`}>{saveStatus}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <AlertTriangle className="h-4 w-4" /> 错误与调试
              </CardTitle>
              <CardDescription>只在这里保留错误和原始 JSON，主界面只看结构化信息</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                {errors.length === 0 ? (
                  <EmptyBlock>当前无错误</EmptyBlock>
                ) : (
                  errors.map(([key, message]) => (
                    <div key={key} className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                      <strong>{key}</strong>：{String(message)}
                    </div>
                  ))
                )}
              </div>

              <details className="rounded-lg border border-border bg-slate-950/95 p-3 text-slate-200">
                <summary className="cursor-pointer text-sm font-semibold">查看原始快照 JSON</summary>
                <pre className="mt-2 max-h-[280px] overflow-auto text-xs leading-5">{JSON.stringify(snapshot || {}, null, 2)}</pre>
              </details>

              <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground md:grid-cols-3">
                <div className="rounded-md border bg-white/80 px-2 py-1">网关版本：{gatewayVersion}</div>
                <div className="rounded-md border bg-white/80 px-2 py-1">健康状态：{String(healthStatus)}</div>
                <div className="rounded-md border bg-white/80 px-2 py-1">上次刷新：{fmtTs(snapshot?.timestamp)}</div>
              </div>
            </CardContent>
          </Card>
        </section>

        {loading ? (
          <div className="rounded-xl border border-border bg-white/80 p-6 text-center text-sm text-muted-foreground">加载中...</div>
        ) : null}
      </main>
    </div>
  );
}
