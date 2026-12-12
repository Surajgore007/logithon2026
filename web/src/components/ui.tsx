import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from 'lucide-react';
import { errorMessage } from '@/lib/api';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

// ── brand mark ──
export function CargoSyncMark({ size = 'md', dark = false }: { size?: 'sm' | 'md'; dark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span
        className={cx(
          'relative grid place-items-center rounded-lg font-display font-bold tracking-tight shadow-xs',
          size === 'sm' ? 'size-7 text-xs' : 'size-8 text-sm',
          dark ? 'bg-teal-500 text-slate-950' : 'bg-[#0b1324] text-white',
        )}
      >
        CS
        <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-teal-400 ring-2 ring-[#0b1324]" aria-hidden />
      </span>
      <span className={cx('font-display font-semibold tracking-tight', size === 'sm' ? 'text-sm' : 'text-base', dark ? 'text-white' : 'text-[#0b1324]')}>
        CargoSync
      </span>
    </span>
  );
}

// ── buttons ──
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'teal';
const variants: Record<Variant, string> = {
  primary: 'bg-[#0b1324] text-white shadow-xs hover:bg-[#16233d] active:scale-[0.99] disabled:bg-slate-400',
  teal: 'bg-teal-700 text-white shadow-xs hover:bg-teal-800 active:scale-[0.99] disabled:bg-teal-400',
  secondary: 'border border-slate-300/90 bg-white text-slate-800 shadow-2xs hover:border-slate-400 hover:bg-slate-50/80 active:scale-[0.99] disabled:text-slate-400',
  danger: 'border border-red-300 bg-white text-red-700 hover:bg-red-50 active:scale-[0.99] disabled:text-red-300',
  ghost: 'text-slate-700 hover:bg-slate-200/60 disabled:text-slate-400',
};
export function Button({ variant = 'primary', loading, size = 'md', className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={cx(
        'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b1324] disabled:cursor-not-allowed',
        size === 'sm' ? 'px-2.5 py-1.5 text-xs' : 'px-4 py-2 text-sm',
        variants[variant],
        className,
      )}
    >
      {loading && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

// ── form fields ──
export function Field({ label, hint, error, required, children, className }: { label: string; hint?: ReactNode; error?: string; required?: boolean; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold tracking-wide text-slate-700">
        {label}
        {required && <span className="ml-0.5 text-red-600" aria-hidden>*</span>}
      </label>
      {children(id)}
      {hint && !error && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
      {error && <p className="mt-1.5 text-xs font-medium text-red-700" role="alert">{error}</p>}
    </div>
  );
}
const inputCls =
  'w-full rounded-lg border border-slate-300/90 bg-white px-3 py-2 text-sm text-slate-900 shadow-2xs outline-none transition placeholder:text-slate-400 focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 disabled:bg-slate-100 disabled:text-slate-500 aria-[invalid=true]:border-red-500';
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(inputCls, p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea rows={3} {...p} className={cx(inputCls, p.className)} />;
export const Select = ({ children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className={cx(inputCls, 'pr-8', p.className)}>
    {children}
  </select>
);

// ── layout pieces ──
export function Card({ title, actions, children, className, id }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cx('rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_3px_rgba(11,19,36,0.04)]', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
          {title && <h2 className="font-display text-sm font-semibold text-[#0b1324]">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#0b1324]">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-slate-600">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const tones = {
  neutral: 'bg-slate-100 text-slate-700 ring-slate-200/80',
  info: 'bg-sky-50 text-sky-900 ring-sky-200/80',
  success: 'bg-teal-50 text-teal-900 ring-teal-200/90',
  warning: 'bg-amber-50 text-amber-950 ring-amber-200/90',
  danger: 'bg-red-50 text-red-900 ring-red-200/90',
};
export type Tone = keyof typeof tones;

export function StatusDot({ tone = 'success', pulse = false }: { tone?: Tone; pulse?: boolean }) {
  const bg = { neutral: 'bg-slate-400', info: 'bg-sky-500', success: 'bg-teal-600', warning: 'bg-amber-500', danger: 'bg-red-600' }[tone];
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden>
      {pulse && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', bg)} />}
      <span className={cx('relative inline-flex size-2 rounded-full', bg)} />
    </span>
  );
}

export const Badge = ({ tone = 'neutral', dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) => (
  <span className={cx('inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset', tones[tone])}>
    {dot && <StatusDot tone={tone} />}
    {children}
  </span>
);

export function Notice({ tone = 'info', title, children }: { tone?: Exclude<Tone, 'neutral'>; title?: ReactNode; children?: ReactNode }) {
  const Icon = { info: Info, success: CheckCircle2, warning: AlertTriangle, danger: XCircle }[tone];
  const box = {
    info: 'border-sky-200 bg-sky-50/70 text-sky-950',
    success: 'border-teal-200 bg-teal-50/70 text-teal-950',
    warning: 'border-amber-300/80 bg-amber-50/80 text-amber-950',
    danger: 'border-red-300/80 bg-red-50/80 text-red-950',
  }[tone];
  return (
    <div className={cx('flex gap-2.5 rounded-lg border p-3.5 text-sm', box)} role={tone === 'danger' || tone === 'warning' ? 'alert' : undefined}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed">{children}</div>}
      </div>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-lg bg-slate-200/70', className)} aria-hidden />;
}

export function CardSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
      <Skeleton className="h-52" />
    </div>
  );
}

export const Spinner = ({ label = 'Loading…' }: { label?: string }) => (
  <div className="space-y-4 py-4" role="status" aria-label={label}>
    <div className="flex items-center justify-center gap-2 py-4 text-sm text-slate-500">
      <Loader2 className="size-4 animate-spin text-teal-700" aria-hidden /> {label}
    </div>
    <CardSkeleton />
  </div>
);

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="py-6">
      <Notice tone="danger" title="This could not be loaded">
        <p>{errorMessage(error)}</p>
        {retry && (
          <Button variant="secondary" size="sm" className="mt-2" onClick={retry}>
            Try again
          </Button>
        )}
      </Notice>
    </div>
  );
}

export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="rounded-xl border border-dashed border-slate-300 bg-[#faf9f6]/60 px-6 py-10 text-center">
    <p className="font-display text-sm font-semibold text-[#0b1324]">{title}</p>
    {children && <div className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-slate-600">{children}</div>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export function DL({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs font-medium text-slate-500">{k}</dt>
          <dd className="mt-0.5 text-sm break-words text-slate-900">{v === null || v === undefined || v === '' ? <span className="text-slate-400">Not provided</span> : v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── modal ──
export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={cx('m-auto w-[calc(100%-1.5rem)] rounded-xl border border-slate-200 bg-white p-0 shadow-2xl backdrop:bg-[#0b1324]/50 backdrop:backdrop-blur-[2px]', wide ? 'max-w-2xl' : 'max-w-lg')}
    >
      {open && (
        <div className="flex max-h-[90vh] flex-col">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
            <h2 className="font-display text-base font-semibold text-[#0b1324]">{title}</h2>
            <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

// ── toasts ──
interface Toast {
  id: number;
  tone: 'success' | 'danger' | 'info';
  text: string;
}
const ToastCtx = createContext<(tone: Toast['tone'], text: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-2), { id, tone, text }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), tone === 'danger' ? 8000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed right-4 bottom-4 left-4 z-50 flex flex-col items-end gap-2 sm:left-auto" aria-live="polite">
        <AnimatePresence>
          {list.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.18 }}
              className={cx(
                'w-full max-w-sm rounded-lg px-3.5 py-2.5 text-sm font-medium text-white shadow-lg',
                t.tone === 'danger' ? 'bg-red-700' : t.tone === 'success' ? 'bg-teal-800' : 'bg-[#0b1324]',
              )}
            >
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}
export function useToast() {
  const push = useContext(ToastCtx);
  return { success: (t: string) => push('success', t), error: (e: unknown) => push('danger', errorMessage(e)), info: (t: string) => push('info', t) };
}
