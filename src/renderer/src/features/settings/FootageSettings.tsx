import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { call } from '../../state/store';

/** Work the app does on new footage by itself. */
export function FootageSettings(): ReactElement {
  const [analyse, setAnalyse] = useState<boolean | null>(null);

  useEffect(() => {
    void call('settings:get', {}).then((result) => {
      if (result.ok) {
        setAnalyse(result.value.analyseOnImport);
      }
    });
  }, []);

  return (
    <section aria-label="Footage" className="mt-4 text-xs text-neutral-300">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Footage
      </h3>
      <label className="flex items-center gap-2 py-0.5">
        <input
          type="checkbox"
          disabled={analyse === null}
          checked={analyse ?? false}
          onChange={(event) => {
            const value = event.target.checked;
            setAnalyse(value);
            void call('settings:update', { analyseOnImport: value }).then((result) => {
              if (!result.ok) {
                setAnalyse(!value);
              }
            });
          }}
        />
        Analyse shots on import
      </label>
      <p className="mt-0.5 text-neutral-500">
        Finds shots, movement and sharpness in new clips straight away, on this Mac (free). It keeps
        the processor busy for a while after a big import. Off: analyse clips when you need them
        (right-click › Analyse shots, or select several first).
      </p>
    </section>
  );
}
