import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordVideoCompletionParts1796169000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE video_uploads ADD COLUMN completion_parts jsonb',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE video_uploads DROP COLUMN completion_parts',
    );
  }
}
