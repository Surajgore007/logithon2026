/**
 * Every status in Softlink is a finite state machine. The server calls `assert` before every
 * write; the web app calls `next` to show only valid actions. Transitions not listed are rejected.
 */
export interface Machine<S extends string> {
  name: string;
  states: readonly S[];
  terminal: readonly S[];
  can(from: S, to: S): boolean;
  next(from: S): S[];
  assert(from: S, to: S): void;
}

export class InvalidTransitionError extends Error {
  constructor(
    public machine: string,
    public from: string,
    public to: string,
  ) {
    super(`Cannot change ${machine} from "${from.replace(/_/g, ' ')}" to "${to.replace(/_/g, ' ')}"`);
    this.name = 'InvalidTransitionError';
  }
}

function machine<S extends string>(name: string, transitions: { [P in S]: readonly NoInfer<S>[] }): Machine<S> {
  const states = Object.keys(transitions) as S[];
  return {
    name,
    states,
    terminal: states.filter((s) => transitions[s].length === 0),
    can: (from, to) => transitions[from]?.includes(to) ?? false,
    next: (from) => [...(transitions[from] ?? [])],
    assert(from, to) {
      if (!transitions[from]?.includes(to)) throw new InvalidTransitionError(name, from, to);
    },
  };
}

export const ShipmentStatus = machine('shipment', {
  planning: ['booked', 'cancelled'],
  booked: ['in_transit', 'planning', 'cancelled'],
  in_transit: ['arrived', 'delivered'],
  arrived: ['delivered'],
  delivered: ['closed'],
  closed: [],
  cancelled: [],
} as const);
export type ShipmentStatus = (typeof ShipmentStatus.states)[number];

/** Milestone `blocked` is set by the owner with a reason; `skipped` only for buyer-side (tracking) or optional steps. */
export const MilestoneStatus = machine('milestone', {
  pending: ['in_progress', 'done', 'blocked', 'skipped'],
  in_progress: ['done', 'blocked', 'pending'],
  blocked: ['in_progress', 'pending'],
  done: ['in_progress'], // reopen (exporter only, with reason)
  skipped: ['pending'],
} as const);
export type MilestoneStatus = (typeof MilestoneStatus.states)[number];

export const TaskStatus = machine('task', {
  assigned: ['accepted', 'declined', 'cancelled'],
  accepted: ['in_progress', 'blocked', 'done', 'cancelled'],
  in_progress: ['blocked', 'done', 'cancelled'],
  blocked: ['in_progress', 'cancelled'],
  declined: ['assigned', 'cancelled'],
  done: [],
  cancelled: [],
} as const);
export type TaskStatus = (typeof TaskStatus.states)[number];
export const OPEN_TASK: TaskStatus[] = ['assigned', 'accepted', 'in_progress', 'blocked'];

export const RequestStatus = machine('request', {
  open: ['awarded', 'cancelled', 'expired'],
  awarded: ['closed'],
  expired: ['open'],
  closed: [],
  cancelled: [],
} as const);
export type RequestStatus = (typeof RequestStatus.states)[number];

export const QuoteStatus = machine('quote', {
  submitted: ['accepted', 'rejected', 'withdrawn', 'superseded', 'expired'],
  accepted: [],
  rejected: [],
  withdrawn: [],
  superseded: [],
  expired: [],
} as const);
export type QuoteStatus = (typeof QuoteStatus.states)[number];

export const InviteStatus = machine('invitation', {
  invited: ['viewed', 'declined', 'quoted'],
  viewed: ['declined', 'quoted'],
  quoted: ['quoted'],
  declined: [],
} as const);

export const PartyStatus = machine('partner', {
  invited: ['active', 'declined', 'removed'],
  active: ['replaced', 'removed'],
  declined: [],
  replaced: [],
  removed: [],
} as const);
export type PartyStatus = (typeof PartyStatus.states)[number];

export const DocumentStatus = machine('document', {
  uploaded: ['approved', 'rejected', 'superseded'],
  approved: ['superseded'],
  rejected: ['superseded'],
  superseded: [],
} as const);
export type DocumentStatus = (typeof DocumentStatus.states)[number];

export const ExceptionStatus = machine('exception', {
  open: ['acknowledged', 'resolved'],
  acknowledged: ['resolved'],
  resolved: ['open', 'closed'],
  closed: [],
} as const);
export type ExceptionStatus = (typeof ExceptionStatus.states)[number];

export const QueryStatus = machine('query', {
  open: ['answered', 'resolved'],
  answered: ['open', 'resolved'],
  resolved: [],
} as const);
export type QueryStatus = (typeof QueryStatus.states)[number];

export const HandoverStatus = machine('handover', {
  pending: ['confirmed', 'disputed'],
  disputed: ['confirmed'],
  confirmed: [],
} as const);
export type HandoverStatus = (typeof HandoverStatus.states)[number];

export const PromiseStatus = machine('commitment', {
  open: ['kept', 'missed', 'cancelled'],
  missed: [], // a late delivery stays recorded as missed (resolvedAt shows when it finally happened)
  kept: [],
  cancelled: [],
} as const);
export type PromiseStatus = (typeof PromiseStatus.states)[number];

export const InfoRequestStatus = machine('information request', {
  open: ['answered', 'cancelled'],
  answered: [],
  cancelled: [],
} as const);

export const KycStatus = machine('verification', {
  unsubmitted: ['pending'],
  pending: ['approved', 'rejected'],
  rejected: ['pending'],
  approved: ['pending'], // re-review after details change
} as const);
export type KycStatus = (typeof KycStatus.states)[number];

export const DisputeStatus = machine('dispute', {
  open: ['under_review', 'resolved', 'rejected'],
  under_review: ['resolved', 'rejected'],
  resolved: [],
  rejected: [],
} as const);

export const CutoffStatus = machine('cutoff', {
  open: ['met', 'missed'],
  missed: ['met', 'open'], // carrier extended the cutoff (late acceptance)
  met: [],
} as const);
