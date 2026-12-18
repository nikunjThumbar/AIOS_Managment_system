import { BadRequestException, Body, Controller, Get, Injectable, NotFoundException, Param, Post, Res } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';

/** Raw image size limit. Base64 in JSON adds about a third, which must stay under the web proxy's body limit. */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 4;

const STORAGE_DIR = resolve(process.env.STORAGE_DIR ?? join(process.cwd(), 'storage'));

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** Identifies an image by its first bytes; the browser's claimed type is not trusted. */
export function sniffImageType(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && String.fromCharCode(...b.subarray(0, 6)).match(/^GIF8[79]a$/)) return 'image/gif';
  return null;
}

export interface LoadedImage {
  id: string;
  data: Uint8Array;
  mediaType: string;
}

@Injectable()
export class AttachmentService {
  constructor(private readonly db: PrismaService) {}

  async save(opts: { organizationId: string; userId: string; fileName: string; data: Uint8Array; source: 'upload' | 'generated' }) {
    const mediaType = sniffImageType(opts.data);
    if (!mediaType) throw new BadRequestException('Only PNG, JPEG, WebP and GIF images are supported');
    if (opts.data.length > MAX_IMAGE_BYTES) throw new BadRequestException(`Images can be at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);

    const a = await this.db.attachment.create({
      data: {
        organizationId: opts.organizationId, userId: opts.userId, mediaType, size: opts.data.length, source: opts.source,
        fileName: opts.fileName.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || `image.${EXT[mediaType]}`,
        path: '', // set below once the id is known
      },
    });
    // Files live per organization; the name is the attachment id, never the user's file name.
    const rel = join(opts.organizationId, `${a.id}.${EXT[mediaType]}`);
    await mkdir(join(STORAGE_DIR, opts.organizationId), { recursive: true });
    await writeFile(join(STORAGE_DIR, rel), opts.data);
    return this.db.attachment.update({ where: { id: a.id }, data: { path: rel } });
  }

  /** Loads images by id, only from this organization, in the order asked. */
  async load(organizationId: string, ids: string[]): Promise<LoadedImage[]> {
    if (!ids.length) return [];
    const rows = await this.db.attachment.findMany({ where: { id: { in: ids }, organizationId } });
    if (rows.length !== new Set(ids).size) throw new BadRequestException('An attached image was not found');
    return Promise.all(
      ids.map(async (id) => {
        const r = rows.find((x) => x.id === id)!;
        return { id, mediaType: r.mediaType, data: new Uint8Array(await readFile(join(STORAGE_DIR, r.path))) };
      }),
    );
  }
}

class UploadDto {
  @IsString() @MinLength(1) @MaxLength(200) fileName: string;
  /** File bytes as base64 (a data: URL prefix is allowed). */
  @IsString() @MinLength(10) @MaxLength(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 100) data: string;
}

@Controller('attachments')
export class AttachmentsController {
  constructor(
    private readonly db: PrismaService,
    private readonly files: AttachmentService,
  ) {}

  @Post()
  @MinRole('OPERATOR')
  async upload(@Auth() auth: AuthContext, @Body() dto: UploadDto) {
    const data = new Uint8Array(Buffer.from(dto.data.replace(/^data:[^,]*,/, ''), 'base64'));
    const a = await this.files.save({ organizationId: auth.organizationId, userId: auth.userId, fileName: dto.fileName, data, source: 'upload' });
    return { id: a.id, fileName: a.fileName, mediaType: a.mediaType, size: a.size };
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response) {
    const a = await this.db.attachment.findFirst({ where: { id, organizationId: auth.organizationId } });
    if (!a) throw new NotFoundException('Image not found');
    const [img] = await this.files.load(auth.organizationId, [id]);
    res.setHeader('Content-Type', a.mediaType);
    res.setHeader('Content-Disposition', `inline; filename="${a.fileName.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(img.data));
  }
}
