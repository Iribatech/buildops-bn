import { createHash, randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import nodemailer from 'nodemailer';
import pg from 'pg';

const setting = (key) => {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
};

const configured = setting('APP_BASE_URL')?.replace(/\/+$/, '');
const override = setting('RESET_LINK_ORIGIN')?.replace(/\/+$/, '');
const baseUrl =
  configured && !/localhost|127\.0\.0\.1/.test(configured) ? configured : override;
if (!baseUrl || /localhost|127\.0\.0\.1/.test(baseUrl)) {
  console.error(
    `Refusing to send. APP_BASE_URL is "${configured ?? ''}" and no public RESET_LINK_ORIGIN was given.`,
  );
  process.exit(1);
}

const secret = setting('JWT_SECRET');
const password = setting('SMTP_PASSWORD');
const from = setting('EMAIL_FROM');
if (!secret || !password || !from) {
  console.error('JWT_SECRET, SMTP_PASSWORD, and EMAIL_FROM must be set.');
  process.exit(1);
}

const tokens = new JwtService({ secret });

const port = Number(setting('SMTP_PORT'));
const transporter = nodemailer.createTransport({
  host: setting('SMTP_HOST'),
  port: Number.isInteger(port) && port > 0 ? port : 465,
  secure: (setting('SMTP_SECURE') ?? 'true') === 'true',
  auth: {
    user: setting('SMTP_USER') || from,
    pass: password,
  },
});

const client = new pg.Client({
  host: setting('DB_HOST') ?? 'localhost',
  port: Number(setting('DB_PORT') ?? 5432),
  user: setting('DB_USERNAME'),
  password: setting('DB_PASSWORD'),
  database: setting('DB_DATABASE'),
});

await client.connect();

const { rows } = await client.query(
  `SELECT id, email
   FROM users
   WHERE deleted_at IS NULL
     AND email IS NOT NULL
     AND btrim(email) <> ''
   ORDER BY created_at`,
);

console.log(`APP_BASE_URL=${baseUrl}`);
console.log(`recipients=${rows.length}`);

let sent = 0;
let failed = 0;

for (const user of rows) {
  const token = tokens.sign(
    { sub: user.id, purpose: 'password_reset' },
    { expiresIn: 60 * 60, jwtid: randomUUID() },
  );
  const hash = createHash('sha256').update(token).digest('hex');
  const link = `${baseUrl}/api/v1/auth/reset-password?token=${token}`;
  const expires = new Date(Date.now() + 60 * 60 * 1000);

  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users
       SET reset_token = $1, reset_token_expires = $2
       WHERE id = $3 AND deleted_at IS NULL`,
      [hash, expires, user.id],
    );
    await transporter.sendMail({
      from,
      to: user.email,
      subject: 'Reset your password',
      html: resetTemplate(link, user.email),
    });
    await client.query('COMMIT');
    sent += 1;
    console.log(`sent ${user.email}`);
  } catch (error) {
    await client.query('ROLLBACK');
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    console.log(`failed ${user.email}: ${message}`);
  }
}

await client.end();
console.log(`done sent=${sent} failed=${failed}`);
if (failed > 0) {
  process.exit(1);
}

function resetTemplate(link, email) {
  return `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; background:#f4f4f7; margin:0; padding:0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f7; padding:32px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff; border-radius:8px; overflow:hidden; border:1px solid #e6e6eb;">
            <tr>
              <td style="padding:32px;">
                <h2 style="margin:0 0 16px; font-size:20px; color:#1a1a2e;">Reset your password</h2>
                <p style="margin:0 0 24px; font-size:15px; color:#4a4a5a; line-height:1.5;">
                  Hi, we received a request to reset the password for
                  <strong>${email}</strong>.
                  Click the button below to choose a new password.
                </p>
                <a href="${link}" style="display:inline-block; background:#ef4444; color:#ffffff; text-decoration:none; font-size:15px; font-weight:600; padding:12px 24px; border-radius:6px;">Reset password</a>
                <p style="margin:24px 0 0; font-size:13px; color:#8a8a9a; line-height:1.5;">
                  This link will expire in 1 hour.
                  If you did not request a password reset, you can safely ignore this email.
                </p>
                <p style="margin:16px 0 0; font-size:13px; color:#8a8a9a;">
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
