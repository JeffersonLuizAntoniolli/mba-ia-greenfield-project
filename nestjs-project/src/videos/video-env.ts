import * as Joi from 'joi';

const endpoint = Joi.string()
  .uri({ scheme: ['http', 'https'] })
  .required();

export const videoEnv = {
  S3_ENDPOINT: endpoint,
  S3_PUBLIC_ENDPOINT: endpoint,
  S3_BUCKET: Joi.string().min(3).max(63).required(),
  S3_ACCESS_KEY: Joi.string().min(3).required(),
  S3_SECRET_KEY: Joi.string().min(8).required(),
  REDIS_HOST: Joi.string().hostname().required(),
  REDIS_PORT: Joi.number().port().default(6379),
};
