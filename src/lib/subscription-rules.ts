export type SubscriptionPlanId = "monthly" | "yearly" | "gift";

export interface SubscriptionPlanDefinition {
  id: SubscriptionPlanId;
  nameAr: string;
  priceLyd: number;
  durationDays: number;
  periodLabelAr: string;
  manualRenewalOnly: true;
  refundable: false;
}

export const SUBSCRIPTION_PLANS: Record<
  SubscriptionPlanId,
  SubscriptionPlanDefinition
> = {
  monthly: {
    id: "monthly",
    nameAr: "الاشتراك الشهري",
    priceLyd: 10,
    durationDays: 30,
    periodLabelAr: "شهرياً (30 يوماً)",
    manualRenewalOnly: true,
    refundable: false,
  },
  yearly: {
    id: "yearly",
    nameAr: "الاشتراك السنوي",
    priceLyd: 99,
    durationDays: 365,
    periodLabelAr: "سنوياً (365 يوماً)",
    manualRenewalOnly: true,
    refundable: false,
  },
  gift: {
    id: "gift",
    nameAr: "باقة هدية - شهر مجاني",
    priceLyd: 0,
    durationDays: 30,
    periodLabelAr: "شهر مجاني (30 يوماً)",
    manualRenewalOnly: true,
    refundable: false,
  },
};

export function normalizeSubscriptionPlan(
  raw?: string | null
): SubscriptionPlanId {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "monthly" || val === "month" || val === "30d") {
    return "monthly";
  }
  if (val === "gift" || val === "gift_promo" || val === "free_month") {
    return "gift";
  }
  // Legacy "basic", "nabbihni", "premium", "elite", "annual", "year", "365d" default to yearly
  return "yearly";
}

export function getSubscriptionPriceLyd(planId: SubscriptionPlanId): number {
  return SUBSCRIPTION_PLANS[planId].priceLyd;
}

export function getSubscriptionDurationDays(planId: SubscriptionPlanId): number {
  return SUBSCRIPTION_PLANS[planId].durationDays;
}

export function addCalendarDaysUtcIso(startIso: string, days: number): string {
  const d = new Date(startIso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

export function computeSubscriptionWindow(
  planId: SubscriptionPlanId,
  nowIso: string = new Date().toISOString()
): {
  planId: SubscriptionPlanId;
  priceLyd: number;
  durationDays: number;
  startsAt: string;
  expiresAt: string;
  manualRenewalOnly: true;
  refundable: false;
} {
  const def = SUBSCRIPTION_PLANS[planId];
  return {
    planId,
    priceLyd: def.priceLyd,
    durationDays: def.durationDays,
    startsAt: nowIso,
    expiresAt: addCalendarDaysUtcIso(nowIso, def.durationDays),
    manualRenewalOnly: true,
    refundable: false,
  };
}

/**
 * Rule 04 / Authoritative Switch Rule:
 * Switching to yearly immediately ends the current subscription, forfeits any
 * remaining days (zero carry-over, zero prorated credit), and starts the
 * 365-day yearly term immediately at `nowIso`.
 */
export function computeImmediateSwitchToYearly(params: {
  currentExpiresAt?: string | null;
  nowIso?: string;
}): {
  planId: "yearly";
  priceLyd: 99;
  durationDays: 365;
  previousSubscriptionEndedAt: string;
  forfeitedRemainingDays: number;
  carryOverDays: 0;
  proratedCreditLyd: 0;
  startsAt: string;
  expiresAt: string;
  manualRenewalOnly: true;
  refundable: false;
} {
  const nowIso = params.nowIso || new Date().toISOString();
  const nowDate = new Date(nowIso);
  let forfeitedRemainingDays = 0;

  if (params.currentExpiresAt) {
    const prevExp = new Date(params.currentExpiresAt);
    if (!Number.isNaN(prevExp.getTime())) {
      const startToday = Date.UTC(
        nowDate.getUTCFullYear(),
        nowDate.getUTCMonth(),
        nowDate.getUTCDate()
      );
      const startPrevExp = Date.UTC(
        prevExp.getUTCFullYear(),
        prevExp.getUTCMonth(),
        prevExp.getUTCDate()
      );
      forfeitedRemainingDays = Math.max(
        0,
        Math.round((startPrevExp - startToday) / (1000 * 60 * 60 * 24))
      );
    }
  }

  return {
    planId: "yearly",
    priceLyd: 99,
    durationDays: 365,
    previousSubscriptionEndedAt: nowIso,
    forfeitedRemainingDays,
    carryOverDays: 0,
    proratedCreditLyd: 0,
    startsAt: nowIso,
    expiresAt: addCalendarDaysUtcIso(nowIso, 365),
    manualRenewalOnly: true,
    refundable: false,
  };
}

export function inferSubscriptionBillingCycle(params: {
  planType?: string | null;
  packageType?: string | null;
  activationSource?: string | null;
  startsAt?: string | null;
  expiresAt?: string | null;
}): "monthly" | "yearly" {
  const rawPlan = String(params.planType || "").trim().toLowerCase();
  const rawPkg = String(params.packageType || "").trim().toLowerCase();
  const src = String(params.activationSource || "").trim().toLowerCase();

  if (
    rawPlan === "monthly" ||
    rawPkg === "monthly" ||
    rawPlan === "gift" ||
    rawPlan === "gift_promo" ||
    rawPkg === "gift" ||
    rawPkg === "gift_promo" ||
    src === "gift_promo" ||
    src === "gift"
  ) {
    return "monthly";
  }
  if (rawPlan === "yearly" || rawPkg === "yearly") {
    return "yearly";
  }

  if (params.startsAt && params.expiresAt) {
    const startMs = new Date(params.startsAt).getTime();
    const expMs = new Date(params.expiresAt).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(expMs)) {
      const diffDays = Math.round((expMs - startMs) / (1000 * 60 * 60 * 24));
      if (diffDays > 0 && diffDays <= 45) {
        return "monthly";
      }
    }
  }

  return "yearly";
}
