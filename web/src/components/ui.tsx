import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from 'lucide-react';
import { errorMessage } from '@/lib/api';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

// ── brand mark (Harbour Blue + Brass bridge arc + Fraunces editorial wordmark) ──
export function CargoSyncMark({ size = 'md', dark = false }: { size?: 'sm' | 'md'; dark?: boolean }) {
  const s = size === 'sm' ? 24 : 28;
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg width={s} height={s} viewBox="0 0 32 32" fill="none" aria-hidden>
        <path d="M3 21 C10 11, 22 11, 29 21" stroke={dark ? '#b58c46' : '#99712f'} strokeWidth="2.4" strokeLinecap="round" />
        <path d="M6 25h20" stroke={dark ? '#fbf9f3' : '#12314f'} strokeWidth="2.4" strokeLinecap="round" />
        <path d="M10 25v-5.6M22 25v-5.6" stroke={dark ? '#fbf9f3' : '#12314f'} strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      <span className={cx('font-display font-medium tracking-tight', size === 'sm' ? 'text-lg' : 'text-xl', dark ? 'text-[#fbf9f3]' : 'text-[#0a1e32]')}>
        Cargo<span className={cx('italic font-normal', dark ? 'text-[#b58c46]' : 'text-[#99712f]')}>Sync</span>
      </span>
    </span>
  );
}

// ── buttons (pill radius, Harbour Blue & Brass) ──
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'teal' | 'onDark' | 'ghostOnDark';
const variants: Record<Variant, string> = {
  primary: 'bg-[#12314f] text-[#fbf9f3] shadow-[0_10px_24px_-10px_rgba(18,49,79,0.55)] hover:bg-[#1c4369] hover:-translate-y-px active:translate-y-0 disabled:bg-slate-400',
  teal: 'bg-[#99712f] text-white shadow-[0_10px_24px_-10px_rgba(153,113,47,0.55)] hover:bg-[#7e5c26] hover:-translate-y-px active:translate-y-0 disabled:bg-amber-300',
  secondary: 'border border-[#12314f]/25 bg-[#fbf9f3] text-[#15242e] hover:border-[#12314f] hover:bg-[#12314f]/[0.06] disabled:text-slate-400',
  danger: 'border border-[#a44034]/35 bg-[#fbf9f3] text-[#a44034] hover:bg-[#a44034]/10 disabled:opacity-50',
  ghost: 'text-[#41525f] hover:bg-[#12314f]/[0.07] hover:text-[#12314f] disabled:text-slate-400',
  /** Outlined button for dark (navy) headers. */
  onDark: 'border border-[#f4f1e9]/35 bg-[#f4f1e9]/10 text-[#fbf9f3] hover:border-[#f4f1e9]/60 hover:bg-[#f4f1e9]/20 disabled:opacity-50',
  /** Text-only button for dark (navy) headers. */
  ghostOnDark: 'text-[#f4f1e9]/85 hover:bg-white/10 hover:text-white disabled:opacity-50',
};
export function Button({ variant = 'primary', loading, size = 'md', className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={cx(
        'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full font-semibold transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#99712f] disabled:cursor-not-allowed',
        size === 'sm' ? 'px-3.5 py-1.5 text-xs' : 'px-5 py-2 text-sm',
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
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold tracking-wide text-[#41525f]">
        {label}
        {required && <span className="ml-0.5 text-[#a44034]" aria-hidden>*</span>}
      </label>
      {children(id)}
      {hint && !error && <p className="mt-1.5 text-xs text-[#708090]">{hint}</p>}
      {error && <p className="mt-1.5 text-xs font-medium text-[#a44034]" role="alert">{error}</p>}
    </div>
  );
}
const inputCls =
  'w-full rounded-xl border border-[#12314f]/20 bg-[#fbf9f3] px-3.5 py-2 text-sm text-[#15242e] outline-none transition placeholder:text-[#708090]/75 focus:border-[#99712f] focus:bg-white focus:ring-2 focus:ring-[#99712f]/20 disabled:bg-[#ece6d8]/70 disabled:text-[#708090] aria-[invalid=true]:border-[#a44034]';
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
    <section id={id} className={cx('rounded-2xl border border-[#12314f]/10 bg-[#fbf9f3] shadow-[0_1px_2px_rgba(21,36,46,0.05),0_8px_24px_-14px_rgba(21,36,46,0.1)]', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#12314f]/10 px-5 py-3.5">
          {title && <h2 className="font-display text-base font-medium text-[#0a1e32]">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4 border-b border-[#12314f]/10 pb-5">
      <div>
        <h1 className="font-display text-2xl font-normal tracking-tight text-[#0a1e32] sm:text-3xl">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-[#41525f]">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const tones = {
  neutral: 'bg-[#fbf9f3] text-[#41525f] border-[#12314f]/20',
  info: 'bg-[#12314f]/[0.075] text-[#12314f] border-[#12314f]/25',
  success: 'bg-[#2f7d5c]/10 text-[#2f7d5c] border-[#2f7d5c]/30',
  warning: 'bg-[#a86f1d]/12 text-[#a86f1d] border-[#a86f1d]/30',
  danger: 'bg-[#a44034]/10 text-[#a44034] border-[#a44034]/30',
};
export type Tone = keyof typeof tones;

export function StatusDot({ tone = 'success', pulse = false }: { tone?: Tone; pulse?: boolean }) {
  const bg = { neutral: 'bg-[#708090]', info: 'bg-[#12314f]', success: 'bg-[#2f7d5c]', warning: 'bg-[#99712f]', danger: 'bg-[#a44034]' }[tone];
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden>
      {pulse && <span className={cx('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', bg)} />}
      <span className={cx('relative inline-flex size-2 rounded-full', bg)} />
    </span>
  );
}

export const Badge = ({ tone = 'neutral', dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) => (
  <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-wider uppercase whitespace-nowrap', tones[tone])}>
    {dot && <StatusDot tone={tone} />}
    {children}
  </span>
);

export function Notice({ tone = 'info', title, children }: { tone?: Exclude<Tone, 'neutral'>; title?: ReactNode; children?: ReactNode }) {
  const Icon = { info: Info, success: CheckCircle2, warning: AlertTriangle, danger: XCircle }[tone];
  const box = {
    info: 'border-[#12314f]/20 bg-[#12314f]/[0.05] text-[#15242e]',
    success: 'border-[#2f7d5c]/30 bg-[#2f7d5c]/10 text-[#15242e]',
    warning: 'border-[#a86f1d]/35 bg-[#a86f1d]/10 text-[#15242e]',
    danger: 'border-[#a44034]/35 bg-[#a44034]/10 text-[#a44034]',
  }[tone];
  return (
    <div className={cx('flex gap-2.5 rounded-xl border p-3.5 text-sm', box)} role={tone === 'danger' || tone === 'warning' ? 'alert' : undefined}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed">{children}</div>}
      </div>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-xl bg-[#e4dcc9]/60', className)} aria-hidden />;
}

export function CardSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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
    <div className="flex items-center justify-center gap-2 py-4 text-sm text-[#708090]">
      <Loader2 className="size-4 animate-spin text-[#99712f]" aria-hidden /> {label}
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
  <div className="rounded-2xl border border-dashed border-[#12314f]/25 bg-[#f4f1e9]/60 px-6 py-10 text-center">
    <p className="font-display text-base font-medium text-[#0a1e32]">{title}</p>
    {children && <div className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-[#41525f]">{children}</div>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export function DL({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="mono-label text-[10px] text-[#708090]">{k}</dt>
          <dd className="mt-1 text-sm break-words text-[#15242e]">{v === null || v === undefined || v === '' ? <span className="text-[#708090]/70">Not provided</span> : v}</dd>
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
      className={cx('m-auto w-[calc(100%-1.5rem)] rounded-2xl border border-[#12314f]/15 bg-[#fbf9f3] p-0 shadow-2xl backdrop:bg-[#0a1e32]/50 backdrop:backdrop-blur-[2px]', wide ? 'max-w-2xl' : 'max-w-lg')}
    >
      {open && (
        <div className="flex max-h-[90vh] flex-col">
          <div className="flex items-center justify-between border-b border-[#12314f]/10 px-5 py-3.5">
            <h2 className="font-display text-lg font-medium text-[#0a1e32]">{title}</h2>
            <button type="button" onClick={onClose} className="rounded-full p-1.5 text-[#708090] transition hover:bg-[#12314f]/10 hover:text-[#12314f]" aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-[#12314f]/10 px-5 py-3">{footer}</div>}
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
              transition={{ duration: 0.2 }}
              className={cx(
                'w-full max-w-sm rounded-xl border px-4 py-2.5 text-sm font-medium text-[#fbf9f3] shadow-lg',
                t.tone === 'danger' ? 'border-[#a44034] bg-[#a44034]' : t.tone === 'success' ? 'border-[#2f7d5c] bg-[#2f7d5c]' : 'border-[#12314f] bg-[#12314f]',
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
