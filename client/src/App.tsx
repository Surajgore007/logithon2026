import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuth } from '@/context/auth';
import { Layout } from '@/components/Layout';
import { Spinner } from '@/components/ui';
import { LoginPage, RegisterPage } from '@/pages/Auth';
import { DashboardPage } from '@/pages/Dashboard';
import { DirectoryPage } from '@/pages/Directory';
import { ProviderProfilePage } from '@/pages/ProviderProfile';
import { RequestsPage } from '@/pages/Requests';
import { RequestNewPage } from '@/pages/RequestNew';
import { RequestDetailPage } from '@/pages/RequestDetail';
import { ShipmentsPage } from '@/pages/Shipments';
import { ShipmentNewPage } from '@/pages/ShipmentNew';
import { ShipmentDetailPage } from '@/pages/shipment/ShipmentDetail';
import { TasksPage } from '@/pages/Tasks';
import { MessagesPage } from '@/pages/Messages';
import { NotificationsPage } from '@/pages/Notifications';
import { IntegrationsPage } from '@/pages/Integrations';
import { SettingsPage } from '@/pages/Settings';
import { AdminPage } from '@/pages/Admin';
import { GuestTaskPage } from '@/pages/GuestTask';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading, token } = useAuth();
  const location = useLocation();
  if (loading || (token && !user)) return <Spinner label="Loading your workspace…" />;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/guest/:token" element={<GuestTaskPage />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="directory" element={<DirectoryPage />} />
        <Route path="directory/:id" element={<ProviderProfilePage />} />
        <Route path="requests" element={<RequestsPage />} />
        <Route path="requests/new" element={<RequestNewPage />} />
        <Route path="requests/:id" element={<RequestDetailPage />} />
        <Route path="shipments" element={<ShipmentsPage />} />
        <Route path="shipments/new" element={<ShipmentNewPage />} />
        <Route path="shipments/:id" element={<ShipmentDetailPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="messages" element={<MessagesPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="integrations" element={<IntegrationsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="admin" element={<AdminPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
