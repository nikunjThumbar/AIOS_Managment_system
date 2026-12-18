import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';

if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');

// Weak or missing secrets are a warning while developing and a hard stop on a real server.
const problems: string[] = [];
if (process.env.JWT_SECRET.length < 32)
  problems.push(
    'JWT_SECRET is shorter than 32 characters. Make a strong one with:\n  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"\n  (changing it signs everyone out, nothing else is lost)',
  );
if (Buffer.from(process.env.ENCRYPTION_KEY ?? '', 'base64').length !== 32)
  problems.push(
    'ENCRYPTION_KEY is missing or not 32 bytes. Saved provider keys cannot be used without it. A new one:\n  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
  );
if (problems.length) {
  const text = `Security check:\n- ${problems.join('\n- ')}`;
  if (process.env.NODE_ENV === 'production') throw new Error(`${text}\nFix apps/api/.env and start again.`);
  console.warn(`\n${text}\n(Allowed while developing; required in production.)\n`);
}

const app = await NestFactory.create<NestExpressApplication>(AppModule);
// Image uploads arrive as base64 JSON (up to 6 MB raw ≈ 8 MB encoded).
app.useBodyParser('json', { limit: '9mb' });
// Behind a proxy or tunnel, trust one hop so request.secure (HTTPS) and the client address are right.
app.set('trust proxy', 1);
app.setGlobalPrefix('api');
app.use(cookieParser());
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
// The web app proxies /api to this server, so browsers see one origin; CORS is only for direct calls.
app.enableCors({ origin: process.env.WEB_ORIGIN, credentials: true });
// Only the web app talks to the API, so by default it listens on this computer only (set API_HOST=0.0.0.0 to change).
await app.listen(Number(process.env.API_PORT ?? 4000), process.env.API_HOST ?? '127.0.0.1');
