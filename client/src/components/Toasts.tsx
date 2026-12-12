import { useNavigate } from 'react-router-dom';
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useRealtime } from '@/context/realtime';
import { cx } from './ui';

const ICONS = { info: Info, success: CheckCircle2, warning: AlertTriangle, critical: AlertOctagon };
const TONES = {
  info: 'border-sky-200 text-sky-700',
  success: 'border-emerald-200 text-emerald-700',
  warning: 'border-amber-200 text-amber-700',
  critical: 'border-rose-300 text-rose-700',
};

export function Toasts() {
  const { toasts, dismissToast } = useRealtime();
  const navigate = useNavigate();
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2">
      {toasts.map((t) => {
        const Icon = ICONS[t.severity] ?? Info;
        return (
          <div
            key={t.id}
            className={cx('pointer-events-auto flex cursor-pointer gap-2 rounded-xl border bg-white p-3 shadow-lg', TONES[t.severity])}
            onClick={() => {
              if (t.link) navigate(t.link);
              dismissToast(t.id);
            }}
          >
            <Icon className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-slate-800">{t.title}</div>
              {t.body && <div className="mt-0.5 line-clamp-2 text-xs text-slate-500">{t.body}</div>}
            </div>
            <button
              className="self-start text-slate-400 hover:text-slate-700"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast(t.id);
              }}
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
