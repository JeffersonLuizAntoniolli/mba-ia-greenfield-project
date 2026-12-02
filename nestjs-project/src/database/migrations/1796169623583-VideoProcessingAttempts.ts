import { MigrationInterface, QueryRunner } from 'typeorm';

export class VideoProcessingAttempts1796169623583 implements MigrationInterface {
  name = 'VideoProcessingAttempts1796169623583';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" ADD "processing_attempts" integer NOT NULL DEFAULT '0'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP COLUMN "processing_attempts"`,
    );
  }
}
