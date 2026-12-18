import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

// Broadcast email fallback: sends through a regular SMTP mailbox (e.g. Gmail) when Resend is missing or hits its limit.
let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  const host = process.env.EMAIL_HOST?.trim();
  const user = process.env.EMAIL_USER?.trim();
  const pass = process.env.EMAIL_PASS?.trim();
  if (!host || !user || !pass) return null;
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host,
    port: Number(process.env.EMAIL_PORT) || 587,
    secure: Number(process.env.EMAIL_PORT) === 465,
    auth: { user, pass },
    pool: true,
    maxMessages: 50,
    rateLimit: 1,
    rateDelta: 1000,
  });
  return transporter;
}

export function broadcastEmailViaSMTPConfigured(): boolean {
  return getTransporter() !== null;
}

export async function sendBroadcastEmail(params: { to: string; subject: string; html: string }): Promise<void> {
  const transport = getTransporter();
  if (!transport) throw new Error('SMTP broadcast email is not configured');
  const fromEmail = (process.env.EMAIL_FROM || process.env.EMAIL_USER || '').trim();
  await transport.sendMail({ from: `ErrandWork <${fromEmail}>`, to: params.to, subject: params.subject, html: params.html });
}
