import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';

import type { SendEmailInput } from './mail.constants.js';
import { buildEmailLink } from './mail.links.js';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly from: string;
  private readonly transporter: Transporter;

  constructor(private readonly config: ConfigService) {
    this.from = this.setting('EMAIL_FROM') ?? 'no-reply@localhost';

    if (!this.setting('SMTP_PASSWORD')) {
      this.logger.warn(
        'SMTP_PASSWORD is not configured; email delivery will fail.',
      );
    }

    this.transporter = this.createTransport();
  }

  /** A blank env value is treated as unset, so a deploy that wrote `KEY=` still gets the default. */
  private setting(key: string): string | undefined {
    const value = this.config.get<string>(key)?.trim();
    return value ? value : undefined;
  }

  private createTransport(): Transporter {
    const rawPort = Number(this.setting('SMTP_PORT'));
    const port = Number.isInteger(rawPort) && rawPort > 0 ? rawPort : 465;
    // Unset means implicit TLS, which is what port 465 requires. An empty
    // `SMTP_SECURE=` used to become false and then fail the handshake.
    const secure = (this.setting('SMTP_SECURE') ?? 'true') === 'true';
    const user = this.setting('SMTP_USER') || this.from;
    const pass = this.setting('SMTP_PASSWORD');

    return nodemailer.createTransport({
      host: this.setting('SMTP_HOST') ?? 'localhost',
      port,
      secure,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });
  }

  async sendVerificationEmail(email: string, token: string): Promise<void> {
    const link = buildEmailLink(this.baseUrl, 'verify-email', token);

    await this.send({
      to: email,
      subject: 'Verify your email',
      html: this.verificationTemplate({
        link,
        email,
      }),
    });
  }

  async sendResetPasswordEmail(email: string, token: string): Promise<void> {
    const link = buildEmailLink(this.baseUrl, 'reset-password', token);

    await this.send({
      to: email,
      subject: 'Reset your password',
      html: this.resetTemplate({
        link,
        email,
      }),
    });
  }

  /**
   * The invitation itself: the only place the raw token exists in production.
   *
   * The body names the organization and the role, because the person receiving
   * it has to decide whether to accept before the API will tell them anything
   * -- and `GET /invitations/accept` is the link's destination, so the email and
   * the preview it opens describe the same invitation.
   */
  async sendInvitationEmail(
    email: string,
    token: string,
    details: { organizationName: string; roleName: string },
  ): Promise<void> {
    const link = buildEmailLink(this.baseUrl, 'accept-invitation', token);

    await this.send({
      to: email,
      subject: `You have been invited to ${details.organizationName}`,
      html: this.invitationTemplate({
        link,
        email,
        organizationName: details.organizationName,
        roleName: details.roleName,
      }),
    });
  }

  /**
   * The email half of a notification: the same title and body the in-app row
   * carries, plus a deep link to the thing it is about when there is one.
   *
   * The link matters. Without it this is a dead-end nudge -- the reader is told
   * "Ada assigned you 'Build the login form'" and given no way to act on it
   * from their inbox. The in-app row remains the source of truth; this is sent
   * to point back at it.
   */
  async sendNotificationEmail(
    email: string,
    input: { title: string; body: string; link?: string },
  ): Promise<void> {
    await this.send({
      to: email,
      subject: input.title,
      html: this.notificationTemplate(input),
    });
  }

  private get baseUrl(): string | undefined {
    return this.config.get<string>('APP_BASE_URL');
  }

  private async send({ to, subject, html }: SendEmailInput): Promise<void> {
    try {
      await this.transporter.sendMail({
        from: this.from,
        to,
        subject,
        html,
      });

      this.logger.log(`Email sent to=${to} subject="${subject}"`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(
        `Failed to send email to=${to} subject="${subject}": ${message}`,
      );

      throw new Error(`Failed to send email: ${message}`);
    }
  }

  private verificationTemplate({
    link,
    email,
  }: {
    link: string;
    email: string;
  }): string {
    return `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; background:#f4f4f7; margin:0; padding:0;">
    <table
      role="presentation"
      width="100%"
      cellpadding="0"
      cellspacing="0"
      style="background:#f4f4f7; padding:32px 0;"
    >
      <tr>
        <td align="center">
          <table
            role="presentation"
            width="480"
            cellpadding="0"
            cellspacing="0"
            style="background:#ffffff; border-radius:8px; overflow:hidden; border:1px solid #e6e6eb;"
          >
            <tr>
              <td style="padding:32px;">
                <h2
                  style="margin:0 0 16px; font-size:20px; color:#1a1a2e;"
                >
                  Verify your email
                </h2>

                <p
                  style="margin:0 0 24px; font-size:15px; color:#4a4a5a; line-height:1.5;"
                >
                  Hi, we received a request to verify the email address for
                  <strong>${email}</strong>.
                  Click the button below to confirm your email.
                </p>

                <a
                  href="${link}"
                  style="display:inline-block; background:#ef4444; color:#ffffff; text-decoration:none; font-size:15px; font-weight:600; padding:12px 24px; border-radius:6px;"
                >
                  Verify email
                </a>

                <p
                  style="margin:24px 0 0; font-size:13px; color:#8a8a9a; line-height:1.5;"
                >
                  This link will expire in 24 hours.
                  If you did not create an account, you can safely ignore this email.
                </p>

                <p
                  style="margin:16px 0 0; font-size:13px; color:#8a8a9a;"
                >
                  Or paste this link into your browser:<br/>
                  <span style="color:#4a4a5a;">${link}</span>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  }

  private resetTemplate({
    link,
    email,
  }: {
    link: string;
    email: string;
  }): string {
    return `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; background:#f4f4f7; margin:0; padding:0;">
    <table
      role="presentation"
      width="100%"
      cellpadding="0"
      cellspacing="0"
      style="background:#f4f4f7; padding:32px 0;"
    >
      <tr>
        <td align="center">
          <table
            role="presentation"
            width="480"
            cellpadding="0"
            cellspacing="0"
            style="background:#ffffff; border-radius:8px; overflow:hidden; border:1px solid #e6e6eb;"
          >
            <tr>
              <td style="padding:32px;">
                <h2
                  style="margin:0 0 16px; font-size:20px; color:#1a1a2e;"
                >
                  Reset your password
                </h2>

                <p
                  style="margin:0 0 24px; font-size:15px; color:#4a4a5a; line-height:1.5;"
                >
                  Hi, we received a request to reset the password for
                  <strong>${email}</strong>.
                  Click the button below to choose a new password.
                </p>

                <a
                  href="${link}"
                  style="display:inline-block; background:#ef4444; color:#ffffff; text-decoration:none; font-size:15px; font-weight:600; padding:12px 24px; border-radius:6px;"
                >
                  Reset password
                </a>

                <p
                  style="margin:24px 0 0; font-size:13px; color:#8a8a9a; line-height:1.5;"
                >
                  This link will expire in 1 hour.
                  If you did not request a password reset, you can safely ignore this email.
                </p>

                <p
                  style="margin:16px 0 0; font-size:13px; color:#8a8a9a;"
                >
                  Or paste this link into your browser:<br/>
                  <span style="color:#4a4a5a;">${link}</span>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  }

  private invitationTemplate({
    link,
    email,
    organizationName,
    roleName,
  }: {
    link: string;
    email: string;
    organizationName: string;
    roleName: string;
  }): string {
    return `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; background:#f4f4f7; margin:0; padding:0;">
    <table
      role="presentation"
      width="100%"
      cellpadding="0"
      cellspacing="0"
      style="background:#f4f4f7; padding:32px 0;"
    >
      <tr>
        <td align="center">
          <table
            role="presentation"
            width="480"
            cellpadding="0"
            cellspacing="0"
            style="background:#ffffff; border-radius:8px; overflow:hidden; border:1px solid #e6e6eb;"
          >
            <tr>
              <td style="padding:32px;">
                <h2
                  style="margin:0 0 16px; font-size:20px; color:#1a1a2e;"
                >
                  You have been invited
                </h2>

                <p
                  style="margin:0 0 24px; font-size:15px; color:#4a4a5a; line-height:1.5;"
                >
                  <strong>${organizationName}</strong> invited
                  <strong>${email}</strong> to join as
                  <strong>${roleName}</strong>.
                  Click the button to accept: if you do not have an account yet,
                  you will choose a password on the next step.
                </p>

                <a
                  href="${link}"
                  style="display:inline-block; background:#ef4444; color:#ffffff; text-decoration:none; font-size:15px; font-weight:600; padding:12px 24px; border-radius:6px;"
                >
                  Accept invitation
                </a>

                <p
                  style="margin:24px 0 0; font-size:13px; color:#8a8a9a; line-height:1.5;"
                >
                  This link will expire in 7 days.
                  If you were not expecting this invitation, you can safely ignore this email.
                </p>

                <p
                  style="margin:16px 0 0; font-size:13px; color:#8a8a9a;"
                >
                  Or paste this link into your browser:<br/>
                  <span style="color:#4a4a5a;">${link}</span>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  }

  private notificationTemplate({
    title,
    body,
    link,
  }: {
    title: string;
    body: string;
    link?: string;
  }): string {
    const button = link
      ? `
                <p style="margin:0 0 24px;">
                  <a
                    href="${link}"
                    style="display:inline-block; background:#4f46e5; color:#ffffff; text-decoration:none; font-size:15px; padding:12px 20px; border-radius:6px;"
                  >
                    Open in the app
                  </a>
                </p>`
      : '';

    return `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; background:#f4f4f7; margin:0; padding:0;">
    <table
      role="presentation"
      width="100%"
      cellpadding="0"
      cellspacing="0"
      style="background:#f4f4f7; padding:32px 0;"
    >
      <tr>
        <td align="center">
          <table
            role="presentation"
            width="480"
            cellpadding="0"
            cellspacing="0"
            style="background:#ffffff; border-radius:8px; overflow:hidden; border:1px solid #e6e6eb;"
          >
            <tr>
              <td style="padding:32px;">
                <h2
                  style="margin:0 0 16px; font-size:20px; color:#1a1a2e;"
                >
                  ${title}
                </h2>

                <p
                  style="margin:0 0 24px; font-size:15px; color:#4a4a5a; line-height:1.5;"
                >
                  ${body}
                </p>${button}

                <p
                  style="margin:0; font-size:13px; color:#8a8a9a; line-height:1.5;"
                >
                  Open the app to see the full notification and its context.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  }
}
