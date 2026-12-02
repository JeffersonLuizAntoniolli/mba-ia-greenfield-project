import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideoPersistence1796167800000 implements MigrationInterface {
  name = 'CreateVideoPersistence1796167800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."video_status" AS ENUM('DRAFT', 'PROCESSING', 'READY', 'ERROR')`,
    );
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "channel_id" uuid NOT NULL, "title" text NOT NULL, "status" "public"."video_status" NOT NULL DEFAULT 'DRAFT', "original_key" text, "playback_key" text, "thumbnail_key" text, "size_bytes" bigint, "duration_ms" bigint, "width" integer, "height" integer, "container" text, "video_codec" text, "audio_codec" text, "failure_reason" text, "attempt_id" uuid, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "uq_videos_id_channel" UNIQUE ("id", "channel_id"), CONSTRAINT "PK_e4c86c0cf95aff16e9fb8220f6b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_videos_channel" ON "videos" ("channel_id") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."video_upload_status" AS ENUM('OPEN', 'COMPLETED', 'EXPIRED')`,
    );
    await queryRunner.query(
      `CREATE TABLE "video_uploads" ("video_id" uuid NOT NULL, "channel_id" uuid NOT NULL, "idempotency_key" text NOT NULL, "request_fingerprint" text NOT NULL, "storage_upload_id" text, "object_key" text NOT NULL, "expected_bytes" bigint NOT NULL, "status" "public"."video_upload_status" NOT NULL DEFAULT 'OPEN', "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "uq_video_uploads_owner_key" UNIQUE ("channel_id", "idempotency_key"), CONSTRAINT "ck_video_uploads_bytes" CHECK ("expected_bytes" BETWEEN 1 AND 10000000000), CONSTRAINT "PK_06a943c51e95702c3e84693180f" PRIMARY KEY ("video_id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "video_outbox" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "video_id" uuid NOT NULL, "event_type" text NOT NULL, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "sent_at" TIMESTAMP WITH TIME ZONE, "attempts" integer NOT NULL DEFAULT '0', CONSTRAINT "uq_video_outbox_event" UNIQUE ("video_id", "event_type", "version"), CONSTRAINT "ck_video_outbox_version" CHECK ("version" > 0), CONSTRAINT "ck_video_outbox_attempts" CHECK ("attempts" >= 0), CONSTRAINT "PK_2fba1b26c33e06c1f663e665782" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_video_outbox_pending" ON "video_outbox" ("created_at") WHERE "sent_at" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_uploads" ADD CONSTRAINT "FK_604a632324eb36427637dffcdea" FOREIGN KEY ("video_id", "channel_id") REFERENCES "videos"("id","channel_id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_outbox" ADD CONSTRAINT "FK_d6292c33c3a7a99c25b01b661ea" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "video_outbox" DROP CONSTRAINT "FK_d6292c33c3a7a99c25b01b661ea"`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_uploads" DROP CONSTRAINT "FK_604a632324eb36427637dffcdea"`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_video_outbox_pending"`);
    await queryRunner.query(`DROP TABLE "video_outbox"`);
    await queryRunner.query(`DROP TABLE "video_uploads"`);
    await queryRunner.query(`DROP TYPE "public"."video_upload_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_videos_channel"`);
    await queryRunner.query(`DROP TABLE "videos"`);
    await queryRunner.query(`DROP TYPE "public"."video_status"`);
  }
}
