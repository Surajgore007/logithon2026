import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { useAuth } from '@/context/auth';
import { Spinner } from '@/components/ui';
import { ExporterLayout } from '@/components/ExporterLayout';
import { Landing } from '@/pages/Landing';
import { Login, Register, ForgotPassword, ResetPassword, VerifyEmail } from '@/pages/auth/AuthPages';
import { Privacy } from '@/pages/Privacy';
import { DevOutbox } from '@/pages/DevOutbox';
import { Overview } from '@/pages/exporter/Overview';
import { ShipmentList } from '@/pages/exporter/ShipmentList';
import { ShipmentForm } from '@/pages/exporter/ShipmentForm';
import { ControlRoom } from '@/pages/exporter/ControlRoom';
import { CompanyProfile } from '@/pages/exporter/CompanyProfile';
import { BrokerInvite } from '@/pages/broker/BrokerInvite';
import { BrokerWorkspace } from '@/pages/broker/BrokerWorkspace';
import { TransporterWorkspacePage } from '@/pages/transporter/TransporterPages';
import { WarehouseWorkspacePage } from '@/pages/warehouse/WarehousePages';
import { ForwarderWorkspacePage } from '@/pages/forwarder/ForwarderPages';
import { TrackPage } from '@/pages/track/TrackPage';
import { AnalyticsPage } from '@/pages/exporter/AnalyticsPage';
import { IntegrationsPage } from '@/pages/exporter/IntegrationsPage';
import { MessagesPage } from '@/pages/exporter/MessagesPage';

function RequireExporter({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Spinner label="Checking your session…" />;
  if (!me) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return <>{children}</>;
}

function HomeGate() {
  const { me, loading } = useAuth();
  if (loading) return <Spinner label="Checking your session…" />;
  if (!me) return <Landing />;
  return <ExporterLayout />;
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/dev-outbox" element={<DevOutbox />} />

      {/* Customs Broker: invitation entry and the restricted workspace (cookie session, no exporter login). */}
      <Route path="/invite" element={<BrokerInvite />} />
      <Route path="/broker" element={<BrokerWorkspace />} />

      {/* Road transporter: no account – link entry with an emailed code, then a restricted one-assignment workspace. */}
      <Route path="/transport-invite" element={<BrokerInvite kind="transporter" />} />
      <Route path="/transport" element={<TransporterWorkspacePage />} />

      {/* Warehouse / CFS: no account – link entry with an emailed code, then a restricted one-assignment workspace. */}
      <Route path="/warehouse-invite" element={<BrokerInvite kind="warehouse" />} />
      <Route path="/warehouse" element={<WarehouseWorkspacePage />} />
      <Route path="/forwarder-invite" element={<BrokerInvite kind="forwarder" />} />
      <Route path="/forwarder" element={<ForwarderWorkspacePage />} />
      <Route path="/track" element={<TrackPage />} />

      <Route path="/" element={<HomeGate />}>
        <Route index element={<Overview />} />
      </Route>
      <Route
        element={
          <RequireExporter>
            <ExporterLayout />
          </RequireExporter>
        }
      >
        <Route path="/shipments" element={<ShipmentList />} />
        <Route path="/shipments/new" element={<ShipmentForm />} />
        <Route path="/shipments/:id" element={<ControlRoom />} />
        <Route path="/shipments/:id/edit" element={<ShipmentForm />} />
        <Route path="/messages" element={<MessagesPage />} />
        <Route path="/company" element={<CompanyProfile />} />
        <Route path="/insights" element={<AnalyticsPage />} />
        <Route path="/integrations" element={<IntegrationsPage />} />
      </Route>
      <Route path="*" element={<NotFound />} />
      </Routes>
    </MotionConfig>
  );
}

function NotFound() {
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center">
      <h1 className="text-lg font-semibold text-slate-900">Page not found</h1>
      <p className="mt-2 text-sm text-slate-600">
        The page you were looking for does not exist. <a className="underline" href="/">Go to the overview</a>.
      </p>
    </div>
  );
}
