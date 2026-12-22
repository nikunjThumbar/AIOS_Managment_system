import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { readPage } from '../tools/research-tools.js';
import { KnowledgeService, type NewDocument } from './knowledge.service.js';
import {
  extractFileText,
  MAX_FILE_BYTES,
  ParseError,
  titleFromFileName,
} from './parse.js';
import { normalizeText } from './text.js';

class CollectionDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
}

class UpdateCollectionDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
}

/** Exactly one of `data` (a file, base64), `text` or `url`. */
class AddDocumentDto {
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsOptional() @IsString() @MaxLength(200) fileName?: string;
  @IsOptional() @IsString() @MaxLength(9_000_000) data?: string;
  @IsOptional() @IsString() @MaxLength(600_000) text?: string;
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2_000)
  url?: string;
}

class SearchDto {
  @IsString() @MinLength(2) @MaxLength(500) query: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  collectionIds?: string[];
}

function decodeBase64(data: string): Uint8Array {
  const b64 = data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64))
    throw new BadRequestException('The file data is not valid');
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > MAX_FILE_BYTES)
    throw new BadRequestException(
      `The file is too large (limit ${MAX_FILE_BYTES / 1024 / 1024} MB).`,
    );
  return bytes;
}

@Controller('knowledge')
export class KnowledgeController {
  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly audit: AuditService,
  ) {}

  private log(
    auth: AuthContext,
    action: string,
    entityId: string,
    meta?: Record<string, unknown>,
  ) {
    return this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action,
      entityType: 'knowledge',
      entityId,
      meta,
    });
  }

  @Get('collections')
  collections(@Auth() auth: AuthContext) {
    return this.knowledge.listCollections(auth.organizationId);
  }

  @Post('collections')
  @MinRole('OPERATOR')
  async createCollection(
    @Auth() auth: AuthContext,
    @Body() dto: CollectionDto,
  ) {
    const c = await this.knowledge.createCollection(
      auth.organizationId,
      auth.userId,
      dto.name.trim(),
      dto.description?.trim() || undefined,
    );
    await this.log(auth, 'knowledge.collection_created', c.id, {
      name: c.name,
    });
    return c;
  }

  @Patch('collections/:id')
  @MinRole('OPERATOR')
  async updateCollection(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateCollectionDto,
  ) {
    const c = await this.knowledge.updateCollection(auth.organizationId, id, {
      name: dto.name?.trim(),
      description: dto.description?.trim(),
    });
    await this.log(auth, 'knowledge.collection_updated', id, { name: c.name });
    return c;
  }

  @Delete('collections/:id')
  @MinRole('ADMIN')
  async deleteCollection(@Auth() auth: AuthContext, @Param('id') id: string) {
    const c = await this.knowledge.deleteCollection(auth.organizationId, id);
    await this.log(auth, 'knowledge.collection_deleted', id, { name: c.name });
    return { ok: true };
  }

  @Get('collections/:id/documents')
  async documents(@Auth() auth: AuthContext, @Param('id') id: string) {
    await this.knowledge.collection(auth.organizationId, id);
    return this.knowledge.documents(auth.organizationId, id);
  }

  /** Adds a document: an uploaded file (PDF, Word, text), pasted text, or a web page. */
  @Post('collections/:id/documents')
  @MinRole('OPERATOR')
  async addDocument(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: AddDocumentDto,
  ) {
    const given = [dto.data, dto.text, dto.url].filter(
      (v) => v !== undefined && v !== '',
    ).length;
    if (given !== 1)
      throw new BadRequestException(
        'Send exactly one of: a file, some text, or a web address',
      );
    let doc: NewDocument;

    if (dto.data) {
      if (!dto.fileName?.trim())
        throw new BadRequestException('The file name is needed');
      const name = dto.fileName.trim();
      const bytes = decodeBase64(dto.data);
      try {
        const parsed = await extractFileText(name, bytes);
        doc = {
          title: dto.title?.trim() || titleFromFileName(name),
          text: parsed.text,
          fileName: name,
          mediaType: parsed.mediaType,
          sizeBytes: bytes.length,
          source: 'file',
        };
      } catch (e) {
        if (e instanceof ParseError) throw new BadRequestException(e.message);
        throw e;
      }
    } else if (dto.text) {
      const title = dto.title?.trim();
      if (!title) throw new BadRequestException('Give the text a title');
      const text = normalizeText(dto.text);
      doc = {
        title,
        text,
        mediaType: 'text/plain',
        sizeBytes: Buffer.byteLength(text),
        source: 'text',
      };
    } else {
      let page: Awaited<ReturnType<typeof readPage>>;
      try {
        page = await readPage(dto.url!, 100_000);
      } catch (e) {
        throw new BadRequestException(
          `Could not read that page: ${(e as Error).message}`,
        );
      }
      if (page.text.trim().length < 100)
        throw new BadRequestException(
          'That page has almost no readable text (it may need JavaScript). Paste the text instead.',
        );
      doc = {
        title: dto.title?.trim() || page.title || new URL(page.url).hostname,
        text: page.text,
        mediaType: 'text/html',
        sizeBytes: Buffer.byteLength(page.text),
        source: 'url',
        sourceUrl: page.url,
      };
    }

    const created = await this.knowledge.addDocument(
      auth.organizationId,
      auth.userId,
      id,
      doc,
    );
    await this.log(auth, 'knowledge.document_added', created.id, {
      title: created.title,
      source: created.source,
      chunks: created.chunkCount,
      collectionId: id,
    });
    return created;
  }

  @Get('documents/:id')
  document(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.knowledge.document(auth.organizationId, id);
  }

  @Delete('documents/:id')
  @MinRole('OPERATOR')
  async deleteDocument(@Auth() auth: AuthContext, @Param('id') id: string) {
    const d = await this.knowledge.deleteDocument(auth.organizationId, id);
    await this.log(auth, 'knowledge.document_deleted', id, { title: d.title });
    return { ok: true };
  }

  /** Lets a person try a question and see exactly what an agent would be given. */
  @Post('search')
  search(@Auth() auth: AuthContext, @Body() dto: SearchDto) {
    return this.knowledge.search(auth.organizationId, dto.query, {
      collectionIds: dto.collectionIds,
      limit: 8,
    });
  }
}
