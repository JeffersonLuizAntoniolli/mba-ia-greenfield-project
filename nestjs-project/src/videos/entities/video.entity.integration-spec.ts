import * as crypto from 'node:crypto';
import { openIsolatedPostgres } from '../../test/isolated-postgres';
import { Channel } from '../../channels/entities/channel.entity';
import { User } from '../../users/entities/user.entity';
import { VideoPersistence } from '../video-persistence';
import { Video, VideoStatus } from './video.entity';
import { VideoUpload, UploadStatus } from './video-upload.entity';
import { VideoOutbox } from './video-outbox.entity';

describe('video persistence (PostgreSQL)', () => {
  let fixture: Awaited<ReturnType<typeof openIsolatedPostgres>>;
  let drafts: VideoPersistence;
  beforeAll(async () => {
    fixture = await openIsolatedPostgres();
    await fixture.db.runMigrations();
    drafts = new VideoPersistence(fixture.db);
  });
  afterAll(async () => {
    await fixture?.close();
  });

  async function owner() {
    const nickname = crypto.randomUUID();
    const user = await fixture.db
      .getRepository(User)
      .save({ email: nickname + '@test.local', password: 'test' });
    const channel = await fixture.db
      .getRepository(Channel)
      .save({ user_id: user.id, nickname, name: nickname });
    return { sub: user.id, channel };
  }

  function session(video: Video, key: string) {
    return {
      video_id: video.id,
      channel_id: video.channel_id,
      idempotency_key: key,
      object_key: 'original/' + video.id,
      request_fingerprint: 'test-fingerprint',
      expected_bytes: '10000000000',
      expires_at: new Date(Date.now() + 86400000),
    };
  }

  it('derives the channel from JWT.sub and exposes a stable 22-character URL segment for each draft', async () => {
    const alice = await owner();
    const bob = await owner();
    const [first, second] = await Promise.all(
      [alice, bob].map((user) => drafts.createDraft(user, 'Mesmo título')),
    );
    expect(first.channel_id).toBe(alice.channel.id);
    expect(second.channel_id).toBe(bob.channel.id);
    expect(first.status).toBe(VideoStatus.Draft);
    expect(first.publicPath).toMatch(/^\/videos\/[A-Za-z0-9_-]{22}$/);
    expect(first.publicPath).not.toBe(second.publicPath);
    const repo = fixture.db.getRepository(Video);
    await repo.update(first.id, { title: 'Renomeado' });
    expect((await repo.findOneByOrFail({ id: first.id })).publicPath).toBe(
      first.publicPath,
    );
    await expect(
      drafts.createDraft({ sub: crypto.randomUUID() }, 'missing'),
    ).rejects.toMatchObject({ name: 'EntityNotFoundError' });
    await expect(
      repo.insert({ title: 'missing', channel_id: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('retries a UUID collision without modifying the existing video', async () => {
    const alice = await owner();
    const firstId = crypto.randomUUID();
    const nextId = crypto.randomUUID();
    await fixture.db
      .getRepository(Video)
      .insert({ id: firstId, channel_id: alice.channel.id, title: 'Original' });
    const ids = jest
      .spyOn(jest.requireActual<typeof crypto>('node:crypto'), 'randomUUID')
      .mockReturnValueOnce(firstId)
      .mockReturnValueOnce(nextId);
    try {
      const second = await drafts.createDraft(alice, 'Segundo');
      expect(second.id).toBe(nextId);
      expect(
        (await fixture.db.getRepository(Video).findOneByOrFail({ id: firstId }))
          .title,
      ).toBe('Original');
    } finally {
      ids.mockRestore();
    }
  });

  it('uses the caller transaction when persisting the draft and its session', async () => {
    const alice = await owner();
    await expect(
      fixture.db.transaction(async (manager) => {
        const draft = await drafts.createDraft(alice, 'Transaction', manager);
        await manager.insert(VideoUpload, {
          ...session(draft, 'invalid'),
          expected_bytes: '0',
        });
      }),
    ).rejects.toMatchObject({ code: '23514' });
    expect(
      await fixture.db
        .getRepository(Video)
        .countBy({ channel_id: alice.channel.id }),
    ).toBe(0);
  });

  it('allows one upload per draft and one idempotency key per owner, including concurrent inserts', async () => {
    const [alice, bob] = await Promise.all([owner(), owner()]);
    const [v1, v2, v3] = await Promise.all(
      [alice, alice, bob].map((x) => drafts.createDraft(x, 'upload')),
    );
    const uploads = fixture.db.getRepository(VideoUpload);
    const results = await Promise.allSettled(
      [v1, v2].map((v) => uploads.insert(session(v, 'key'))),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: '23505', constraint: 'uq_video_uploads_owner_key' },
    });
    await uploads.insert(session(v3, 'key'));
    const stored = await uploads.findOneByOrFail({ video_id: v3.id });
    expect(stored).toMatchObject({
      expected_bytes: '10000000000',
      status: UploadStatus.Open,
      storage_upload_id: null,
    });
    await expect(
      uploads.insert(session(v3, 'another-key')),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a mismatched owner, absent video and out-of-range byte counts', async () => {
    const [alice, bob] = await Promise.all([owner(), owner()]);
    const v = await drafts.createDraft(alice, 'owner');
    const row = session(v, 'key');
    const uploads = fixture.db.getRepository(VideoUpload);
    await expect(
      uploads.insert({ ...row, channel_id: bob.channel.id }),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      uploads.insert({ ...row, video_id: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: '23503' });
    for (const bytes of ['0', '10000000001']) {
      await expect(
        uploads.insert({ ...row, expected_bytes: bytes }),
      ).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('preserves media metadata and failure information through a database round-trip', async () => {
    const v = await drafts.createDraft(await owner(), 'metadata');
    const fields = {
      original_key: 'src',
      playback_key: 'mp4',
      thumbnail_key: 'jpg',
      size_bytes: '10000000000',
      duration_ms: '5000',
      width: 640,
      height: 480,
      container: 'mp4',
      video_codec: 'h264',
      audio_codec: 'aac',
      attempt_id: crypto.randomUUID(),
      status: VideoStatus.Error,
      failure_reason: 'INVALID_MEDIA',
    };
    const repo = fixture.db.getRepository(Video);
    await repo.update(v.id, fields);
    expect(await repo.findOneByOrFail({ id: v.id })).toMatchObject(fields);
  });

  it('stores a pending outbox event once per video, type and version', async () => {
    const v = await drafts.createDraft(await owner(), 'outbox');
    const repo = fixture.db.getRepository(VideoOutbox);
    const event = {
      video_id: v.id,
      event_type: 'video.upload.completed',
      version: 1,
    };
    const stored = await repo.save(event);
    expect(stored).toMatchObject({
      attempts: 0,
      sent_at: null,
    });
    expect(stored.created_at).toBeInstanceOf(Date);
    await expect(
      repo.insert({ ...event, id: crypto.randomUUID() }),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'uq_video_outbox_event',
    });
    await repo.insert({ ...event, id: crypto.randomUUID(), version: 2 });
    await expect(
      repo.insert({
        ...event,
        id: crypto.randomUUID(),
        video_id: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: '23503' });
  });
});
