import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { APP_NAME } from '../../../../shared/app-info';
import type { RecentProject } from '../../../../shared/model/project';
import { newProject, openProject } from '../../state/actions';
import { call } from '../../state/store';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function ProjectPicker(): ReactElement {
  const [recents, setRecents] = useState<readonly RecentProject[]>([]);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    void call('recents:list', {}).then((result) => {
      if (active && result.ok) {
        setRecents(result.value);
      }
    });
    return () => {
      active = false;
    };
  }, [revision]);

  const remove = async (path: string): Promise<void> => {
    await call('recents:remove', { path });
    setRevision((value) => value + 1);
  };

  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <div className="w-full max-w-xl">
        <h1 className="text-2xl font-semibold tracking-tight">{APP_NAME}</h1>
        <p className="mt-1 text-sm text-neutral-500">Create a project or open an existing one.</p>

        <div className="mt-6 flex gap-3">
          <button
            type="button"
            className="rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-white"
            onClick={() => void newProject()}
          >
            New Project…
          </button>
          <button
            type="button"
            className="rounded-md border border-neutral-700 px-4 py-2 text-sm font-medium hover:bg-neutral-900"
            onClick={() => void openProject()}
          >
            Open Project…
          </button>
        </div>

        <section className="mt-10" aria-labelledby="recent-heading">
          <h2
            id="recent-heading"
            className="text-xs font-semibold tracking-wide text-neutral-500 uppercase"
          >
            Recent projects
          </h2>
          {recents.length === 0 ? (
            <p className="mt-3 text-sm text-neutral-600">No recent projects yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-800 rounded-md border border-neutral-800">
              {recents.map((recent) => (
                <li key={recent.path} className="flex items-center gap-3 px-3 py-2">
                  <button
                    type="button"
                    disabled={!recent.available}
                    aria-label={`Open ${recent.name}`}
                    title={recent.path}
                    className="min-w-0 flex-1 text-left disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => void call('project:openRecent', { path: recent.path })}
                  >
                    <span className="block truncate text-sm font-medium">{recent.name}</span>
                    <span className="block truncate text-xs text-neutral-500">{recent.path}</span>
                  </button>
                  <span className="shrink-0 text-xs text-neutral-500">
                    {recent.available ? formatDate(recent.lastOpenedAt) : 'Missing'}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 text-xs text-neutral-500 hover:text-neutral-200"
                    aria-label={`Remove ${recent.name} from recent projects`}
                    onClick={() => void remove(recent.path)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
