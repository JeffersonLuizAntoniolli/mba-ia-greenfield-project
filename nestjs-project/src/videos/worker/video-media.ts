import { Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

const exec = promisify(execFile);
export class InvalidMedia extends Error {
  constructor() {
    super('INVALID_MEDIA');
  }
}
interface Probe {
  format?: {
    format_name?: string;
    duration?: string;
    tags?: { major_brand?: string };
  };
  streams?: {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    duration?: string;
  }[];
}
export interface MediaMetadata {
  duration_ms: string;
  width: number;
  height: number;
  container: string;
  video_codec: string;
  audio_codec: string | null;
}
export function metadataFromProbe(probe: Probe): MediaMetadata {
  const streams = probe.streams ?? [];
  const videos = streams.filter((s) => s.codec_type === 'video');
  const audio = streams.filter((s) => s.codec_type === 'audio');
  const video = videos[0];
  const duration = Number(video?.duration ?? probe.format?.duration);
  const brand = probe.format?.tags?.major_brand?.trim();
  if (
    !probe.format?.format_name?.split(',').includes('mp4') ||
    !brand ||
    !/^(isom|iso[2-9]|avc1|mp4[12]|M4V|MSNV)$/.test(brand) ||
    videos.length !== 1 ||
    audio.length > 1 ||
    streams.length !== videos.length + audio.length ||
    video?.codec_name !== 'h264' ||
    (audio.length > 0 && audio[0].codec_name !== 'aac') ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isInteger(video.width) ||
    !Number.isInteger(video.height) ||
    video.width! <= 0 ||
    video.height! <= 0
  )
    throw new InvalidMedia();
  return {
    duration_ms: String(Math.round(duration * 1000)),
    width: video.width!,
    height: video.height!,
    container: 'mp4',
    video_codec: 'h264',
    audio_codec: audio[0]?.codec_name ?? null,
  };
}

@Injectable()
export class VideoMedia {
  async command(
    binary: 'ffmpeg' | 'ffprobe',
    args: string[],
    timeout = 30 * 60 * 1000,
  ) {
    try {
      return (
        await exec(binary, args, {
          timeout,
          killSignal: 'SIGKILL',
          maxBuffer: 2 * 1024 * 1024,
        })
      ).stdout;
    } catch (error) {
      const e = error as NodeJS.ErrnoException & {
        killed?: boolean;
        stderr?: string;
      };
      if (e.killed) throw new Error('PROCESSING_TIMEOUT');
      if (
        typeof e.code === 'string' ||
        /No space left|Cannot allocate memory/.test(e.stderr ?? '')
      )
        throw new Error('PROCESSING_FAILED');
      throw new InvalidMedia();
    }
  }

  async inspect(path: string) {
    const json = await this.command(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-show_streams',
        '-show_format',
        '-of',
        'json',
        path,
      ],
      60000,
    );
    try {
      return metadataFromProbe(JSON.parse(json) as Probe);
    } catch {
      throw new InvalidMedia();
    }
  }

  async prepare(input: string, directory: string, size: number) {
    const metadata = await this.inspect(input);
    // Decode every packet before publishing; a readable header alone is insufficient.
    await this.command('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-err_detect',
      'explode',
      '-threads',
      '1',
      '-protocol_whitelist',
      'file',
      '-i',
      input,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-f',
      'null',
      '-',
    ]);
    const playback = join(directory, 'playback.mp4');
    const thumbnail = join(directory, 'thumbnail.jpg');
    await this.command('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-protocol_whitelist',
      'file',
      '-i',
      input,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c',
      'copy',
      '-map_metadata',
      '-1',
      '-movflags',
      '+faststart',
      '-fs',
      String(Math.ceil(size * 1.1) + 16777216),
      playback,
    ]);
    const output = await this.inspect(playback);
    if (
      Math.abs(Number(output.duration_ms) - Number(metadata.duration_ms)) > 100
    )
      throw new InvalidMedia();
    await this.command('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-threads',
      '1',
      '-protocol_whitelist',
      'file',
      '-i',
      playback,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      "scale='min(640,iw)':-2",
      '-threads',
      '1',
      '-q:v',
      '2',
      thumbnail,
    ]);
    await this.command(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-protocol_whitelist',
        'file',
        '-i',
        thumbnail,
        '-frames:v',
        '1',
        '-f',
        'null',
        '-',
      ],
      60000,
    );
    return { metadata, playback, thumbnail };
  }
}
