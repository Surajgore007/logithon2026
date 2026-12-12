import { useState } from 'react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import type { Task } from '@/lib/types';
import { Card, Empty, ErrorBox, PageHeader, Select, Spinner, Tabs } from '@/components/ui';
import { TaskList } from '@/components/TaskList';

export function TasksPage() {
  const { isExporter } = useAuth();
  const [status, setStatus] = useState('open');
  const [scope, setScope] = useState(isExporter ? 'created_by_me' : 'assigned_to_me');
  const { data, loading, error, reload } = useApi<Task[]>(`/tasks?scope=${scope}${status ? `&status=${status}` : ''}`, { live: (e) => e.type.startsWith('task') || e.type.startsWith('milestone') });

  return (
    <>
      <PageHeader
        title="Tasks"
        subtitle={isExporter ? 'Everything your partners are working on across shipments' : 'Activities assigned to your team across all exporters'}
        actions={
          isExporter && (
            <Select
              className="w-56"
              options={[
                { value: 'created_by_me', label: 'Tasks on my shipments' },
                { value: 'assigned_to_me', label: 'Assigned to my team' },
              ]}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            />
          )
        }
      />
      <Tabs
        tabs={[
          { id: 'open', label: 'Open' },
          { id: 'overdue', label: 'Overdue' },
          { id: 'blocked', label: 'Blocked' },
          { id: 'completed', label: 'Completed' },
          { id: '', label: 'All' },
        ]}
        value={status}
        onChange={setStatus}
      />
      <Card className="mt-4" bodyClass="p-0">
        <ErrorBox error={error} />
        {loading && !data ? <Spinner /> : data?.length ? <TaskList tasks={data} showShipment ownerView={scope === 'created_by_me'} onChanged={reload} /> : <Empty title="No tasks here" />}
      </Card>
    </>
  );
}
