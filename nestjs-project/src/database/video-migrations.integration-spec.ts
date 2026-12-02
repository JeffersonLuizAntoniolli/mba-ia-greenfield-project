import { openIsolatedPostgres } from '../test/isolated-postgres';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';

it('applies, reverts and reapplies only the video migration while preserving the existing channel and user', async () => {
  const { db, close } = await openIsolatedPostgres();
  try {
    const migrations = await db.runMigrations();
    expect(migrations.at(-1)?.name).toBe(
      'VideoProcessingAttempts1796169623583',
    );
    const user = await db
      .getRepository(User)
      .save({ email: 'migration@test.local', password: 'fixture' });
    const channel = await db
      .getRepository(Channel)
      .save({ user_id: user.id, name: 'base', nickname: 'base' });
    const listTables = async () =>
      (
        await db.query<{ tablename: string }[]>(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
        )
      ).map((row) => row.tablename);
    const allTables = await listTables();
    const videoTables = ['video_outbox', 'video_uploads', 'videos'];
    expect(allTables).toEqual(expect.arrayContaining(videoTables));
    await db.undoLastMigration();
    await db.undoLastMigration();
    await db.undoLastMigration();
    expect(await listTables()).toEqual(
      allTables.filter((t) => !videoTables.includes(t)),
    );
    expect(
      await db.query<{ typname: string }[]>(
        "SELECT typname FROM pg_type WHERE typname IN ('video_status','video_upload_status')",
      ),
    ).toHaveLength(0);
    expect((await db.runMigrations()).map((m) => m.name)).toEqual([
      'CreateVideoPersistence1796167800000',
      'RecordVideoCompletionParts1796169000000',
      'VideoProcessingAttempts1796169623583',
    ]);
    expect(await listTables()).toEqual(allTables);
    expect(
      await db.getRepository(Channel).findOneByOrFail({ id: channel.id }),
    ).toMatchObject({ user_id: user.id, nickname: 'base' });
    expect(
      await db.getRepository(User).findOneByOrFail({ id: user.id }),
    ).toMatchObject({ email: user.email });
    const indexes = await db.query<{ indexname: string; indexdef: string }[]>(
      "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND indexname IN ('idx_videos_channel','idx_video_outbox_pending') ORDER BY indexname",
    );
    expect(indexes).toHaveLength(2);
    expect(indexes[0].indexdef).toContain('WHERE (sent_at IS NULL)');
    // A migration matching the registered entity metadata generates no follow-up DDL.
    expect(
      (await db.driver.createSchemaBuilder().log()).upQueries,
    ).toHaveLength(0);
  } finally {
    await close();
  }
}, 30000);
