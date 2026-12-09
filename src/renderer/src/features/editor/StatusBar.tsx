import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { BinaryStatus, FfmpegStatus } from '../../../../shared/ffmpeg';
import { call } from '../../state/store';
import { JobsIndicator } from './JobsIndicator';

function describe(name: string, status: BinaryStatus): string {
  return status.found ? `${name} ${status.version}` : `${name} not found`;
}

export function StatusBar(): ReactElement {
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);

  useEffect(() => {
    void call('ffmpeg:getStatus', {}).then((result) => {
      if (result.ok) {
        setFfmpeg(result.value);
      }
    });
  }, []);

  const locate = async (): Promise<void> => {
    const result = await call('ffmpeg:chooseDir', {});
    if (result.ok) {
      setFfmpeg(result.value);
    }
  };

  const ready = ffmpeg !== null && ffmpeg.ffmpeg.found && ffmpeg.ffprobe.found;

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-neutral-800 px-3 text-xs text-neutral-500">
      <JobsIndicator />
      <span className="flex-1" />
      {ffmpeg === null ? (
        <span>Checking FFmpeg…</span>
      ) : (
        <>
          <span
            data-testid="ffmpeg-status"
            className={ready ? 'text-neutral-500' : 'text-amber-400'}
            title={
              ffmpeg.ffmpeg.found
                ? ffmpeg.ffmpeg.path
                : `Searched: ${ffmpeg.ffmpeg.searched.join(', ')}`
            }
          >
            {describe('FFmpeg', ffmpeg.ffmpeg)} · {describe('FFprobe', ffmpeg.ffprobe)}
          </span>
          {ready ? null : (
            <>
              <span className="text-neutral-600">Install with: brew install ffmpeg</span>
              <button
                type="button"
                className="text-sky-400 hover:text-sky-300"
                onClick={() => void locate()}
              >
                Locate FFmpeg…
              </button>
            </>
          )}
        </>
      )}
    </footer>
  );
}
