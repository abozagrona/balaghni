import { inferSubscriptionBillingCycle } from "@/lib/subscription-rules";

export const YEARLY_EXPIRY_SCHEDULE_DAYS = [30, 15, 5, 0, -7] as const;
export const MONTHLY_EXPIRY_SCHEDULE_DAYS = [7, 0, -7] as const;

const YEARLY_DAYS_SET = new Set<number>(YEARLY_EXPIRY_SCHEDULE_DAYS);
const MONTHLY_DAYS_SET = new Set<number>(MONTHLY_EXPIRY_SCHEDULE_DAYS);

export function computeUtcCalendarDaysRemaining(
  expiryDate: string,
  now: Date = new Date()
): number | null {
  const target = new Date(expiryDate);
  if (Number.isNaN(target.getTime())) return null;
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

export function formatExpirySlashDate(dateInput: string): string {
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

export function buildSubscriptionExpiryStageKey(
  scheduleKind: "monthly" | "yearly",
  expiryYmd: string,
  daysRemaining: number
): string {
  return `${scheduleKind}:${expiryYmd}:d${daysRemaining}`;
}

export function getApprovedSubscriptionStageVars(
  scheduleKind: "monthly" | "yearly",
  daysRemaining: number,
  slashExpiryDate: string
): { statusLabel: string; expiryDetail: string } | null {
  const allowed =
    scheduleKind === "monthly" ? MONTHLY_DAYS_SET : YEARLY_DAYS_SET;
  if (!allowed.has(daysRemaining)) {
    return null;
  }

  switch (daysRemaining) {
    case 30:
      return {
        statusLabel: "حيتم خلال 30 يوماً",
        expiryDetail: `تاريخ الانتهاء ${slashExpiryDate}`,
      };
    case 15:
      return {
        statusLabel: "حيتم خلال 15 يوماً",
        expiryDetail: `تاريخ الانتهاء ${slashExpiryDate}`,
      };
    case 7:
      return {
        statusLabel: "حيتم خلال 7 أيام",
        expiryDetail: `تاريخ الانتهاء ${slashExpiryDate}`,
      };
    case 5:
      return {
        statusLabel: "حيتم خلال 5 أيام",
        expiryDetail: `تاريخ الانتهاء ${slashExpiryDate}`,
      };
    case 0:
      return {
        statusLabel: "حيتم اليوم",
        expiryDetail: `تاريخ الانتهاء ${slashExpiryDate}`,
      };
    case -7:
      return {
        statusLabel: "توقّف حالياً",
        expiryDetail: "تمّ من 7 أيام",
      };
    default:
      return null;
  }
}

export interface SubscriptionExpiryCandidateInput {
  tagCode: string;
  ownerPhone: string;
  status?: string | null;
  subscriptionStatus?: string | null;
  planType?: string | null;
  packageType?: string | null;
  activationSource?: string | null;
  activatedAt?: string | null;
  subscriptionStartsAt?: string | null;
  subscriptionExpiresAt?: string | null;
  lastSubReminderStage?: string | null;
  lastSubReminderSentAt?: string | null;
}

export interface EvaluatedSubscriptionExpiryCandidate {
  shouldSend: boolean;
  skipReason?:
    | "revoked_or_cancelled"
    | "missing_expiry"
    | "not_milestone_day"
    | "duplicate_stage";
  tagCode: string;
  ownerPhone: string;
  scheduleKind: "monthly" | "yearly";
  daysRemaining: number | null;
  expiryYmd: string;
  slashDate: string;
  stageKey: string;
  var1: string;
  var2: string;
  whatsappText: string;
}

export function resolveCandidateExpiryYmd(
  input: SubscriptionExpiryCandidateInput,
  scheduleKind: "monthly" | "yearly"
): string | null {
  const explicit = String(input.subscriptionExpiresAt || "").trim();
  if (explicit) {
    const d = new Date(explicit);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  const startRaw = String(
    input.subscriptionStartsAt || input.activatedAt || ""
  ).trim();
  if (!startRaw) return null;
  const startDate = new Date(startRaw);
  if (Number.isNaN(startDate.getTime())) return null;
  const durationDays = scheduleKind === "monthly" ? 30 : 365;
  startDate.setUTCDate(startDate.getUTCDate() + durationDays);
  return startDate.toISOString().slice(0, 10);
}

export function evaluateSubscriptionExpiryCandidate(
  input: SubscriptionExpiryCandidateInput,
  now: Date = new Date(),
  forceAll: boolean = false
): EvaluatedSubscriptionExpiryCandidate {
  const tagStatus = String(input.status || "").trim().toUpperCase();
  const subStatus = String(input.subscriptionStatus || "")
    .trim()
    .toUpperCase();

  const scheduleKind = inferSubscriptionBillingCycle({
    planType: input.planType,
    packageType: input.packageType,
    activationSource: input.activationSource,
    startsAt: input.subscriptionStartsAt || input.activatedAt,
    expiresAt: input.subscriptionExpiresAt,
  });

  if (
    tagStatus === "REVOKED" ||
    subStatus === "CANCELLED" ||
    subStatus === "SUSPENDED"
  ) {
    return {
      shouldSend: false,
      skipReason: "revoked_or_cancelled",
      tagCode: input.tagCode,
      ownerPhone: input.ownerPhone,
      scheduleKind,
      daysRemaining: null,
      expiryYmd: "",
      slashDate: "",
      stageKey: "",
      var1: "",
      var2: "",
      whatsappText: "",
    };
  }

  const expiryYmd = resolveCandidateExpiryYmd(input, scheduleKind);
  if (!expiryYmd) {
    return {
      shouldSend: false,
      skipReason: "missing_expiry",
      tagCode: input.tagCode,
      ownerPhone: input.ownerPhone,
      scheduleKind,
      daysRemaining: null,
      expiryYmd: "",
      slashDate: "",
      stageKey: "",
      var1: "",
      var2: "",
      whatsappText: "",
    };
  }

  const daysRemaining = computeUtcCalendarDaysRemaining(expiryYmd, now);
  if (daysRemaining === null) {
    return {
      shouldSend: false,
      skipReason: "missing_expiry",
      tagCode: input.tagCode,
      ownerPhone: input.ownerPhone,
      scheduleKind,
      daysRemaining: null,
      expiryYmd,
      slashDate: "",
      stageKey: "",
      var1: "",
      var2: "",
      whatsappText: "",
    };
  }

  const slashDate = formatExpirySlashDate(expiryYmd);
  const vars = getApprovedSubscriptionStageVars(
    scheduleKind,
    daysRemaining,
    slashDate
  );
  if (!vars) {
    return {
      shouldSend: false,
      skipReason: "not_milestone_day",
      tagCode: input.tagCode,
      ownerPhone: input.ownerPhone,
      scheduleKind,
      daysRemaining,
      expiryYmd,
      slashDate,
      stageKey: "",
      var1: "",
      var2: "",
      whatsappText: "",
    };
  }

  const stageKey = buildSubscriptionExpiryStageKey(
    scheduleKind,
    expiryYmd,
    daysRemaining
  );
  const lastStage = String(input.lastSubReminderStage || "").trim();

  if (!forceAll && lastStage === stageKey) {
    return {
      shouldSend: false,
      skipReason: "duplicate_stage",
      tagCode: input.tagCode,
      ownerPhone: input.ownerPhone,
      scheduleKind,
      daysRemaining,
      expiryYmd,
      slashDate,
      stageKey,
      var1: "",
      var2: "",
      whatsappText: "",
    };
  }

  const var1 = vars.statusLabel.slice(0, 25);
  const var2 = vars.expiryDetail.slice(0, 30);
  const whatsappText = `(منصة بلّغني): اشتراك ملصق بلّغني ${var1} لاستمرار الخدمة (${var2}) — منصة بلّغني`;

  return {
    shouldSend: true,
    tagCode: input.tagCode,
    ownerPhone: input.ownerPhone,
    scheduleKind,
    daysRemaining,
    expiryYmd,
    slashDate,
    stageKey,
    var1,
    var2,
    whatsappText,
  };
}

export interface SubscriptionNotificationDispatchResult {
  tagCode: string;
  scheduleKind: "monthly" | "yearly";
  stageKey: string;
  expiryDate: string;
  daysRemaining: number;
  sent: boolean;
  suppressedReason?: "renewed_or_changed" | "duplicate_stage" | "not_eligible";
  whatsappOk: boolean;
  smsAttempted: boolean;
  smsOk: boolean;
  smsError?: string;
  markSentError?: string;
}

export async function processSubscriptionExpiryNotifications(params: {
  candidates: SubscriptionExpiryCandidateInput[];
  now?: Date;
  forceAll?: boolean;
  recheckCandidate: (
    tagCode: string
  ) => Promise<SubscriptionExpiryCandidateInput | null>;
  sendNotice: (
    evaluated: EvaluatedSubscriptionExpiryCandidate
  ) => Promise<{
    whatsappOk: boolean;
    smsAttempted: boolean;
    smsOk: boolean;
    smsError?: string;
  }>;
  markSent: (
    tagCode: string,
    stageKey: string,
    sentAtIso: string
  ) => Promise<{ ok: boolean; error?: string }>;
}): Promise<{
  results: SubscriptionNotificationDispatchResult[];
  suppressedCount: number;
}> {
  const now = params.now || new Date();
  const forceAll = Boolean(params.forceAll);
  const results: SubscriptionNotificationDispatchResult[] = [];
  let suppressedCount = 0;

  for (const candidate of params.candidates) {
    const initial = evaluateSubscriptionExpiryCandidate(
      candidate,
      now,
      forceAll
    );
    if (!initial.shouldSend || initial.daysRemaining === null) {
      continue;
    }

    // Re-check latest subscription state right before outbound send so a concurrent
    // renewal immediately suppresses pending or -7 post-expiry notifications.
    const fresh = await params.recheckCandidate(candidate.tagCode);
    if (!fresh) {
      suppressedCount += 1;
      results.push({
        tagCode: initial.tagCode,
        scheduleKind: initial.scheduleKind,
        stageKey: initial.stageKey,
        expiryDate: initial.slashDate,
        daysRemaining: initial.daysRemaining,
        sent: false,
        suppressedReason: "not_eligible",
        whatsappOk: false,
        smsAttempted: false,
        smsOk: false,
      });
      continue;
    }

    const rechecked = evaluateSubscriptionExpiryCandidate(fresh, now, forceAll);
    if (
      !rechecked.shouldSend ||
      rechecked.stageKey !== initial.stageKey ||
      rechecked.expiryYmd !== initial.expiryYmd ||
      rechecked.daysRemaining !== initial.daysRemaining
    ) {
      suppressedCount += 1;
      results.push({
        tagCode: initial.tagCode,
        scheduleKind: initial.scheduleKind,
        stageKey: initial.stageKey,
        expiryDate: initial.slashDate,
        daysRemaining: initial.daysRemaining,
        sent: false,
        suppressedReason:
          rechecked.skipReason === "duplicate_stage"
            ? "duplicate_stage"
            : "renewed_or_changed",
        whatsappOk: false,
        smsAttempted: false,
        smsOk: false,
      });
      continue;
    }

    const delivery = await params.sendNotice(rechecked);
    let markSentError: string | undefined;
    if (delivery.whatsappOk || delivery.smsOk) {
      const markRes = await params.markSent(
        rechecked.tagCode,
        rechecked.stageKey,
        now.toISOString()
      );
      if (!markRes.ok) {
        markSentError = markRes.error || "failed_to_record_stage";
      }
    }

    results.push({
      tagCode: rechecked.tagCode,
      scheduleKind: rechecked.scheduleKind,
      stageKey: rechecked.stageKey,
      expiryDate: rechecked.slashDate,
      daysRemaining: rechecked.daysRemaining,
      sent: delivery.whatsappOk || delivery.smsOk,
      whatsappOk: delivery.whatsappOk,
      smsAttempted: delivery.smsAttempted,
      smsOk: delivery.smsOk,
      ...(delivery.smsError ? { smsError: delivery.smsError } : {}),
      ...(markSentError ? { markSentError } : {}),
    });
  }

  return { results, suppressedCount };
}
