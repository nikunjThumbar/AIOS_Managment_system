import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';

if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');

const app = await NestFactory.create<NestExpressApplication>(AppModule);
// Image uploads arrive as base64 JSON (up to 6 MB raw ≈ 8 MB encoded).
app.useBodyParser('json', { limit: '9mb' });
app.setGlobalPrefix('api');
app.use(cookieParser());
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
// The web app proxies /api to this server, so browsers see one origin; CORS is only for direct calls.
app.enableCors({ origin: process.env.WEB_ORIGIN, credentials: true });
await app.listen(process.env.API_PORT ?? 4000);
