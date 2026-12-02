import { randomUUID } from 'node:crypto';
import { MigrationInterface } from 'typeorm';
import { createTestDataSource } from './create-test-data-source';

// Earlier migrations qualify objects with "public", so schema isolation alone is insufficient.
export async function openIsolatedPostgres(
  migrations: (string | (new () => MigrationInterface))[] = [
    'src/database/migrations/*.ts',
  ],
) {
  const database = 'streamtube_spec_' + randomUUID().replaceAll('-', '');
  const admin = createTestDataSource([], { synchronize: false });
  const db = createTestDataSource([], { synchronize: false });
  db.setOptions({ database, entities: ['src/**/*.entity.ts'], migrations });
  await admin.initialize();
  const runner = admin.createQueryRunner();
  let created = false;

  async function close() {
    try {
      if (db.isInitialized) await db.destroy();
      if (created) await runner.dropDatabase(database);
    } finally {
      await runner.release();
      await admin.destroy();
    }
  }

  try {
    await runner.createDatabase(database);
    created = true;
    await db.initialize();
    return { db, close };
  } catch (error) {
    await close();
    throw error;
  }
}
