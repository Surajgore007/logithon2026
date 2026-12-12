import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, MapPin } from 'lucide-react';
import type { DirectoryEntry, MatchResult } from '@/lib/types';
import { categoryLabel } from '@/lib/meta';
import { Badge, ScoreRing, Stars, VerifiedMark, cx } from './ui';
import type { ReactNode } from 'react';

export function ProviderCard({ p, match, actions, selected, onSelect }: { p: DirectoryEntry; match?: MatchResult; actions?: ReactNode; selected?: boolean; onSelect?: () => void }) {
  return (
    <div className={cx('card flex flex-col p-4 transition', selected && 'border-brand-500 ring-2 ring-brand-100', onSelect && 'cursor-pointer hover:border-brand-300')} onClick={onSelect}>
      <div className="flex items-start gap-3">
        {match && <ScoreRing score={match.score} />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <Link to={`/directory/${p.id}`} onClick={(e) => e.stopPropagation()} className="truncate font-semibold text-slate-900 hover:text-brand-700">
              {p.name}
            </Link>
            <VerifiedMark verified={p.verified} />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span className="inline-flex items-center gap-0.5">
              <MapPin className="size-3" />
              {p.city}
              {match?.distanceKm !== null && match?.distanceKm !== undefined && ` · ${match.distanceKm} km`}
            </span>
            <Stars rating={p.profile.rating} count={p.profile.rating_count} />
            <span>{Math.round(p.profile.on_time_rate * 100)}% on-time</span>
            <span>~{p.profile.avg_response_hours}h reply</span>
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {p.profile.categories.map((c) => (
          <Badge key={c} tone="brand">
            {categoryLabel(c)}
          </Badge>
        ))}
        {p.profile.certifications.slice(0, 3).map((c) => (
          <Badge key={c}>{c}</Badge>
        ))}
      </div>
      {match ? (
        <ul className="mt-3 space-y-0.5 text-xs">
          {match.reasons.slice(0, 4).map((r) => (
            <li key={r} className="flex items-start gap-1 text-slate-600">
              <CheckCircle2 className="mt-px size-3.5 shrink-0 text-brand-600" /> {r}
            </li>
          ))}
          {match.warnings.slice(0, 2).map((r) => (
            <li key={r} className="flex items-start gap-1 text-amber-700">
              <AlertCircle className="mt-px size-3.5 shrink-0" /> {r}
            </li>
          ))}
        </ul>
      ) : (
        p.description && <p className="mt-2 line-clamp-2 text-xs text-slate-500">{p.description}</p>
      )}
      {actions && <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">{actions}</div>}
    </div>
  );
}
