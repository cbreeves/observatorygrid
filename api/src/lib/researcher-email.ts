// Researcher application decision emails (docs/design/researcher-applications.md §7).
// Plain text only. The reviewer's message goes in when there is one; the
// internal note never reaches this module.
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { Resubmission } from './researcher-application.ts';

/** Anything with the SDK's `send`; stubbed in tests. */
export interface MailSender {
  send(command: unknown): Promise<unknown>;
}

export interface Mailer {
  client: MailSender;
  /** From-address, e.g. `ObservatoryGrid <no-reply@domain>` (EMAIL_FROM). */
  from: string;
  configurationSet: string;
  /** `https://<domain>` (SITE_ORIGIN). */
  siteOrigin: string;
}

export interface Email {
  subject: string;
  text: string;
}

const link = (siteOrigin: string) => `${siteOrigin.replace(/\/+$/, '')}/researcher`;

function dateOf(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function messageBlock(message: string | undefined): string[] {
  return message ? ['The reviewer wrote:', '', message, ''] : [];
}

export function approvedEmail(opts: { name?: string; siteOrigin: string }): Email {
  const lines = [
    opts.name ? `Hello ${opts.name},` : 'Hello,',
    '',
    'Your researcher application on ObservatoryGrid has been approved.',
    'You now have the researcher role. Visit the link below to get started:',
    '',
    link(opts.siteOrigin),
    '',
    'You receive this email because of an action on your ObservatoryGrid account.',
  ];
  return { subject: 'Your researcher application was approved', text: `${lines.join('\n')}\n` };
}

function nextSteps(resubmission: Resubmission, siteOrigin: string): string[] {
  switch (resubmission.option) {
    case 'edit':
      return ['You can edit your application and resubmit it:', '', link(siteOrigin)];
    case 'after':
      return [`You can apply again from ${dateOf(resubmission.after)}:`, '', link(siteOrigin)];
    case 'banned':
      return ["You can't submit further applications.", '', `Your application and its status stay visible at ${link(siteOrigin)}`];
  }
}

export function rejectedEmail(opts: { name?: string; siteOrigin: string; resubmission: Resubmission; message?: string }): Email {
  const lines = [
    opts.name ? `Hello ${opts.name},` : 'Hello,',
    '',
    'Your researcher application on ObservatoryGrid was not approved.',
    '',
    ...messageBlock(opts.message),
    ...nextSteps(opts.resubmission, opts.siteOrigin),
    '',
    'You receive this email because of an action on your ObservatoryGrid account.',
  ];
  return { subject: 'Your researcher application was not approved', text: `${lines.join('\n')}\n` };
}

/** Sends one plain-text email through SES with the shared configuration set. */
export async function sendEmail(mailer: Mailer, to: string, email: Email): Promise<void> {
  await mailer.client.send(
    new SendEmailCommand({
      FromEmailAddress: mailer.from,
      Destination: { ToAddresses: [to] },
      ConfigurationSetName: mailer.configurationSet,
      Content: {
        Simple: {
          Subject: { Data: email.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: email.text, Charset: 'UTF-8' } },
        },
      },
    }),
  );
}
