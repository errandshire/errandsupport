import { ApiService } from './api';

/**
 * Client-safe broadcast helpers — no nodemailer/Node deps.
 * Safe to import from "use client" components.
 * Server-only sending lives in broadcast-mailer.ts / broadcast-service.ts.
 */

export interface BroadcastFilters {
  role: 'worker' | 'client' | 'all';
  verificationStatus?: string[];
  isActive?: boolean;
  registrationDate?: {
    from: string;
    to: string;
  };
}

export interface BroadcastMessage {
  title: string;
  content: string;
  htmlContent: string;
}

export const SMS_COST_PER_MESSAGE = 8; // ₦8 per SMS via Termii

/** Normalise a Nigerian phone number to 234XXXXXXXXXX. Returns null if invalid. */
export function normalizeNigerianPhone(raw?: string | null): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, '');
  if (digits.startsWith('234')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return /^[789]\d{9}$/.test(digits) ? `234${digits}` : null;
}

export function calculateSMSCost(recipientCount: number): number {
  return recipientCount * SMS_COST_PER_MESSAGE;
}

export function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

export function generatePreview(message: BroadcastMessage): {
  email: string;
  sms: string;
  inApp: string;
} {
  const smsText = htmlToPlainText(message.htmlContent || message.content);
  const smsTruncated = smsText.length > 160
    ? smsText.substring(0, 157) + '...'
    : smsText;

  return {
    email: message.htmlContent,
    sms: smsTruncated,
    inApp: message.content
  };
}

/**
 * Get targeted users based on filters via VPS API.
 */
export async function getTargetedUsers(filters: BroadcastFilters): Promise<any[]> {
  let url = '/users?limit=5000';

  if (filters.role === 'worker') {
    url += '&filter_role=worker';
  } else if (filters.role === 'client') {
    url += '&filter_role=client';
  }

  if (filters.isActive !== undefined) {
    url += `&filter_status=${filters.isActive ? 'active' : 'inactive'}`;
  }

  if (filters.registrationDate) {
    url += `&greaterThanEqual_$createdAt=${filters.registrationDate.from}`;
    url += `&lessThanEqual_$createdAt=${filters.registrationDate.to}`;
  }

  const users = await ApiService.request<any[]>(url);

  users.sort((a: any, b: any) => {
    const dateA = new Date(a.$createdAt || a.createdAt || 0).getTime();
    const dateB = new Date(b.$createdAt || b.createdAt || 0).getTime();
    return dateB - dateA;
  });

  if (filters.verificationStatus && filters.verificationStatus.length > 0 && filters.role === 'worker') {
    const workerUrl = `/workers?limit=5000&filter_verificationStatus=${filters.verificationStatus.join(',')}`;
    const workers = await ApiService.request<any[]>(workerUrl);
    const verifiedWorkerUserIds = workers.map((w: any) => w.userId);
    return users.filter(u => verifiedWorkerUserIds.includes(u.$id));
  }

  return users;
}
