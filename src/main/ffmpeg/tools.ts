import { appError } from '../../shared/errors';
import type { FfmpegStatus } from '../../shared/ffmpeg';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { MediaTools } from '../media/media-service';
import { getFfmpegStatus } from './discovery';

/** Caches FFmpeg discovery; call `invalidate()` after the configured folder changes. */
export class FfmpegTools {
  private cached: Promise<FfmpegStatus> | null = null;

  constructor(private readonly configuredDir: () => string | null) {}

  status(): Promise<FfmpegStatus> {
    this.cached ??= getFfmpegStatus(this.configuredDir());
    return this.cached;
  }

  invalidate(): void {
    this.cached = null;
  }

  async tools(): Promise<Result<MediaTools>> {
    const status = await this.status();
    if (!status.ffmpeg.found || !status.ffprobe.found) {
      this.invalidate(); // re-check next time, in case it was installed meanwhile
      return err(
        appError(
          'NOT_FOUND',
          'FFmpeg and FFprobe are needed for media. Install with "brew install ffmpeg", or use "Locate FFmpeg…".',
        ),
      );
    }
    return ok({ ffmpeg: status.ffmpeg.path, ffprobe: status.ffprobe.path });
  }
}
