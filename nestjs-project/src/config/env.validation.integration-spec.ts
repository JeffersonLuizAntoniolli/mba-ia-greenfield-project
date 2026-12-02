import { envValidationSchema } from './env.validation';

const requiredEnv = {
  S3_BUCKET: 'test-videos',
  S3_ENDPOINT: 'http://minio:9000',
  S3_PUBLIC_ENDPOINT: 'http://127.0.0.1:9000',
  S3_ACCESS_KEY: 'test-user',
  S3_SECRET_KEY: 'only-for-tests',
  REDIS_HOST: 'redis',
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('video infrastructure configuration', () => {
  it.each([
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_BUCKET',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'REDIS_HOST',
  ])('requires %s', (key) => {
    expect(validate({ [key]: '' }).error?.message).toContain(key);
  });
  it.each([
    ['S3_PUBLIC_ENDPOINT', 'ftp://storage'],
    ['REDIS_PORT', '65536'],
  ])('rejects invalid %s', (key, value) => {
    expect(validate({ [key]: value }).error?.message).toContain(key);
  });
});

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    expect((result.value as { SWAGGER_ENABLED: string }).SWAGGER_ENABLED).toBe(
      'false',
    );
  });
});
