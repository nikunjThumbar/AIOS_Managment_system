import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from './prisma/prisma.service.js';
import { AuditModule } from './audit/audit.js';
import { AuthController } from './auth/auth.controller.js';
import { TokensController } from './auth/tokens.js';
import { AuthGuard } from './auth/auth.guard.js';
import { OrgsController } from './orgs/orgs.controller.js';
import { Public } from './common/auth.decorators.js';
import { ModelsController } from './models/models.controller.js';
import { GatewayService } from './models/gateway.service.js';
import { AgentRunnerService } from './agents/agent-runner.service.js';
import { TaskRouter } from './tasks/task-router.js';
import { TasksController, TaskService } from './tasks/tasks.controller.js';
import { WorkflowEngine } from './workflows/workflow-engine.js';
import { WorkflowsController } from './workflows/workflows.controller.js';
import {
  AttachmentsController,
  AttachmentService,
} from './attachments/attachments.js';
import { AgentsController } from './agents/agents.controller.js';
import { UsageController } from './usage/usage.controller.js';
import { IntegrationsController } from './integrations/integrations.controller.js';
import { IntegrationService } from './integrations/integrations.service.js';
import { PublicApiController } from './public-api/public-api.controller.js';
import { ExpensesController } from './monitoring/expenses.controller.js';
import { AlertMailer } from './monitoring/alert-mailer.js';
import { RoutingController } from './routing/routing.controller.js';
import { RoutingService } from './routing/routing.service.js';
import { EvaluationsController } from './evaluations/evaluations.controller.js';
import { EvaluationService } from './evaluations/evaluations.service.js';
import { MonitoringController } from './monitoring/monitoring.controller.js';
import { MonitoringService } from './monitoring/monitoring.service.js';
import { ConversationsController } from './conversations/conversations.controller.js';
import { RunRegistry } from './control/runs.js';
import { KnowledgeController } from './knowledge/knowledge.controller.js';
import { KnowledgeService } from './knowledge/knowledge.service.js';
import { MemoryController } from './knowledge/memory.controller.js';
import { MemoryService } from './knowledge/memory.service.js';
import {
  ApprovalService,
  ApprovalsController,
  ControlController,
} from './control/control.js';
import {
  DataSourceService,
  DataSourcesController,
} from './control/data-sources.js';

@Controller('health')
class HealthController {
  @Public()
  @Get()
  health() {
    return { ok: true, service: 'aios-api' };
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    JwtModule.registerAsync({
      global: true,
      useFactory: () => ({
        secret: process.env.JWT_SECRET,
        signOptions: { expiresIn: '7d' },
      }),
    }),
    PrismaModule,
    AuditModule,
  ],
  controllers: [
    HealthController,
    AuthController,
    TokensController,
    KnowledgeController,
    MonitoringController,
    EvaluationsController,
    RoutingController,
    ExpensesController,
    PublicApiController,
    IntegrationsController,
    MemoryController,
    OrgsController,
    ModelsController,
    AgentsController,
    UsageController,
    ConversationsController,
    TasksController,
    WorkflowsController,
    AttachmentsController,
    ApprovalsController,
    ControlController,
    DataSourcesController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    GatewayService,
    AgentRunnerService,
    TaskRouter,
    TaskService,
    WorkflowEngine,
    AttachmentService,
    RunRegistry,
    ApprovalService,
    DataSourceService,
    KnowledgeService,
    MemoryService,
    MonitoringService,
    EvaluationService,
    RoutingService,
    AlertMailer,
    IntegrationService,
  ],
})
export class AppModule {}
