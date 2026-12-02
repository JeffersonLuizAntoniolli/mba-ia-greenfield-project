import {
  Body,
  Controller,
  Get,
  Headers,
  Header,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { JwtPayload } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import {
  StartUploadDto,
  SignPartsDto,
  UploadSessionDto,
  SignedPartsDto,
  ConfirmedPartsDto,
  CompleteUploadDto,
  AcceptedUploadDto,
} from './upload.dto';
import { VideoCompletionService } from './video-completion.service';
import { VideoUploadsService } from './video-uploads.service';
import { Throttle } from '@nestjs/throttler';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideoUploadsController {
  constructor(
    private readonly uploads: VideoUploadsService,
    private readonly completion: VideoCompletionService,
  ) {}

  @Post(':id/upload/complete')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Complete the multipart upload and schedule processing',
  })
  @ApiResponse({ status: 202, type: AcceptedUploadDto })
  @ApiResponse({
    status: 409,
    description: 'Part manifest mismatch or incompatible video state',
  })
  @ApiResponse({ status: 410, description: 'Upload expired' })
  complete(
    @CurrentUser() owner: JwtPayload,
    @Param('id') id: string,
    @Body() input: CompleteUploadDto,
  ) {
    return this.completion.complete(owner.sub, id, input.parts);
  }

  @Post('uploads')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Create or recover a multipart upload session' })
  @ApiResponse({
    status: 201,
    type: UploadSessionDto,
    description: 'Draft created; Location identifies the video',
  })
  @ApiResponse({
    status: 200,
    description: 'Same session recovered',
    type: UploadSessionDto,
  })
  @ApiResponse({
    status: 409,
    description: 'Idempotency key already used with different parameters',
  })
  async start(
    @CurrentUser() owner: JwtPayload,
    @Headers('idempotency-key') key: string | undefined,
    @Body() input: StartUploadDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { created, body } = await this.uploads.start(owner.sub, key, input);
    res.status(created ? 201 : 200).setHeader('Location', '/videos/' + body.id);
    return body;
  }

  @Post(':id/upload/parts')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign multipart PUT requests for this draft' })
  @ApiResponse({ status: 200, type: SignedPartsDto })
  sign(
    @CurrentUser() owner: JwtPayload,
    @Param('id') id: string,
    @Body() input: SignPartsDto,
  ) {
    return this.uploads.sign(owner.sub, id, input.partNumbers);
  }

  @Get(':id/upload/parts')
  @Header('Cache-Control', 'private, no-store')
  @ApiResponse({ status: 200, type: ConfirmedPartsDto })
  @ApiOperation({
    summary: 'List confirmed parts and ETags for upload resumption',
  })
  list(@CurrentUser() owner: JwtPayload, @Param('id') id: string) {
    return this.uploads.list(owner.sub, id);
  }
}
