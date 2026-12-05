export type NotifyType = 'info' | 'success' | 'error' | 'warning';

export interface ToastItem {
  id: string;
  message: string;
  type: NotifyType;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

type ToastListener = (toast: ToastItem) => void;
type ConfirmListener = (req: { options: ConfirmOptions; resolve: (ok: boolean) => void }) => void;

const toastListeners = new Set<ToastListener>();
let confirmListener: ConfirmListener | null = null;

export function notifyToast(message: string, type: NotifyType = 'info'): void {
  const item: ToastItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    message,
    type
  };
  toastListeners.forEach((fn) => fn(item));
}

export function notifyConfirm(options: ConfirmOptions | string): Promise<boolean> {
  const normalized: ConfirmOptions = typeof options === 'string' ? { message: options } : options;
  if (!confirmListener) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    confirmListener!({ options: normalized, resolve });
  });
}

export function subscribeToasts(fn: ToastListener): () => void {
  toastListeners.add(fn);
  return () => {
    toastListeners.delete(fn);
  };
}

export function registerConfirmListener(fn: ConfirmListener | null): void {
  confirmListener = fn;
}
