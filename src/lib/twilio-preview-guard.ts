/**
 * حارس أمني موحّد لمنع أي إرسال رسائل صادرة عبر Twilio في بيئة Vercel Preview.
 * Default Deny: عند VERCEL_ENV === "preview" يُرفض الإرسال دائماً دون أي استثناء.
 */
export const TWILIO_PREVIEW_BLOCKED_ERROR =
  "Twilio outbound messaging is disabled in Vercel Preview (VERCEL_ENV=preview).";

export function checkTwilioOutboundAllowed(): {
  allowed: boolean;
  error?: string;
} {
  if (process.env.VERCEL_ENV === "preview") {
    return {
      allowed: false,
      error: TWILIO_PREVIEW_BLOCKED_ERROR,
    };
  }
  return { allowed: true };
}
