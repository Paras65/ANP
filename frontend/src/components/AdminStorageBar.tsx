import React, { useEffect, useState } from 'react';
import { HardDrive, Download, Trash2, RefreshCw, AlertTriangle, Cloud } from 'lucide-react';
import api from '../api/client';
import { notifyToast, notifyConfirm } from '../utils/appNotify';

interface StorageStatusData {
  mongo: {
    usedBytes: number;
    dataBytes: number;
    limitBytes: number;
    percent: number;
  };
  cloudinary: {
    configured: boolean;
    usedBytes?: number;
    limitBytes?: number;
    resources?: number;
  };
  cleanupCounts?: {
    trashedArticles: number;
    oldArticles90d: number;
    securityLogsCount: number;
  };
}

interface AdminStorageBarProps {
  isDark: boolean;
  readOnly?: boolean;
  refreshTrigger?: number;
  onCleanupComplete?: () => void;
}

function formatBytes(bytes = 0): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const AdminStorageBar: React.FC<AdminStorageBarProps> = ({
  isDark,
  readOnly = false,
  refreshTrigger = 0,
  onCleanupComplete
}) => {
  const [status, setStatus] = useState<StorageStatusData | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const fetchStorage = async () => {
    setLoading(true);
    try {
      const endpoint = readOnly ? '/admin/storage-status' : '/super-admin/storage-status';
      const res = await api.get<{ success: boolean; data?: StorageStatusData }>(endpoint);
      if (res.data?.success && res.data.data) {
        setStatus(res.data.data);
      }
    } catch {
      // Silent fail on background telemetry
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStorage();
  }, [refreshTrigger]);

  const handleDownloadBackup = async () => {
    setBusyAction('backup');
    try {
      const res = await api.get('/super-admin/backup/export', { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ambition-news-backup-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notifyToast('📥 पूरा डेटाबेस बैकअप डाउनलोड हो गया!', 'success');
    } catch {
      notifyToast('बैकअप डाउनलोड करने में त्रुटि आई', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCleanup = async (
    action: 'purge_trash' | 'purge_old_articles' | 'purge_old_logs',
    confirmMsg: string
  ) => {
    const ok = await notifyConfirm({
      title: 'स्टोरेज क्लीनअप पुष्टि',
      message: confirmMsg,
      confirmText: 'हाँ, हटाएं'
    });
    if (!ok) return;

    setBusyAction(action);
    try {
      const res = await api.post('/super-admin/cleanup-old', { action, daysOld: 90 });
      if (res.data?.success) {
        notifyToast(res.data.message || 'क्लीनअप पूर्ण हुआ!', 'success');
        await fetchStorage();
        onCleanupComplete?.();
      }
    } catch (err: any) {
      notifyToast(err?.response?.data?.message || 'क्लीनअप विफल रहा', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  if (!status) return null;

  // Admin view: 200 MB = 100% safety threshold; Super Admin view: actual 512 MB Atlas quota
  const adminLimitBytes = 200 * 1024 * 1024;
  const pct = readOnly
    ? Math.min(100, Number(((status.mongo.usedBytes / adminLimitBytes) * 100).toFixed(1)))
    : status.mongo.percent;
  const cloudinaryPct =
    status.cloudinary.usedBytes && status.cloudinary.limitBytes
      ? Math.min(100, Number(((status.cloudinary.usedBytes / status.cloudinary.limitBytes) * 100).toFixed(1)))
      : 0;
  const isCritical = pct >= 85;
  const isWarning = pct >= 65 && pct < 85;
  const barColor = isCritical ? 'bg-red-500' : isWarning ? 'bg-amber-500' : 'bg-emerald-500';

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-4 pt-3 w-full">
      <div
        className={`p-3.5 sm:p-4 rounded-2xl border shadow-sm transition ${
          isCritical
            ? 'bg-red-950/30 border-red-500/50'
            : isDark
            ? 'bg-slate-900/75 border-slate-800'
            : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Storage Meters */}
          <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Article / MongoDB Storage Quota */}
            <div>
              <div className="flex items-center justify-between text-xs font-bold mb-1">
                <span className={`flex items-center gap-1.5 ${isDark ? 'text-slate-200' : 'text-slate-800'}`}>
                  <HardDrive size={14} className={isCritical ? 'text-red-400' : 'text-emerald-400'} />
                  {readOnly ? 'समाचार व टेक्स्ट स्टोरेज' : `MongoDB स्टोरेज (${pct}%)`}
                </span>
                <span className={`text-[11px] font-mono ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                  {readOnly ? `${pct}% उपयोग` : `${formatBytes(status.mongo.usedBytes)} / 512 MB`}
                </span>
              </div>
              <div className={`w-full h-2 rounded-full overflow-hidden ${isDark ? 'bg-slate-800' : 'bg-slate-200'}`}>
                <div className={`h-full ${barColor} transition-all duration-500`} style={{ width: `${Math.max(2, pct)}%` }} />
              </div>
              {(isCritical || isWarning) && (
                <p className="text-[10px] text-amber-400 font-semibold mt-1 flex items-center gap-1">
                  <AlertTriangle size={11} />
                  {readOnly
                    ? 'स्टोरेज भर रहा है — कृपया Super Admin को बैकअप व क्लीनअप के लिए सूचित करें।'
                    : 'स्टोरेज बढ़ रहा है — पहले बैकअप लें, फिर पुराना डेटा साफ़ करें।'}
                </p>
              )}
            </div>

            {/* Image / Cloudinary Media Quota */}
            {status.cloudinary.configured && (
              <div>
                <div className="flex items-center justify-between text-xs font-bold mb-1">
                  <span className={`flex items-center gap-1.5 ${isDark ? 'text-slate-200' : 'text-slate-800'}`}>
                    <Cloud size={14} className="text-sky-400" />
                    {readOnly
                      ? 'फोटो व मीडिया स्टोरेज'
                      : `Cloudinary मीडिया (${status.cloudinary.resources ?? 0} फ़ाइलें)`}
                  </span>
                  <span className={`text-[11px] font-mono ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                    {readOnly
                      ? `${cloudinaryPct}% उपयोग`
                      : status.cloudinary.usedBytes !== undefined
                      ? formatBytes(status.cloudinary.usedBytes)
                      : 'सक्रिय'}
                  </span>
                </div>
                <div className={`w-full h-2 rounded-full overflow-hidden ${isDark ? 'bg-slate-800' : 'bg-slate-200'}`}>
                  <div
                    className="h-full bg-sky-500 transition-all duration-500"
                    style={{
                      width: `${Math.max(2, cloudinaryPct || 4)}%`
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Backup & Cleanup Actions (Super Admin only when readOnly=false) */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!readOnly && (
              <>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleDownloadBackup}
                  className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Download size={12} />
                  <span>{busyAction === 'backup' ? 'तैयार हो रहा...' : 'बैकअप लें (JSON)'}</span>
                </button>

                {status.cleanupCounts && status.cleanupCounts.trashedArticles > 0 && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      handleCleanup(
                        'purge_trash',
                        `क्या आप ट्रैश में पड़ी ${status.cleanupCounts!.trashedArticles} खबरों को स्थायी रूप से हटाना चाहते हैं?`
                      )
                    }
                    className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-rose-600/90 hover:bg-rose-500 disabled:opacity-50 text-white flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <Trash2 size={12} />
                    <span>ट्रैश खाली करें ({status.cleanupCounts.trashedArticles})</span>
                  </button>
                )}

                {status.cleanupCounts && status.cleanupCounts.oldArticles90d > 0 && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      handleCleanup(
                        'purge_old_articles',
                        isCritical
                          ? `स्टोरेज 85% से अधिक भरा है — कृपया पहले "बैकअप लें (JSON)" दबाकर बैकअप डाउनलोड करें। क्या आप 90+ दिन पुरानी ${status.cleanupCounts!.oldArticles90d} सामान्य खबरें हटाना चाहते हैं?`
                          : `90+ दिन पुरानी ${status.cleanupCounts!.oldArticles90d} सामान्य खबरें हटाई जाएंगी (हटाने से पहले सर्वर पर ऑटो-बैकअप भी सेव होगा)। क्या आगे बढ़ें?`
                      )
                    }
                    className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <Trash2 size={12} />
                    <span>90+ दिन पुरानी हटाएं ({status.cleanupCounts.oldArticles90d})</span>
                  </button>
                )}

                {status.cleanupCounts &&
                  (status.cleanupCounts.securityLogsCount > 50 || (isWarning && status.cleanupCounts.securityLogsCount > 0)) && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        handleCleanup(
                          'purge_old_logs',
                          'क्या आप 30+ दिन पुराने सुरक्षा ऑडिट लॉग हटाकर डेटाबेस स्पेस खाली करना चाहते हैं?'
                        )
                      }
                      className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-white flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Trash2 size={12} />
                      <span>पुराने लॉग साफ़ करें</span>
                    </button>
                  )}
              </>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={fetchStorage}
              title="स्टोरेज रिफ्रेश करें"
              className={`p-1.5 rounded-xl border transition cursor-pointer ${
                isDark ? 'border-slate-700 text-slate-400 hover:text-white' : 'border-slate-300 text-slate-600 hover:text-slate-900'
              }`}
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
