import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, Info, XCircle, X } from 'lucide-react';
import {
  subscribeToasts,
  registerConfirmListener,
  type ToastItem,
  type ConfirmOptions
} from '../utils/appNotify';

interface ActiveConfirm {
  options: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

export const AppNotificationHost: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [activeConfirm, setActiveConfirm] = useState<ActiveConfirm | null>(null);

  useEffect(() => {
    const unsub = subscribeToasts((toast) => {
      setToasts((prev) => [...prev.slice(-3), toast]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, 4200);
    });

    registerConfirmListener((req) => {
      setActiveConfirm(req);
    });

    return () => {
      unsub();
      registerConfirmListener(null);
    };
  }, []);

  const handleConfirmChoice = (accepted: boolean) => {
    if (activeConfirm) {
      activeConfirm.resolve(accepted);
      setActiveConfirm(null);
    }
  };

  const getToastStyle = (type: ToastItem['type']) => {
    switch (type) {
      case 'success':
        return 'bg-emerald-600/95 border-emerald-400 text-white';
      case 'error':
        return 'bg-red-600/95 border-red-400 text-white';
      case 'warning':
        return 'bg-amber-600/95 border-amber-400 text-white';
      default:
        return 'bg-slate-900/95 border-slate-700 text-white';
    }
  };

  const getToastIcon = (type: ToastItem['type']) => {
    switch (type) {
      case 'success':
        return <CheckCircle2 size={16} className="shrink-0" />;
      case 'error':
        return <XCircle size={16} className="shrink-0" />;
      case 'warning':
        return <AlertTriangle size={16} className="shrink-0" />;
      default:
        return <Info size={16} className="shrink-0 text-sky-400" />;
    }
  };

  return (
    <>
      {/* In-App Floating Toast Notifications */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-4 right-4 z-[9998] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-start gap-2.5 text-xs font-semibold leading-relaxed animate-in slide-in-from-top duration-200 ${getToastStyle(t.type)}`}
            >
              <div className="mt-0.5">{getToastIcon(t.type)}</div>
              <p className="flex-1 whitespace-pre-line">{t.message}</p>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                aria-label="सूचना बंद करें"
                className="opacity-75 hover:opacity-100 transition shrink-0"
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* In-App Confirmation Notification Dialog */}
      {activeConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm animate-in fade-in duration-150"
        >
          <div className="w-full max-w-sm rounded-3xl bg-slate-900 border border-slate-700/80 shadow-2xl p-5 text-white space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                  activeConfirm.options.danger !== false
                    ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                    : 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                }`}
              >
                <AlertTriangle size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-black text-white">
                  {activeConfirm.options.title || 'पुष्टि आवश्यक है'}
                </h3>
                <p className="text-xs text-slate-300 mt-1.5 leading-relaxed whitespace-pre-line">
                  {activeConfirm.options.message}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => handleConfirmChoice(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
              >
                {activeConfirm.options.cancelText || 'रद्द करें'}
              </button>
              <button
                type="button"
                onClick={() => handleConfirmChoice(true)}
                className={`px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer shadow-lg ${
                  activeConfirm.options.danger !== false
                    ? 'bg-red-600 hover:bg-red-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {activeConfirm.options.confirmText || 'हाँ, आगे बढ़ें'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
