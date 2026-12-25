// Makes a video small enough to share before it leaves the device. This also removes its location and other details.
import { BlobSource, BufferTarget, Conversion, Input, MATROSKA, MP4, Mp4OutputFormat, Output, QTFF, Quality, WEBM, type ConversionVideoOptions, type InputVideoTrack } from 'mediabunny';
import { MAX_VIDEO_MB } from '../../shared/api.ts';

const LONG_SIDE = 960;
const BITRATE = 900_000; // about 8 MB for a minute, sound included
const LOWEST_BITRATE = 250_000;
const MAX_BYTES = MAX_VIDEO_MB * 1048576;

/** How to re-encode a video, or no options at all if it is small already and can be copied as it is. */
async function options(track: InputVideoTrack, bytes: number, seconds: number): Promise<ConversionVideoOptions> {
  const [width, height, codec] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight(), track.getCodec()]);
  const long = Math.max(width, height);
  if (codec === 'avc' && long <= 1280 && (bytes * 8) / seconds < BITRATE * 1.5) return {};
  const scale = Math.min(1, LONG_SIDE / long);
  const { averagePacketRate } = await track.computePacketStats(100);
  // A long video gets a lower quality, so that it still fits. Sound takes a share of the space too.
  const room = (MAX_BYTES * 0.85 * 8) / seconds - 160_000;
  return {
    codec: 'avc',
    width: Math.round((width * scale) / 2) * 2,
    height: Math.round((height * scale) / 2) * 2,
    fit: 'fill',
    ...(averagePacketRate > 33 ? { frameRate: 30 } : {}),
    quality: new Quality({ bitrate: Math.round(Math.max(LOWEST_BITRATE, Math.min(BITRATE, room))) }),
  };
}

async function convert(file: File, reencode: boolean, onProgress: (share: number) => void, signal: AbortSignal): Promise<Blob | null> {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });
  const target = new BufferTarget();
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return null;
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target }),
      tracks: 'primary',
      tags: {},
      showWarnings: false,
      video: reencode ? await options(video, file.size, await input.computeDuration()) : {},
    });
    if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.type === 'video')) return null;
    conversion.onProgress = onProgress;
    const stop = () => void conversion.cancel();
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      await conversion.execute();
    } finally {
      signal.removeEventListener('abort', stop);
    }
    return new Blob([target.buffer!], { type: 'video/mp4' });
  } catch (e) {
    signal.throwIfAborted();
    console.warn('The video could not be converted:', e);
    return null;
  } finally {
    input.dispose();
  }
}

/** Returns the smallest version this device can make, down to the original where it can't convert at all. */
export async function shrink(file: File, onProgress: (share: number) => void, signal: AbortSignal): Promise<Blob> {
  const small = (await convert(file, true, onProgress, signal)) ?? (file.size <= MAX_BYTES ? await convert(file, false, onProgress, signal) : null) ?? file;
  if (small.size <= MAX_BYTES) return small;
  throw new Error(small === file
    ? `This device can't shrink that video, and the limit is ${MAX_VIDEO_MB} MB. Try a shorter clip.`
    : 'That video is too long. Try a shorter clip.');
}
