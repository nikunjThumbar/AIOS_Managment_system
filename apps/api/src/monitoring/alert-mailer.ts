import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import nodemailer from 'nodemailer';
import { PrismaService } from '../prisma/prisma.service.js';
import { MonitoringService, type Alert } from './monitoring.service.js';

const EVERY_MS = 10 * 60_000;

/** Each alert is mailed once per period: budget alerts once a month, error spikes once a day, quality drops once a week. */
export function alertKey(a: Alert, now: Date): string {
  const day = now.toISOString().slice(0, 10);
  const period =
    a.kind === 'errors'
      ? day
      : a.kind === 'quality'
        ? `w${Math.floor(now.getTime() / (7 * 864e5))}`
        : now.toISOString().slice(0, 7);
  return `${a.id}|${period}`;
}

@Injectable()
export class AlertMailer implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AlertMailer');
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly db: PrismaService,
    private readonly monitoring: MonitoringService,
  ) {}

  onModuleInit() {
    // Tests call check() themselves; the timer is for the real app.
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(
      () =>
        void this.checkAll().catch((e) =>
          this.log.warn(`Alert check failed: ${(e as Error).message}`),
        ),
      EVERY_MS,
    );
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async checkAll() {
    const orgs = await this.db.organization.findMany({
      where: { alertEmails: true },
      select: { id: true },
    });
    for (const o of orgs)
      await this.check(o.id).catch((e) =>
        this.log.warn(
          `Alert check failed for a workspace: ${(e as Error).message}`,
        ),
      );
  }

  /** Mails the new alerts of one workspace. Returns what was sent. */
  async check(
    organizationId: string,
    now = new Date(),
  ): Promise<{
    sent: string[];
    skipped: 'off' | 'no-smtp' | 'no-recipients' | null;
  }> {
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { alertEmails: true, name: true },
    });
    if (!org.alertEmails) return { sent: [], skipped: 'off' };
    const smtp = process.env.SMTP_URL;
    if (!smtp) return { sent: [], skipped: 'no-smtp' };
    const recipients = (
      await this.db.membership.findMany({
        where: { organizationId, role: { in: ['OWNER', 'ADMIN'] } },
        include: { user: { select: { email: true } } },
      })
    ).map((m) => m.user.email);
    if (!recipients.length) return { sent: [], skipped: 'no-recipients' };

    const alerts = await this.monitoring.alerts(organizationId, now);
    const fresh: { alert: Alert; key: string }[] = [];
    for (const alert of alerts) {
      const key = alertKey(alert, now);
      if (
        !(await this.db.alertDelivery.findUnique({
          where: { organizationId_alertKey: { organizationId, alertKey: key } },
        }))
      )
        fresh.push({ alert, key });
    }
    if (!fresh.length) return { sent: [], skipped: null };

    const link = `${process.env.WEB_ORIGIN ?? 'http://localhost:3000'}/monitoring`;
    const worst = fresh.some((f) => f.alert.severity === 'critical')
      ? 'critical'
      : 'warning';
    await nodemailer.createTransport(smtp).sendMail({
      from: process.env.SMTP_FROM || 'AIOS <no-reply@localhost>',
      to: recipients.join(','),
      subject:
        `AIOS ${worst === 'critical' ? 'critical alert' : 'alert'}: ${fresh[0].alert.title}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ''}`.slice(
          0,
          150,
        ),
      text: `${org.name}\n\n${fresh.map((f) => `- ${f.alert.title}\n  ${f.alert.detail}`).join('\n\n')}\n\nDetails: ${link}\n\nYou get this email because alert emails are on in AIOS (Cost page). Each alert is sent once per period.`,
    });
    // Remember only after the mail went out, so a failed send is tried again next time.
    await this.db.alertDelivery.createMany({
      data: fresh.map((f) => ({ organizationId, alertKey: f.key })),
    });
    return { sent: fresh.map((f) => f.alert.id), skipped: null };
  }
}
