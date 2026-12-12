import { useRef, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { motion, useMotionValue, useScroll, useSpring, useTransform } from 'framer-motion';
import {
  ArrowRight, CheckCircle2, FileCheck2, FileText, Lock, ShieldCheck,
  Ship, Truck, Warehouse, Sparkles, Clock, EyeOff, KeyRound, Layers, Compass,
} from 'lucide-react';
import { Badge, Button, CargoSyncMark, StatusDot } from '@/components/ui';

const JOURNEY_NODES = [
  { id: 'exporter', label: 'Exporter', role: 'Creates shipment & shares invoice', icon: Layers, status: 'Active', tone: 'success' as const },
  { id: 'transporter', label: 'Transporter', role: 'Pickup, transit & POD via magic link', icon: Truck, status: 'In transit', tone: 'info' as const },
  { id: 'warehouse', label: 'Warehouse / CFS', role: 'Gate-in, condition, stuffing & handover', icon: Warehouse, status: 'Gate-in', tone: 'warning' as const },
  { id: 'broker', label: 'Customs Broker', role: 'Document review & Shipping Bill events', icon: FileCheck2, status: 'Reviewing', tone: 'info' as const },
  { id: 'port', label: 'Port / Destination', role: 'LEO & consolidated audit timeline', icon: Ship, status: 'Ready', tone: 'success' as const },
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

function IsometricControlDiorama() {
  const ref = useRef<HTMLDivElement>(null);
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const rotateX = useSpring(useTransform(my, [-0.5, 0.5], [7, -7]), { stiffness: 160, damping: 24 });
  const rotateY = useSpring(useTransform(mx, [-0.5, 0.5], [-9, 9]), { stiffness: 160, damping: 24 });

  const handleMove = (e: MouseEvent<HTMLDivElement>) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    mx.set((e.clientX - rect.left) / rect.width - 0.5);
    my.set((e.clientY - rect.top) / rect.height - 0.5);
  };

  const reset = () => {
    mx.set(0);
    my.set(0);
  };

  return (
    <div
      ref={ref}
      onMouseMove={handleMove}
      onMouseLeave={reset}
      className="relative select-none"
      style={{ perspective: 1200 }}
    >
      <motion.div
        style={{ rotateX, rotateY, transformStyle: 'preserve-3d' }}
        initial={{ opacity: 0, y: 20, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        className="relative rounded-2xl border border-slate-700/80 bg-gradient-to-br from-[#13203b] to-[#0b1324] p-5 shadow-[0_30px_70px_-15px_rgba(0,0,0,0.65)]"
      >
        {/* Subtle architectural grid */}
        <div
          className="pointer-events-none absolute inset-0 rounded-2xl opacity-20"
          style={{
            backgroundImage: 'linear-gradient(to right, rgba(148,163,184,0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.18) 1px, transparent 1px)',
            backgroundSize: '28px 28px',
          }}
        />

        {/* Header */}
        <div className="relative flex items-center justify-between border-b border-slate-700/70 pb-3.5" style={{ transform: 'translateZ(18px)' }}>
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-teal-500/15 text-teal-300 ring-1 ring-teal-400/30">
              <Compass className="size-4" />
            </span>
            <div>
              <p className="font-mono text-[11px] tracking-wider text-teal-300">SHP-EXPORT-CONTROL</p>
              <p className="text-sm font-semibold text-white">Interactive Multi-Partner Flow</p>
            </div>
          </div>
          <Badge tone="success" dot>Live sync</Badge>
        </div>

        {/* Isometric 3D Route SVG */}
        <div className="relative my-4 overflow-hidden rounded-xl border border-slate-800/90 bg-[#080f1d] p-4" style={{ transform: 'translateZ(26px)' }}>
          <svg viewBox="0 0 420 130" className="w-full" aria-label="Animated shipment route from Factory to Port">
            <defs>
              <linearGradient id="routeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#14b8a6" />
                <stop offset="50%" stopColor="#38bdf8" />
                <stop offset="100%" stopColor="#2dd4bf" />
              </linearGradient>
            </defs>
            {/* Base isometric path */}
            <path d="M 38 84 C 110 24, 175 110, 240 58 S 335 30, 382 72" fill="none" stroke="#1e293b" strokeWidth="4" strokeLinecap="round" />
            <motion.path
              d="M 38 84 C 110 24, 175 110, 240 58 S 335 30, 382 72"
              fill="none"
              stroke="url(#routeGrad)"
              strokeWidth="2.5"
              strokeDasharray="6 6"
              animate={{ strokeDashoffset: [24, 0] }}
              transition={{ repeat: Infinity, duration: 1.6, ease: 'linear' }}
            />
            {/* Isometric Node Blocks */}
            {[
              { x: 38, y: 84, label: 'Factory', fill: '#0f766e' },
              { x: 146, y: 66, label: 'Truck', fill: '#0369a1' },
              { x: 240, y: 58, label: 'CFS', fill: '#b45309' },
              { x: 320, y: 44, label: 'Broker', fill: '#0f766e' },
              { x: 382, y: 72, label: 'Port', fill: '#1e3a8a' },
            ].map((n, idx) => (
              <g key={n.label} transform={`translate(${n.x}, ${n.y})`}>
                {/* Isometric diamond base */}
                <motion.polygon
                  points="0,-13 16,-4 0,5 -16,-4"
                  fill={n.fill}
                  stroke="#94a3b8"
                  strokeOpacity="0.4"
                  strokeWidth="1"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.15 + idx * 0.08 }}
                />
                <polygon points="-16,-4 0,5 0,14 -16,5" fill="#0f172a" opacity="0.85" />
                <polygon points="16,-4 0,5 0,14 16,5" fill="#1e293b" opacity="0.9" />
                <text y="26" textAnchor="middle" fill="#cbd5e1" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                  {n.label}
                </text>
              </g>
            ))}
          </svg>
        </div>

        {/* Staggered Journey Nodes */}
        <div className="relative space-y-2" style={{ transform: 'translateZ(34px)' }}>
          {JOURNEY_NODES.map((node, i) => {
            const Icon = node.icon;
            return (
              <motion.div
                key={node.id}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.3, delay: 0.18 + i * 0.06 }}
                whileHover={{ x: 4 }}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#0b1324]/85 px-3.5 py-2.5 transition-colors hover:border-teal-500/40"
              >
                <div className="flex items-center gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-800/90 text-teal-300">
                    <Icon className="size-4" />
                  </span>
                  <div>
                    <p className="text-xs font-semibold text-white">{node.label}</p>
                    <p className="text-[11px] text-slate-400">{node.role}</p>
                  </div>
                </div>
                <Badge tone={node.tone}>{node.status}</Badge>
              </motion.div>
            );
          })}
        </div>
      </motion.div>
    </div>
  );
}

export function Landing() {
  const [tab, setTab] = useState<'control' | 'vault' | 'readiness'>('control');
  const [perm, setPerm] = useState({ broker: true, transporter: false, warehouse: true });
  const activeTab = TABS.find((t) => t.id === tab)!;
  const { scrollYProgress } = useScroll();
  const heroBgY = useTransform(scrollYProgress, [0, 0.3], [0, 40]);

  return (
    <div className="min-h-screen bg-[#faf9f6] text-[#0b1324]">
      {/* 1. Navigation */}
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-[#faf9f6]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/" aria-label="CargoSync home">
            <CargoSyncMark />
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-medium text-slate-600 md:flex" aria-label="Landing">
            <a href="#problem" className="transition hover:text-[#0b1324]">Why CargoSync</a>
            <a href="#workflow" className="transition hover:text-[#0b1324]">How it works</a>
            <a href="#features" className="transition hover:text-[#0b1324]">Control Room</a>
            <a href="#security" className="transition hover:text-[#0b1324]">Security</a>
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

      {/* 2. Hero + 3. Interactive 3D Isometric Logistics Diorama */}
      <section className="relative overflow-hidden border-b border-slate-200/80 bg-[#0b1324] text-white">
        <motion.div
          style={{ y: heroBgY }}
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(20,184,166,0.16),transparent_50%),radial-gradient(circle_at_bottom_left,rgba(180,83,9,0.08),transparent_45%)]"
        />
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-22">
          <div className="grid items-center gap-12 lg:grid-cols-[1.02fr_0.98fr]">
            <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45 }}>
              <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-teal-400/30 bg-teal-500/10 px-3 py-1 text-xs font-medium text-teal-200">
                <StatusDot tone="success" pulse />
                Shipment Control Room for MSME Exporters
              </div>
              <h1 className="font-display text-3xl leading-[1.1] font-bold tracking-tight text-white sm:text-5xl">
                One shared workspace for every export shipment.
              </h1>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
                CargoSync connects MSME exporters with road transporters, warehouses/CFS facilities, and customs brokers on the same live shipment record—without scattered WhatsApp threads or forced partner sign-ups.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to="/register">
                  <Button variant="teal" className="px-5 py-2.5 text-sm">
                    Start coordinating shipments <ArrowRight className="size-4" />
                  </Button>
                </Link>
                <Link to="/login">
                  <Button variant="secondary" className="border-slate-700 bg-slate-900/60 px-5 py-2.5 text-sm text-white hover:bg-slate-800">
                    Sign in to Exporter Portal
                  </Button>
                </Link>
              </div>
              <p className="mt-5 text-xs text-slate-400">
                Partners join via shipment-specific magic links and 6-digit email OTP. CargoSync does not file Shipping Bills or claim ICEGATE integration.
              </p>
            </motion.div>

            <IsometricControlDiorama />
          </div>
        </div>
      </section>

      {/* 4. The Problem & 5. Unified Solution */}
      <section id="problem" className="border-b border-slate-200/80 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.25 }}
              transition={{ duration: 0.35 }}
              className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs sm:p-8"
            >
              <p className="text-xs font-semibold tracking-wider text-amber-700 uppercase">The problem</p>
              <h2 className="mt-2 font-display text-2xl font-semibold text-[#0b1324]">
                Export shipments stall between disconnected tools.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                Exporters repeat the same cargo details across emails, phone calls, WhatsApp chats, and spreadsheets. Documents get overwritten, handovers go unacknowledged, and nobody shares one reliable timeline.
              </p>
              <ul className="mt-5 space-y-2.5 text-sm text-slate-700">
                <li className="flex items-start gap-2.5"><EyeOff className="mt-0.5 size-4 shrink-0 text-amber-600" /> Limited visibility once cargo leaves the factory gate</li>
                <li className="flex items-start gap-2.5"><FileText className="mt-0.5 size-4 shrink-0 text-amber-600" /> Invoices and packing lists re-sent across multiple threads</li>
                <li className="flex items-start gap-2.5"><Clock className="mt-0.5 size-4 shrink-0 text-amber-600" /> Delayed broker queries and unrecorded handover disputes</li>
              </ul>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.25 }}
              transition={{ duration: 0.35, delay: 0.08 }}
              className="rounded-2xl border border-teal-200 bg-teal-50/45 p-6 shadow-2xs sm:p-8"
            >
              <p className="text-xs font-semibold tracking-wider text-teal-800 uppercase">The CargoSync Control Room</p>
              <h2 className="mt-2 font-display text-2xl font-semibold text-[#0b1324]">
                Enter shipment details once. Coordinate every partner in one place.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-700">
                Each shipment has one source of truth. Invite your Transporter, Warehouse/CFS, and Customs Broker with scoped magic links—they update their own milestones and upload evidence directly to your timeline.
              </p>
              <ul className="mt-5 space-y-2.5 text-sm text-slate-800">
                <li className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal-700" /> Conditional milestones supporting factory or CFS stuffing</li>
                <li className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal-700" /> Explicit per-partner document sharing &amp; version history</li>
                <li className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal-700" /> Receiving-party handover acknowledgement &amp; dispute resolution</li>
              </ul>
            </motion.div>
          </div>
        </div>
      </section>

      {/* 6. How it works */}
      <section id="workflow" className="border-b border-slate-200/80 bg-white py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold tracking-wider text-teal-700 uppercase">Collaborative workflow</p>
            <h2 className="mt-2 font-display text-2xl font-semibold text-[#0b1324] sm:text-3xl">
              Every partner works on the same shipment—with zero extra accounts.
            </h2>
          </div>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { step: '01', title: 'Exporter', desc: 'Creates the shipment, checks readiness, uploads documents, and issues scoped partner links.' },
              { step: '02', title: 'Road Transporter', desc: 'Accepts assignment via OTP, proposes pickup, logs vehicle/driver details, and reports delivery handover.' },
              { step: '03', title: 'Warehouse / CFS', desc: 'Records gate-in, package count, condition, optional staging/stuffing, and container/seal handover.' },
              { step: '04', title: 'Customs Broker', desc: 'Reviews shared documents, raises queries, and reports Shipping Bill, assessment, and LEO milestones.' },
            ].map((item, idx) => (
              <motion.div
                key={item.step}
                initial={{ opacity: 0, y: 12 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.2 }}
                transition={{ duration: 0.3, delay: idx * 0.06 }}
                whileHover={{ y: -3 }}
                className="rounded-xl border border-slate-200 bg-[#faf9f6] p-5 transition-shadow hover:shadow-md"
              >
                <span className="font-mono text-xs font-semibold text-teal-700">{item.step}</span>
                <h3 className="mt-2 font-display text-base font-semibold text-[#0b1324]">{item.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{item.desc}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* 7. Product Showcase & 8. Interactive Document Permission Matrix */}
      <section id="features" className="border-b border-slate-200/80 py-16 sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-semibold tracking-wider text-teal-700 uppercase">Platform capabilities</p>
              <h2 className="mt-2 font-display text-2xl font-semibold text-[#0b1324] sm:text-3xl">
                Built for operational clarity, not decorative noise.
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
                  className={`cursor-pointer rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition ${
                    tab === t.id
                      ? 'border-[#0b1324] bg-[#0b1324] text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <div className="grid items-center gap-8 lg:grid-cols-2">
              <div>
                <h3 className="font-display text-xl font-semibold text-[#0b1324]">{activeTab.title}</h3>
                <p className="mt-2.5 text-sm leading-relaxed text-slate-600">{activeTab.desc}</p>
                <ul className="mt-5 space-y-2.5">
                  {activeTab.points.map((p) => (
                    <li key={p} className="flex items-start gap-2.5 text-sm text-slate-800">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal-700" />
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border border-slate-200 bg-[#faf9f6] p-5">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <span className="font-mono text-xs font-semibold text-slate-700">Interactive permission preview</span>
                  <Sparkles className="size-4 text-teal-700" />
                </div>
                <p className="mt-3 text-xs text-slate-500">Click to preview how CargoSync scopes document access per partner:</p>
                <div className="mt-3 space-y-2 text-xs">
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
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg bg-white p-3 text-left ring-1 ring-slate-200/80 transition hover:ring-teal-500/50"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">{title}</p>
                        <p className="text-[11px] text-slate-500">{sub}</p>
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

      {/* 9. Security & Controlled Access */}
      <section id="security" className="border-b border-slate-200/80 bg-[#0b1324] py-16 text-white sm:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold tracking-wider text-teal-300 uppercase">Security &amp; trust</p>
            <h2 className="mt-2 font-display text-2xl font-semibold text-white sm:text-3xl">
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
                <div key={s.title} className="rounded-xl border border-slate-800 bg-[#111c33] p-5">
                  <Icon className="size-5 text-teal-400" />
                  <h3 className="mt-3 font-display text-base font-semibold text-white">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-300">{s.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 10. CTA & 11. Footer */}
      <section className="py-16 sm:py-20">
        <div className="mx-auto max-w-3xl px-4 text-center sm:px-6">
          <h2 className="font-display text-2xl font-semibold text-[#0b1324] sm:text-3xl">
            Bring every export shipment into one control room.
          </h2>
          <p className="mt-3 text-sm text-slate-600 sm:text-base">
            Create an exporter account in seconds, enter your shipment once, and invite your logistics partners.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link to="/register">
              <Button className="px-6 py-2.5">Create exporter account <ArrowRight className="size-4" /></Button>
            </Link>
            <Link to="/login">
              <Button variant="secondary" className="px-6 py-2.5">Sign in</Button>
            </Link>
          </div>
        </div>
      </section>

      <footer className="border-t border-slate-200 bg-white py-8 text-xs text-slate-500">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 sm:px-6">
          <CargoSyncMark size="sm" />
          <p>
            For MSME exporters and their logistics partners. Not affiliated with CBIC, Indian Customs, or ICEGATE.{' '}
            <Link to="/privacy" className="underline hover:text-slate-800">Privacy notice</Link>
          </p>
        </div>
      </footer>
    </div>
  );
}
