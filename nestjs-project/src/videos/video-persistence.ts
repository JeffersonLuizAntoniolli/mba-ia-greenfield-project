import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { JwtPayload } from '../auth/auth.types';
import { Channel } from '../channels/entities/channel.entity';
import { Video } from './entities/video.entity';

@Injectable()
export class VideoPersistence {
  constructor(private readonly dataSource: DataSource) {}

  async createDraft(
    owner: Pick<JwtPayload, 'sub'>,
    title: string,
    manager = this.dataSource.manager,
  ): Promise<Video> {
    const channel = await manager.findOneByOrFail(Channel, {
      user_id: owner.sub,
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = randomUUID();
      const result = await manager
        .createQueryBuilder()
        .insert()
        .into(Video)
        .values({ id, channel_id: channel.id, title })
        .orIgnore()
        .returning('id')
        .execute();
      if ((result.raw as { id: string }[]).length) {
        return manager.findOneByOrFail(Video, { id });
      }
    }
    throw new Error('Could not allocate a unique video ID');
  }
}
