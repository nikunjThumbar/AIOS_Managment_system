import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { existsSync, statSync } from 'node:fs';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { decrypt, encrypt } from '../common/crypto.js';
import {
  readFromFolder,
  runQuery,
  type ResolvedSource,
} from '../tools/data-tools.js';

export const SOURCE_TYPES = ['sqlite', 'postgres', 'folder'] as const;

/** Finds a data source by name for an agent, enforcing that the agent was given it. */
@Injectable()
export class DataSourceService {
  constructor(private readonly db: PrismaService) {}

  async resolve(
    organizationId: string,
    name: string,
    allowedIds: string[],
  ): Promise<ResolvedSource> {
    const s = await this.db.dataSource.findFirst({
      where: { organizationId, name, enabled: true },
    });
    if (!s || !allowedIds.includes(s.id))
      throw new Error(
        `This agent has no access to a data source named "${name}"`,
      );
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      path: s.path,
      secret: s.secretEnc ? decrypt(s.secretEnc) : null,
    };
  }

  /** Sources an agent may use, for describing them to the model. */
  list(organizationId: string, ids: string[]) {
    return this.db.dataSource.findMany({
      where: { organizationId, id: { in: ids }, enabled: true },
      select: { id: true, name: true, type: true, description: true },
    });
  }
}

class SourceDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsIn(SOURCE_TYPES) type: (typeof SOURCE_TYPES)[number];
  /** SQLite file or folder on the server. */
  @IsOptional() @IsString() @MaxLength(500) path?: string;
  /** postgres://user:password@host:5432/db (use a read-only database user). */
  @IsOptional() @IsString() @MaxLength(1000) connectionUrl?: string;
}

class UpdateSourceDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

const view = (s: { secretEnc: string | null } & Record<string, unknown>) => {
  const { secretEnc, ...rest } = s;
  return { ...rest, hasSecret: !!secretEnc };
};

@Controller('data-sources')
export class DataSourcesController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private log(
    auth: AuthContext,
    action: string,
    id: string,
    meta?: Record<string, unknown>,
  ) {
    return this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action,
      entityType: 'data_source',
      entityId: id,
      meta,
    });
  }

  private async source(auth: AuthContext, id: string) {
    const s = await this.db.dataSource.findFirst({
      where: { id, organizationId: auth.organizationId },
    });
    if (!s) throw new NotFoundException('Data source not found');
    return s;
  }

  @Get()
  async list(@Auth() auth: AuthContext) {
    const rows = await this.db.dataSource.findMany({
      where: { organizationId: auth.organizationId },
      orderBy: { name: 'asc' },
    });
    return rows.map(view);
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Auth() auth: AuthContext, @Body() dto: SourceDto) {
    if (dto.type === 'postgres') {
      if (!/^postgres(ql)?:\/\//i.test(dto.connectionUrl ?? ''))
        throw new BadRequestException(
          'Enter a connection URL starting with postgres://',
        );
    } else {
      if (!dto.path)
        throw new BadRequestException(
          dto.type === 'folder'
            ? 'Enter the folder path on this server'
            : 'Enter the path of the SQLite file on this server',
        );
      if (!existsSync(dto.path))
        throw new BadRequestException('That path does not exist on the server');
      const isDir = statSync(dto.path).isDirectory();
      if (dto.type === 'folder' && !isDir)
        throw new BadRequestException('That path is a file, not a folder');
      if (dto.type === 'sqlite' && isDir)
        throw new BadRequestException(
          'That path is a folder, not a SQLite file',
        );
    }
    if (
      await this.db.dataSource.findFirst({
        where: { organizationId: auth.organizationId, name: dto.name },
      })
    )
      throw new ConflictException(
        'A data source with that name already exists',
      );
    const s = await this.db.dataSource.create({
      data: {
        organizationId: auth.organizationId,
        name: dto.name,
        description: dto.description,
        type: dto.type,
        path: dto.type === 'postgres' ? null : dto.path,
        secretEnc: dto.type === 'postgres' ? encrypt(dto.connectionUrl!) : null,
        createdById: auth.userId,
      },
    });
    await this.log(auth, 'data_source.created', s.id, {
      name: s.name,
      type: s.type,
    });
    return view(s);
  }

  @Patch(':id')
  @MinRole('ADMIN')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateSourceDto,
  ) {
    await this.source(auth, id);
    const s = await this.db.dataSource.update({ where: { id }, data: dto });
    await this.log(auth, 'data_source.updated', id, { ...dto });
    return view(s);
  }

  @Delete(':id')
  @MinRole('ADMIN')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const s = await this.source(auth, id);
    await this.db.dataSource.delete({ where: { id } });
    await this.log(auth, 'data_source.deleted', id, { name: s.name });
    return { ok: true };
  }

  /** Checks the source works: runs a harmless query or lists the folder. */
  @Post(':id/test')
  @MinRole('ADMIN')
  async test(@Auth() auth: AuthContext, @Param('id') id: string) {
    const s = await this.source(auth, id);
    const resolved: ResolvedSource = {
      id: s.id,
      name: s.name,
      type: s.type,
      path: s.path,
      secret: s.secretEnc ? decrypt(s.secretEnc) : null,
    };
    try {
      if (s.type === 'folder') {
        const r = await readFromFolder(resolved, '.');
        return {
          ok: true,
          detail: `${(r as { entries: unknown[] }).entries.length} entries in the top folder`,
        };
      }
      const r = await runQuery(
        resolved,
        s.type === 'sqlite'
          ? "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
          : 'SELECT 1 AS ok',
      );
      return {
        ok: true,
        detail:
          s.type === 'sqlite'
            ? `${r.rows.length} table(s): ${r.rows
                .map((x) => x.name)
                .join(', ')
                .slice(0, 200)}`
            : 'Connected',
      };
    } catch (e) {
      return { ok: false, detail: (e as Error).message.slice(0, 300) };
    }
  }
}
