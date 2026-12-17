import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/client";
import {
  sendNabehniReminderSms,
  sendSubscriptionExpirySms,
  sendWhatsappAlertMessage,
  TWILIO_CONTENT_SIDS,
} from "@/lib/otp-service";
import {
  processSubscriptionExpiryNotifications,
  type SubscriptionExpiryCandidateInput,
} from "@/lib/subscription-expiry-notifications";
import { inferSubscriptionBillingCycle } from "@/lib/subscription-rules";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

const NABEHNI_STAGE_DAYS = new Set([30, 14, 3, 0]);

function computeDaysUntil(expiryDate: string): number | null {
  const target = new Date(expiryDate);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const startOfToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  const startOfTarget = Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate()
  );
  return Math.round((startOfTarget - startOfToday) / (1000 * 60 * 60 * 24));
}

function formatSlashDate(dateInput: string): string {
  const trimmed = String(dateInput || "").trim();
  const ymd = trimmed.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return ymd.replace(/-/g, "/").slice(0, 15);
  }
  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}/${m}/${day}`.slice(0, 15);
  }
  return trimmed.slice(0, 15);
}

function getNabehniPhaseLabel(
  daysRemaining: number,
  reminderType: string
): string | null {
  const isOilChange = /زيت|oil/i.test(reminderType);
  switch (daysRemaining) {
    case 30:
      return isOilChange ? "مزال شهر بس على" : "مزال شهر بس ويطيح";
    case 14:
      return isOilChange ? "مزال أسبوعين بس على" : "مزال أسبوعين بس ويطيح";
    case 3:
      return isOilChange ? "مزال 3 أيام بس على" : "مزال 3 أيام بس ويطيح";
    case 0:
      return isOilChange ? "اليوم موعد" : "اليوم يطيح";
    default:
      return null;
  }
}

function resolveSubscriptionExpiryIso(
  tag: Record<string, unknown>
): string | null {
  const explicitExpiry = String(tag.subscription_expires_at || "").trim();
  if (explicitExpiry) return explicitExpiry;

  const activatedAt = String(
    tag.subscription_starts_at || tag.activated_at || ""
  ).trim();
  if (!activatedAt) return null;
  const activatedDate = new Date(activatedAt);
  if (Number.isNaN(activatedDate.getTime())) return null;

  const cycle = inferSubscriptionBillingCycle({
    planType: tag.plan_type ? String(tag.plan_type) : null,
    packageType: tag.package_type ? String(tag.package_type) : null,
    activationSource: tag.activation_source
      ? String(tag.activation_source)
      : null,
    startsAt: activatedAt,
    expiresAt: null,
  });
  const expiryDate = new Date(activatedDate.getTime());
  expiryDate.setUTCDate(expiryDate.getUTCDate() + (cycle === "monthly" ? 30 : 365));
  return expiryDate.toISOString().slice(0, 10);
}

function isSubscriptionActiveForTag(
  tag: Record<string, unknown>,
  subDaysRemaining: number | null
): boolean {
  const subStatus = String(tag.subscription_status || "")
    .trim()
    .toUpperCase();
  if (
    subStatus === "EXPIRED" ||
    subStatus === "INACTIVE" ||
    subStatus === "SUSPENDED" ||
    subStatus === "CANCELLED"
  ) {
    return false;
  }
  if (subDaysRemaining !== null && subDaysRemaining < 0) {
    return false;
  }
  return true;
}

async function sendWhatsappWithSmsFallback(
  phone: string,
  whatsappText: string,
  sendSmsFallback: () => Promise<{ ok: boolean; error?: string }>,
  twilioOpts?: {
    twilioContentSid?: string;
    twilioContentVariables?: Record<string, string>;
  }
): Promise<{
  whatsappOk: boolean;
  smsAttempted: boolean;
  smsOk: boolean;
  smsError?: string;
}> {
  const waRes = await sendWhatsappAlertMessage(
    phone,
    whatsappText,
    null,
    twilioOpts
  );
  if (waRes.ok) {
    return { whatsappOk: true, smsAttempted: false, smsOk: false };
  }

  const smsRes = await sendSmsFallback();
  return {
    whatsappOk: false,
    smsAttempted: true,
    smsOk: smsRes.ok,
    ...(smsRes.error ? { smsError: smsRes.error } : {}),
  };
}

async function handleRemindersCron(
  request: NextRequest,
  allowAdminSession: boolean
) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const auth = request.headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : "";

  let isAuthorized = false;
  if (cronSecret && bearer) {
    const a = Buffer.from(bearer, "utf8");
    const b = Buffer.from(cronSecret, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      isAuthorized = true;
    }
  }
  if (!isAuthorized && allowAdminSession) {
    // السماح لمدير النظام الرئيسي (SUPER_ADMIN) بتشغيل الفحص يدوياً عبر POST فقط (لحماية GET من CSRF)
    const { verifyAdminActionPermission } = await import("@/lib/supabase/client");
    const adminCookie = request.cookies.get("balaghni_admin_session")?.value || "";
    const token = bearer || adminCookie;
    if (token) {
      const check = await verifyAdminActionPermission(token, "manage_tags");
      if (check.authorized && check.profile?.role === "SUPER_ADMIN") {
        isAuthorized = true;
      }
    }
  }

  if (!isAuthorized) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized: CRON_SECRET or Super Admin POST session required." },
      { status: 401 }
    );
  }

  const forceAll = request.nextUrl.searchParams.get("force") === "true";
  const nowDate = new Date();
  const todayIso = nowDate.toISOString().slice(0, 10);

  try {
    const [
      { data: docs, error: docsError },
      { data: tags, error: tagsError },
      { data: stickers },
    ] = await Promise.all([
      supabaseAdmin.from("vehicle_documents").select("*"),
      supabaseAdmin
        .from("tags")
        .select("*")
        .neq("status", "REVOKED")
        .not("owner_phone", "is", null),
      supabaseAdmin.from("stickers").select("*"),
    ]);

    if (docsError) {
      return NextResponse.json(
        { ok: false, error: docsError.message },
        { status: 500 }
      );
    }
    if (tagsError) {
      return NextResponse.json(
        { ok: false, error: tagsError.message },
        { status: 500 }
      );
    }

    type TagTarget = {
      tagId: string;
      tagCode: string;
      ownerPhone: string;
      vehicleOrTag: string;
      subExpiryIso: string | null;
      subDaysRemaining: number | null;
      subscriptionActive: boolean;
      nabbihniEnabled: boolean;
      isGiftPromo: boolean;
      raw: Record<string, unknown>;
    };

    const tagByCode = new Map<string, TagTarget>();
    const tagById = new Map<string, TagTarget>();

    const stickerByCode = new Map<string, Record<string, unknown>>();
    for (const s of stickers || []) {
      const sRow = s as Record<string, unknown>;
      const sCode = String(sRow.code || "").toUpperCase().trim();
      if (sCode) stickerByCode.set(sCode, sRow);
    }

    const toSubscriptionCandidate = (
      rawTag: Record<string, unknown>
    ): SubscriptionExpiryCandidateInput | null => {
      const code = String(rawTag.tag_code || "").toUpperCase().trim();
      const phone = String(rawTag.owner_phone || "").trim();
      if (!code || !phone || phone === "-") return null;
      const sRow = stickerByCode.get(code);
      return {
        tagCode: code,
        ownerPhone: phone,
        status: rawTag.status ? String(rawTag.status) : null,
        subscriptionStatus:
          rawTag.subscription_status
            ? String(rawTag.subscription_status)
            : sRow?.status
            ? String(sRow.status)
            : null,
        planType:
          (sRow?.plan_type ? String(sRow.plan_type) : null) ||
          (rawTag.plan_type ? String(rawTag.plan_type) : null),
        packageType:
          (sRow?.package_type ? String(sRow.package_type) : null) ||
          (rawTag.package_type ? String(rawTag.package_type) : null),
        activationSource:
          (sRow?.activation_source ? String(sRow.activation_source) : null) ||
          (rawTag.activation_source ? String(rawTag.activation_source) : null),
        activatedAt: rawTag.activated_at ? String(rawTag.activated_at) : null,
        subscriptionStartsAt:
          (sRow?.subscription_starts_at
            ? String(sRow.subscription_starts_at)
            : null) ||
          (rawTag.subscription_starts_at
            ? String(rawTag.subscription_starts_at)
            : null),
        subscriptionExpiresAt:
          (sRow?.subscription_expires_at
            ? String(sRow.subscription_expires_at)
            : null) ||
          (rawTag.subscription_expires_at
            ? String(rawTag.subscription_expires_at)
            : null),
        lastSubReminderStage: rawTag.last_sub_reminder_stage
          ? String(rawTag.last_sub_reminder_stage)
          : null,
        lastSubReminderSentAt: rawTag.last_sub_reminder_sent_at
          ? String(rawTag.last_sub_reminder_sent_at)
          : null,
      };
    };

    const subCandidates: SubscriptionExpiryCandidateInput[] = [];

    for (const t of tags || []) {
      const row = t as Record<string, unknown>;
      const sRow = stickerByCode.get(
        String(row.tag_code || "").toUpperCase().trim()
      );
      const mergedRow: Record<string, unknown> = {
        ...row,
        ...(sRow?.plan_type ? { plan_type: sRow.plan_type } : {}),
        ...(sRow?.package_type ? { package_type: sRow.package_type } : {}),
        ...(sRow?.activation_source
          ? { activation_source: sRow.activation_source }
          : {}),
        ...(sRow?.subscription_starts_at
          ? { subscription_starts_at: sRow.subscription_starts_at }
          : {}),
        ...(sRow?.subscription_expires_at
          ? { subscription_expires_at: sRow.subscription_expires_at }
          : {}),
      };
      const code = String(mergedRow.tag_code || "").toUpperCase().trim();
      const id = String(mergedRow.id || "").trim();
      const phone = String(mergedRow.owner_phone || "").trim();
      if (!code || !phone || phone === "-") continue;

      const subCandidate = toSubscriptionCandidate(mergedRow);
      if (subCandidate) {
        subCandidates.push(subCandidate);
      }

      if (String(mergedRow.status || "").toUpperCase() !== "ACTIVE") {
        continue;
      }

      const subExpiryIso = resolveSubscriptionExpiryIso(mergedRow);
      const subDaysRemaining = subExpiryIso
        ? computeDaysUntil(subExpiryIso)
        : null;
      const subscriptionActive = isSubscriptionActiveForTag(
        mergedRow,
        subDaysRemaining
      );

      const rawFeatures = (mergedRow.features || {}) as Record<string, unknown>;
      const nabbihniEnabled =
        typeof rawFeatures.nabbihni_reminders === "boolean"
          ? rawFeatures.nabbihni_reminders
          : String(mergedRow.package_type || "").toLowerCase() !== "basic";
      const isGiftPromo =
        String(mergedRow.activation_source || "") === "gift_promo";

      const target: TagTarget & {
        nabbihniEnabled: boolean;
        isGiftPromo: boolean;
      } = {
        tagId: id,
        tagCode: code,
        ownerPhone: phone,
        vehicleOrTag: String(mergedRow.vehicle_make_model || code).trim(),
        subExpiryIso,
        subDaysRemaining,
        subscriptionActive,
        nabbihniEnabled,
        isGiftPromo,
        raw: mergedRow,
      };
      tagByCode.set(code, target);
      if (id) tagById.set(id, target);
    }

    const results: Array<{
      kind: "nabehni_document" | "nabehni_weekly_overdue" | "subscription_expiry";
      tagCode: string;
      stageKey: string;
      title: string;
      expiryDate: string;
      daysRemaining: number;
      whatsappOk: boolean;
      smsAttempted: boolean;
      smsOk: boolean;
      smsError?: string;
    }> = [];

    let suspendedDocumentsCount = 0;

    // 1. إشعارات انتهاء الاشتراك المعتمدة (السنوي: 30، 15، 5، 0، -7 | الشهري: 7، 0، -7) مع إعادة التحقق قبل الإرسال
    const subDispatch = await processSubscriptionExpiryNotifications({
      candidates: subCandidates,
      now: nowDate,
      forceAll,
      recheckCandidate: async (tagCode) => {
        const [{ data: freshTag }, { data: freshSticker }] = await Promise.all([
          supabaseAdmin
            .from("tags")
            .select("*")
            .eq("tag_code", tagCode)
            .maybeSingle(),
          supabaseAdmin
            .from("stickers")
            .select("*")
            .eq("code", tagCode)
            .maybeSingle(),
        ]);
        if (!freshTag) return null;
        if (freshSticker) {
          stickerByCode.set(tagCode, freshSticker as Record<string, unknown>);
        }
        return toSubscriptionCandidate(freshTag as Record<string, unknown>);
      },
      sendNotice: async (evaluated) =>
        sendWhatsappWithSmsFallback(
          evaluated.ownerPhone,
          evaluated.whatsappText,
          () =>
            sendSubscriptionExpirySms(
              evaluated.ownerPhone,
              evaluated.var1,
              evaluated.var2
            ),
          {
            twilioContentSid: TWILIO_CONTENT_SIDS.SUBSCRIPTION,
            twilioContentVariables: {
              "1": evaluated.var1,
              "2": evaluated.var2,
            },
          }
        ),
      markSent: async (tagCode, stageKey, sentAtIso) => {
        try {
          const { error } = await supabaseAdmin
            .from("tags")
            .update({
              last_sub_reminder_stage: stageKey,
              last_sub_reminder_sent_at: sentAtIso,
            })
            .eq("tag_code", tagCode);
          if (error) return { ok: false, error: error.message };
          return { ok: true };
        } catch (e) {
          return {
            ok: false,
            error: e instanceof Error ? e.message : "mark_sent_failed",
          };
        }
      },
    });

    for (const r of subDispatch.results) {
      if (!r.sent) continue;
      results.push({
        kind: "subscription_expiry",
        tagCode: r.tagCode,
        stageKey: r.stageKey,
        title:
          r.scheduleKind === "monthly"
            ? "اشتراك ملصق بَلِّغْنِي (شهري)"
            : "اشتراك ملصق بَلِّغْنِي (سنوي)",
        expiryDate: r.expiryDate,
        daysRemaining: r.daysRemaining,
        whatsappOk: r.whatsappOk,
        smsAttempted: r.smsAttempted,
        smsOk: r.smsOk,
        ...(r.smsError ? { smsError: r.smsError } : {}),
      });
    }

    // 2. تذكيرات خدمة «نَبِّهْنِي» (للمشتركين النشطين فقط — تتوقف فوراً إذا انتهى الاشتراك)
    for (const rawDoc of docs || []) {
      const doc = rawDoc as Record<string, unknown>;
      const docCode = String(doc.tag_code || doc.tagCode || "")
        .toUpperCase()
        .trim();
      const docTagId = String(doc.tag_id || doc.tagId || "").trim();
      const target =
        (docCode ? tagByCode.get(docCode) : undefined) ||
        (docTagId ? tagById.get(docTagId) : undefined);
      if (!target) continue;

      // الربط الشرطي: إذا انتهى اشتراك الملصق أو كانت الباقة لا تشمل «نَبِّهْنِي»، علّق التذكير
      if (!target.subscriptionActive || !target.nabbihniEnabled) {
        suspendedDocumentsCount += 1;
        continue;
      }

      const expiryRaw = String(doc.expiry_date || doc.expiryDate || "").trim();
      const daysRemaining = computeDaysUntil(expiryRaw);
      if (daysRemaining === null) continue;

      const isWeeklyOverdue =
        daysRemaining < 0 && Math.abs(daysRemaining) % 7 === 0;
      const isStageMilestone = NABEHNI_STAGE_DAYS.has(daysRemaining);

      if (!isStageMilestone && !isWeeklyOverdue) continue;

      const stageKey = isWeeklyOverdue
        ? `overdue_${Math.abs(daysRemaining)}`
        : `day_${daysRemaining}`;

      const lastStage = String(doc.last_reminder_stage || "").trim();
      const lastSentDate = String(doc.last_reminder_sent_at || "")
        .trim()
        .slice(0, 10);

      if (
        !forceAll &&
        (lastStage === stageKey || lastSentDate === todayIso)
      ) {
        continue;
      }

      const var2 = String(doc.title || "وثيقة المركبة").trim().slice(0, 25);
      const var3 = target.vehicleOrTag.trim().slice(0, 25);
      const var4 = formatSlashDate(expiryRaw);

      if (isWeeklyOverdue) {
        // المتابعة الأسبوعية بعد انتهاء وثيقة «نَبِّهْنِي» (طالما الاشتراك سارٍ): WhatsApp فقط بدون SMS
        const weeklyText = `(منصة بلّغني) خدمة نبّهني: تذكير أسبوعي — ${var2} سيارتك (${var3}) طاح من يوم ${var4} ومزال ما جددتاش، حدّث التاريخ في حسابك بعد التجديد باش نوقفو التذكير`;
        const waRes = await sendWhatsappAlertMessage(
          target.ownerPhone,
          weeklyText,
          null,
          {
            twilioContentSid: TWILIO_CONTENT_SIDS.WEEKLY_OVERDUE,
            twilioContentVariables: {
              "1": var2,
              "2": var3,
              "3": var4,
            },
          }
        );

        if (waRes.ok && doc.id) {
          try {
            await supabaseAdmin
              .from("vehicle_documents")
              .update({
                last_reminder_stage: stageKey,
                last_reminder_sent_at: new Date().toISOString(),
              })
              .eq("id", String(doc.id));
          } catch {
            // ignore if dedup columns are not yet present in remote table
          }
        }

        results.push({
          kind: "nabehni_weekly_overdue",
          tagCode: target.tagCode,
          stageKey,
          title: var2,
          expiryDate: var4,
          daysRemaining,
          whatsappOk: waRes.ok,
          smsAttempted: false,
          smsOk: false,
        });
        continue;
      }

      // المراحل الأربع (30، 14، 3، 0): WhatsApp أولاً، ثم SMS عند فشل WhatsApp فقط
      const phaseLabel = getNabehniPhaseLabel(daysRemaining, var2);
      if (!phaseLabel) continue;
      const var1 = phaseLabel.slice(0, 25);

      const whatsappText = `(منصة بلّغني) خدمة نبّهني: ${var1} ${var2} سيارتك (${var3}) تاريخ الانتهاء ${var4} — منصة بلّغني`;
      const delivery = await sendWhatsappWithSmsFallback(
        target.ownerPhone,
        whatsappText,
        () => sendNabehniReminderSms(target.ownerPhone, var1, var2, var3, var4),
        {
          twilioContentSid: TWILIO_CONTENT_SIDS.DOC_REMINDER,
          twilioContentVariables: {
            "1": var1,
            "2": var2,
            "3": var3,
            "4": var4,
          },
        }
      );

      if ((delivery.whatsappOk || delivery.smsOk) && doc.id) {
        try {
          await supabaseAdmin
            .from("vehicle_documents")
            .update({
              last_reminder_stage: stageKey,
              last_reminder_sent_at: new Date().toISOString(),
            })
            .eq("id", String(doc.id));
        } catch {
          // ignore if dedup columns are not yet present in remote table
        }
      }

      results.push({
        kind: "nabehni_document",
        tagCode: target.tagCode,
        stageKey,
        title: var2,
        expiryDate: var4,
        daysRemaining,
        ...delivery,
      });
    }

    return NextResponse.json({
      ok: true,
      checkedDocuments: (docs || []).length,
      checkedTags: tagByCode.size,
      suspendedDocumentsCount,
      remindersSent: results.filter((r) => r.kind === "nabehni_document").length,
      weeklyOverdueSent: results.filter(
        (r) => r.kind === "nabehni_weekly_overdue"
      ).length,
      subscriptionAlertsSent: results.filter(
        (r) => r.kind === "subscription_expiry"
      ).length,
      results,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Cron execution failed",
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleRemindersCron(request, false);
}

export async function POST(request: NextRequest) {
  return handleRemindersCron(request, true);
}
