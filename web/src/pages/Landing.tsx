import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useScroll, useSpring } from 'framer-motion';
import {
  ArrowRight, CheckCircle2, FileCheck2, FileText, Lock, ShieldCheck,
  Truck, Warehouse, Sparkles, Clock, EyeOff, KeyRound,
} from 'lucide-react';
import { Badge, Button, CargoSyncMark, StatusDot } from '@/components/ui';
import { TradeGlobe } from '@/components/TradeGlobe';

const TICKER_ITEMS = [
  'One shared shipment record',
  'Magic-link + 6-digit email OTP',
  'Private S3 document vault',
  'Per-partner sharing permissions',
  'Warehouse / CFS gate-in & stuffing',
  'Transporter handover & disputes',
  'Customs broker milestones',
  'Append-only audit timeline',
];

const TABS = [
  {
    id: 'control',
    label: 'Shipment Control Room',
    title: 'One live record across every logistics handoff',
    desc: 'Every milestone, document upload, query, and handover acknowledgement lands on one append-only timeline—labelled by who reported it and whether evidence is attached.',
    points: [
      'Transporter pickup, vehicle history, and POD without overwriting broker updates',
      'Warehouse/CFS receiving, condition, optional stuffing, and digital handover disputes',
      'Customs Broker queries, Shipping Bill references, and LEO evidence in one view',
    ],
  },
  {
    id: 'vault',
    label: 'Private Document Vault',
    title: 'Documents stay private until you authorise a partner',
    desc: 'Invoices, packing lists, gate-in slips, and Shipping Bills are stored privately with version history, magic-byte validation, and short-lived signed download links.',
    points: [
      'Per-partner sharing toggles: Broker, Transporter, and Warehouse each see only what you allow',
      'Commercial values and customs-only files stay hidden from road transporters and warehouses',
      'Every replacement keeps the previous version in history instead of overwriting',
    ],
  },
  {
    id: 'readiness',
    label: 'Readiness & AI Check',
    title: 'Catch missing documents before broker review',
    desc: 'Deterministic readiness checks paired with optional AI summaries highlight missing commercial invoices, packing lists, HS confirmation flags, or port details early.',
    points: [
      'Live readiness score derived from actual uploaded documents and shipment fields',
      'Honest distinction between partner-reported updates and system-verified integrations',
      'Clear disclaimer: CargoSync does not file Shipping Bills or replace your Customs Broker',
    ],
  },
] as const;

export function Landing() {
  const [tab, setTab] = useState<'control' | 'vault' | 'readiness'>('control');
  const [perm, setPerm] = useState({ broker: true, transporter: false, warehouse: true });
  const activeTab = TABS.find((t) => t.id === tab)!;
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, { stiffness: 140, damping: 24 });

  return (
    <div className="min-h-screen bg-[#f4f1e9] text-[#15242e]">
      {/* Scroll progress rail */}
      <motion.div
        style={{ scaleX }}
        className="fixed inset-x-0 top-0 z-50 h-[2.5px] origin-left bg-gradient-to-r from-[#99712f] to-[#b58c46]"
        aria-hidden
      />

      {/* Sticky blurred porcelain navbar */}
      <header className="sticky top-0 z-40 border-b border-[#12314f]/10 bg-[#f4f1e9]/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/" aria-label="CargoSync home">
            <CargoSyncMark />
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-medium text-[#41525f] md:flex" aria-label="Landing">
            <a href="#problem" className="transition hover:text-[#12314f]">Why CargoSync</a>
            <a href="#workflow" className="transition hover:text-[#12314f]">How it works</a>
            <a href="#features" className="transition hover:text-[#12314f]">Control Room</a>
            <a href="#security" className="transition hover:text-[#12314f]">Security</a>
          </nav>
          <div className="flex items-center gap-2.5">
            <Link to="/login">
              <Button variant="ghost" size="sm">Sign in</Button>
            </Link>
            <Link to="/register">
              <Button size="sm">
                Create account <ArrowRight className="size-3.5" />
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* Hero: Porcelain Paper + Harbour Blue + Interactive 3D TradeGlobe */}
      <section className="grain relative overflow-hidden border-b border-[#12314f]/12 bg-[#f4f1e9]">
        <div className="pointer-events-none absolute -top-40 -right-24 size-[520px] rounded-full bg-[radial-gradient(closest-side,rgba(18,49,79,0.07),transparent)]" />
        <div className="pointer-events-none absolute -bottom-32 -left-24 size-[540px] rounded-full bg-[radial-gradient(closest-side,rgba(153,113,47,0.08),transparent)]" />

        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-20">
          <div className="grid items-center gap-10 lg:grid-cols-[1.06fr_0.94fr]">
            <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45 }}>
              <div className="mb-5 flex flex-wrap items-center gap-2.5">
                <Badge tone="info" dot>Shipment Control Room</Badge>
                <Badge tone="warning">MSME Export Platform</Badge>
              </div>
              <h1 className="font-display text-4xl leading-[1.02] font-normal tracking-tight text-[#0a1e32] sm:text-6xl">
                One shipment. <br />
                One <span className="italic text-[#99712f]">digital</span> bridge.
              </h1>
              <p className="mt-6 max-w-xl text-base leading-relaxed text-[#41525f] sm:text-lg">
                CargoSync connects exporters, road transporters, warehouses/CFS facilities, and customs brokers on <em className="font-medium text-[#12314f]">one live shipment record</em>—replacing scattered WhatsApp chats, emails, and repeated data entry.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3.5">
                <Link to="/register">
                  <Button className="px-6 py-3">
                    Start coordinating shipments <ArrowRight className="size-4" />
                  </Button>
                </Link>
                <Link to="/login">
                  <Button variant="secondary" className="px-6 py-3">
                    Sign in to Exporter Portal
                  </Button>
                </Link>
              </div>
              <div className="mt-9 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11px] tracking-widest text-[#708090] uppercase">
                <span>Magic-link partner access</span>
                <span className="h-3 w-px bg-[#12314f]/20" aria-hidden />
                <span>Private S3 vault</span>
                <span className="h-3 w-px bg-[#12314f]/20" aria-hidden />
                <span>Append-only timeline</span>
              </div>
            </motion.div>

            {/* Interactive 3D Spinning Globe + Floating Frosted Chips */}
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.55 }}
              className="relative h-[400px] w-full sm:h-[480px] lg:h-[520px]"
            >
              <TradeGlobe />
              <div className="float-slow pointer-events-none absolute top-6 left-2 hidden items-center gap-2 rounded-full border border-[#12314f]/12 bg-[#f4f1e9]/85 px-3.5 py-2 shadow-md backdrop-blur-md md:flex">
                <StatusDot tone="success" pulse />
                <span className="font-mono text-[10px] tracking-wider text-[#12314f] uppercase">JNPT → Rotterdam · Live Sync</span>
              </div>
              <div
                className="float-slow pointer-events-none absolute right-2 bottom-10 hidden items-center gap-2 rounded-full border border-[#12314f]/12 bg-[#f4f1e9]/85 px-3.5 py-2 shadow-md backdrop-blur-md md:flex"
                style={{ animationDelay: '1.8s' }}
              >
                <Truck className="size-3.5 text-[#99712f]" />
                <span className="font-mono text-[10px] tracking-wider text-[#12314f] uppercase">4 Partners · 1 Record</span>
              </div>
              <p className="pointer-events-none absolute bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap font-mono text-[10px] tracking-[0.2em] text-[#708090] uppercase">
                Drag globe to inspect trade lanes
              </p>
            </motion.div>
          </div>
        </div>
      </section>

      {/* Deep Harbour Marquee Ticker */}
      <div className="marquee-host overflow-hidden border-b border-[#12314f]/15 bg-[#0a1e32] py-3 text-[#fbf9f3]">
        <div className="marquee-track items-center">
          {[...TICKER_ITEMS, ...TICKER_ITEMS].map((item, idx) => (
            <div key={idx} className="flex items-center gap-3 px-7">
              <span className="size-1.5 rounded-full bg-[#b58c46]" aria-hidden />
              <span className="font-mono text-[11px] tracking-[0.18em] text-[#f4f1e9]/80 uppercase whitespace-nowrap">{item}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Problem vs. Control Room */}
      <section id="problem" className="border-b border-[#12314f]/12 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.25 }}
              transition={{ duration: 0.35 }}
              className="rounded-2xl border border-[#12314f]/12 bg-[#fbf9f3] p-6 shadow-xs sm:p-8"
            >
              <p className="mono-label text-[#a86f1d]">The friction</p>
              <h2 className="mt-2 font-display text-2xl font-normal text-[#0a1e32] sm:text-3xl">
                Export shipments stall between disconnected tools.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#41525f]">
                Exporters repeat the same cargo details across emails, phone calls, WhatsApp chats, and spreadsheets. Documents get overwritten, handovers go unacknowledged, and nobody shares one reliable timeline.
              </p>
              <ul className="mt-5 space-y-2.5 text-sm text-[#15242e]">
                <li className="flex items-start gap-2.5"><EyeOff className="mt-0.5 size-4 shrink-0 text-[#a86f1d]" /> Limited visibility once cargo leaves the factory gate</li>
                <li className="flex items-start gap-2.5"><FileText className="mt-0.5 size-4 shrink-0 text-[#a86f1d]" /> Invoices and packing lists re-sent across multiple threads</li>
                <li className="flex items-start gap-2.5"><Clock className="mt-0.5 size-4 shrink-0 text-[#a86f1d]" /> Delayed broker queries and unrecorded handover disputes</li>
              </ul>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.25 }}
              transition={{ duration: 0.35, delay: 0.08 }}
              className="rounded-2xl border border-[#12314f]/20 bg-[#ece6d8]/65 p-6 shadow-xs sm:p-8"
            >
              <p className="mono-label text-[#2f7d5c]">The CargoSync Control Room</p>
              <h2 className="mt-2 font-display text-2xl font-normal text-[#0a1e32] sm:text-3xl">
                Enter shipment details once. Coordinate every partner in one place.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#41525f]">
                Each shipment has one source of truth. Invite your Transporter, Warehouse/CFS, and Customs Broker with scoped magic links—they update their own milestones and upload evidence directly to your timeline.
              </p>
              <ul className="mt-5 space-y-2.5 text-sm text-[#15242e]">
                <li className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#2f7d5c]" /> Conditional milestones supporting factory or CFS stuffing</li>
                <li className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#2f7d5c]" /> Explicit per-partner document sharing &amp; version history</li>
                <li className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#2f7d5c]" /> Receiving-party handover acknowledgement &amp; dispute resolution</li>
              </ul>
            </motion.div>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="workflow" className="border-b border-[#12314f]/12 bg-[#fbf9f3] py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="mono-label text-[#99712f]">Collaborative workflow</p>
            <h2 className="mt-2 font-display text-3xl font-normal text-[#0a1e32] sm:text-4xl">
              Every partner works on the same shipment—with zero extra accounts.
            </h2>
          </div>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { step: '01', title: 'Exporter', icon: FileText, desc: 'Creates the shipment, checks readiness, uploads documents, and issues scoped partner links.' },
              { step: '02', title: 'Road Transporter', icon: Truck, desc: 'Accepts assignment via OTP, proposes pickup, logs vehicle/driver details, and reports delivery handover.' },
              { step: '03', title: 'Warehouse / CFS', icon: Warehouse, desc: 'Records gate-in, package count, condition, optional staging/stuffing, and container/seal handover.' },
              { step: '04', title: 'Customs Broker', icon: FileCheck2, desc: 'Reviews shared documents, raises queries, and reports Shipping Bill, assessment, and LEO milestones.' },
            ].map((item, idx) => {
              const Icon = item.icon;
              return (
                <motion.div
                  key={item.step}
                  initial={{ opacity: 0, y: 12 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.2 }}
                  transition={{ duration: 0.3, delay: idx * 0.06 }}
                  whileHover={{ y: -3 }}
                  className="rounded-2xl border border-[#12314f]/12 bg-[#f4f1e9] p-5 transition-shadow hover:shadow-md"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-[#99712f]">{item.step}</span>
                    <Icon className="size-4 text-[#12314f]" />
                  </div>
                  <h3 className="mt-3 font-display text-lg font-medium text-[#0a1e32]">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#41525f]">{item.desc}</p>
                </motion.div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Product Showcase & Interactive Document Permission Matrix */}
      <section id="features" className="border-b border-[#12314f]/12 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="mono-label text-[#99712f]">Platform capabilities</p>
              <h2 className="mt-2 font-display text-3xl font-normal text-[#0a1e32] sm:text-4xl">
                Built for operational clarity.
              </h2>
            </div>
            <div className="flex flex-wrap gap-1.5" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={`cursor-pointer rounded-full border px-4 py-1.5 font-mono text-[11px] font-medium tracking-wider uppercase transition ${
                    tab === t.id
                      ? 'border-[#12314f] bg-[#12314f] text-[#fbf9f3]'
                      : 'border-[#12314f]/20 bg-[#fbf9f3] text-[#41525f] hover:border-[#12314f]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-8 rounded-2xl border border-[#12314f]/12 bg-[#fbf9f3] p-6 shadow-xs sm:p-8">
            <div className="grid items-center gap-8 lg:grid-cols-2">
              <div>
                <h3 className="font-display text-2xl font-normal text-[#0a1e32]">{activeTab.title}</h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[#41525f]">{activeTab.desc}</p>
                <ul className="mt-5 space-y-2.5">
                  {activeTab.points.map((p) => (
                    <li key={p} className="flex items-start gap-2.5 text-sm text-[#15242e]">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#2f7d5c]" />
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-2xl border border-[#12314f]/12 bg-[#f4f1e9] p-5">
                <div className="flex items-center justify-between border-b border-[#12314f]/10 pb-3">
                  <span className="mono-label text-[#12314f]">Interactive permission preview</span>
                  <Sparkles className="size-4 text-[#99712f]" />
                </div>
                <p className="mt-3 text-xs text-[#41525f]">Click to preview how CargoSync scopes document access per partner:</p>
                <div className="mt-3 space-y-2.5 text-xs">
                  {(
                    [
                      ['broker', 'Customs Broker', 'Sees invoice & packing list when shared'],
                      ['transporter', 'Road Transporter', 'Sees cargo & pickup info; commercial values hidden'],
                      ['warehouse', 'Warehouse / CFS', 'Sees gate-in & stuffing docs only when shared'],
                    ] as const
                  ).map(([key, title, sub]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setPerm((p) => ({ ...p, [key]: !p[key] }))}
                      className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-[#12314f]/10 bg-[#fbf9f3] p-3.5 text-left transition hover:border-[#99712f]/50"
                    >
                      <div>
                        <p className="font-semibold text-[#0a1e32]">{title}</p>
                        <p className="text-[11px] text-[#708090]">{sub}</p>
                      </div>
                      <Badge tone={perm[key] ? 'success' : 'neutral'}>{perm[key] ? 'Access granted' : 'Private'}</Badge>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Security & Controlled Access (Deep Harbour) */}
      <section id="security" className="border-b border-[#12314f]/15 bg-[#0a1e32] py-16 text-[#f4f1e9] sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="mono-label text-[#b58c46]">Security &amp; trust</p>
            <h2 className="mt-2 font-display text-3xl font-normal text-[#fbf9f3] sm:text-4xl">
              Controlled partner access without exposing your whole account.
            </h2>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-3">
            {[
              { icon: KeyRound, title: 'Hashed Magic Links + 6-Digit OTP', desc: '32-byte tokens are SHA-256 hashed, carried in URL fragments, and unlocked only after confirming a 6-digit email code.' },
              { icon: Lock, title: 'Strict Shipment & Role Scoping', desc: 'A transporter, warehouse, or broker sees only their assigned shipment and explicitly shared documents—enforced on every API route.' },
              { icon: ShieldCheck, title: 'Append-Only Audit Timeline', desc: 'Every update records actor, role, timestamp, and honest source label (Exporter entered, Partner reported, Evidence attached).' },
            ].map((s) => {
              const Icon = s.icon;
              return (
                <div key={s.title} className="rounded-2xl border border-[#f4f1e9]/12 bg-[#f4f1e9]/[0.04] p-6">
                  <Icon className="size-5 text-[#b58c46]" />
                  <h3 className="mt-3 font-display text-lg font-medium text-[#fbf9f3]">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#f4f1e9]/75">{s.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* CTA & Footer */}
      <section className="py-16 sm:py-20">
        <div className="mx-auto max-w-3xl px-4 text-center sm:px-6">
          <h2 className="font-display text-3xl font-normal text-[#0a1e32] sm:text-4xl">
            Bring every export shipment into one control room.
          </h2>
          <p className="mt-3 text-sm text-[#41525f] sm:text-base">
            Create an exporter account in seconds, enter your shipment once, and invite your logistics partners.
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Link to="/register">
              <Button className="px-6 py-2.5">Create exporter account <ArrowRight className="size-4" /></Button>
            </Link>
            <Link to="/login">
              <Button variant="secondary" className="px-6 py-2.5">Sign in</Button>
            </Link>
          </div>
        </div>
      </section>

      <footer className="border-t border-[#12314f]/12 bg-[#fbf9f3] py-8 text-xs text-[#708090]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 sm:px-6">
          <CargoSyncMark size="sm" />
          <p>
            For MSME exporters and their logistics partners. Not affiliated with CBIC, Indian Customs, or ICEGATE.{' '}
            <Link to="/privacy" className="underline hover:text-[#12314f]">Privacy notice</Link>
          </p>
        </div>
      </footer>
    </div>
  );
}
