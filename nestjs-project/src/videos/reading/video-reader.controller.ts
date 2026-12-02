import { Controller, Get, Headers, Param, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../../auth/auth.types';
import { VideoReader } from './video-reader';
import { Throttle } from '@nestjs/throttler';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideoReaderController {
  constructor(private readonly reader: VideoReader) {}
  @Get(':id')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({
    summary: 'Read your video status, metadata and stable media links',
  })
  @ApiResponse({
    status: 200,
    description:
      'Owner-only status. Media links and metadata are null before READY.',
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or owned by another channel',
  })
  status(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'private, no-store');
    return this.reader.status(user.sub, id);
  }
  @Get(':id/thumbnail')
  @ApiResponse({
    status: 200,
    description: 'JPEG thumbnail',
    schema: { type: 'string', format: 'binary' },
  })
  thumbnail(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.send(user.sub, id, 'thumbnail', undefined, req, res);
  }
  @Get(':id/stream')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiResponse({
    status: 200,
    description: 'Full MP4 playback',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiResponse({
    status: 206,
    description: 'Single byte range',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiResponse({
    status: 416,
    description: 'Unsatisfiable range, Content-Range bytes */size',
  })
  stream(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Headers('range') range: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.send(user.sub, id, 'stream', range, req, res);
  }
  @Get(':id/download')
  @ApiResponse({
    status: 200,
    description: 'Unmodified original MP4 attachment',
    schema: { type: 'string', format: 'binary' },
  })
  download(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.send(user.sub, id, 'download', undefined, req, res);
  }
  private async send(
    sub: string,
    id: string,
    kind: 'thumbnail' | 'stream' | 'download',
    range: string | undefined,
    req: Request,
    res: Response,
  ) {
    const abort = new AbortController();
    const disconnected = () => {
      if (!res.writableFinished) abort.abort();
    };
    req.once('aborted', disconnected);
    res.once('close', disconnected);
    try {
      const media = await this.reader.media(sub, id, kind, range, abort.signal);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (media.invalidRange) {
        res.setHeader('Content-Range', 'bytes */' + media.size);
        res.status(416).json({
          statusCode: 416,
          error: 'INVALID_RANGE',
          message: 'Range not satisfiable',
        });
        return;
      }
      const { object, interval, size } = media;
      res.status(interval ? 206 : 200);
      res.setHeader('Content-Type', media.type);
      res.setHeader('Content-Length', object.ContentLength!);
      if (kind === 'stream') res.setHeader('Accept-Ranges', 'bytes');
      if (interval)
        res.setHeader(
          'Content-Range',
          'bytes ' + interval.start + '-' + interval.end + '/' + size,
        );
      if (kind === 'download')
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="video-' + id + '.mp4"',
        );
      await pipeline(object.Body as Readable, res, { signal: abort.signal });
    } catch (error) {
      if (!abort.signal.aborted && !res.headersSent && !res.destroyed)
        throw error;
      if (!res.destroyed) res.destroy();
    } finally {
      req.off('aborted', disconnected);
      res.off('close', disconnected);
    }
  }
}
