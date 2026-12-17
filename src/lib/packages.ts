import {
  getSubscriptionDurationDays,
  getSubscriptionPriceLyd,
  normalizeSubscriptionPlan,
  SUBSCRIPTION_PLANS,
} from "@/lib/subscription-rules";

export type PackageType = "monthly" | "yearly" | "basic" | "nabbihni" | "elite";

export interface PackageFeatures {
  whatsapp: boolean;
  sms_fallback: boolean;
  nabbihni_reminders: boolean;
  photo_attachments: boolean;
  emergency_portal: boolean;
}

export interface PackageDefinition {
  id: PackageType;
  name: string;
  nameAr?: string;
  badge?: string;
  priceLyd: number | null;
  oldPriceLyd?: number | null;
  period: string;
  headerText?: string;
  subheaderText?: string;
  description: string;
  ctaLabel: string;
  featured?: boolean;
  featuresList: string[];
  permissions: PackageFeatures;
}

export const BASIC_FEATURES: PackageFeatures = {
  whatsapp: true,
  sms_fallback: false,
  nabbihni_reminders: false,
  photo_attachments: false,
  emergency_portal: false,
};

export const NABBIHNI_FEATURES: PackageFeatures = {
  whatsapp: true,
  sms_fallback: true,
  nabbihni_reminders: true,
  photo_attachments: true,
  emergency_portal: true,
};

export const PACKAGES: Record<PackageType, PackageDefinition> = {
  monthly: {
    id: "monthly",
    nameAr: SUBSCRIPTION_PLANS.monthly.nameAr,
    name: SUBSCRIPTION_PLANS.monthly.nameAr,
    badge: "اشتراك شهري",
    priceLyd: SUBSCRIPTION_PLANS.monthly.priceLyd,
    oldPriceLyd: null,
    period: SUBSCRIPTION_PLANS.monthly.periodLabelAr,
    description:
      "اشتراك شهري مرن لمدة 30 يوماً — تجديد يدوي بدون تجديد تلقائي.",
    ctaLabel: "اطلب الاشتراك الشهري",
    featured: false,
    featuresList: [
      "ملصق «بَلِّغْنِي» الأصلي المقاوم للشمس والماء",
      "استلام التنبيهات عبر SMS + واتساب",
      "إخفاء تام لرقم هاتفك عن الماسحين",
      "خدمة «نَبِّهْنِي» وبوابة طوارئ العائلة",
      "تجديد يدوي مرن (30 يوماً) بدون تجديد تلقائي",
    ],
    permissions: NABBIHNI_FEATURES,
  },
  yearly: {
    id: "yearly",
    nameAr: SUBSCRIPTION_PLANS.yearly.nameAr,
    name: SUBSCRIPTION_PLANS.yearly.nameAr,
    badge: "الأوفر سنوياً",
    priceLyd: SUBSCRIPTION_PLANS.yearly.priceLyd,
    oldPriceLyd: null,
    period: SUBSCRIPTION_PLANS.yearly.periodLabelAr,
    description:
      "تغطية كاملة لمدة 365 يوماً بسعر 99 د.ل — تجديد يدوي بدون تجديد تلقائي.",
    ctaLabel: "اطلب الاشتراك السنوي",
    featured: true,
    featuresList: [
      "ملصق «بَلِّغْنِي» الأصلي المقاوم للشمس والماء",
      "استلام التنبيهات عبر SMS + واتساب",
      "خدمة «نَبِّهْنِي» الذكية لتذكير مواعيد المركبة",
      "إرفاق صور توضيحية مع البلاغ",
      "بوابة طوارئ لإبلاغ 3 من أفراد عائلتك عند الحوادث",
      "حماية كاملة لمدة 365 يوماً",
    ],
    permissions: NABBIHNI_FEATURES,
  },
  basic: {
    id: "basic",
    name: SUBSCRIPTION_PLANS.monthly.nameAr,
    priceLyd: SUBSCRIPTION_PLANS.monthly.priceLyd,
    oldPriceLyd: null,
    period: SUBSCRIPTION_PLANS.monthly.periodLabelAr,
    description:
      "مثالية للاستخدام اليومي داخل المدينة مع حماية كاملة لخصوصية رقمك.",
    ctaLabel: "اطلب الاشتراك الشهري",
    featured: false,
    featuresList: [
      "ملصق «بَلِّغْنِي» الأصلي المقاوم للشمس والماء",
      "استلام التنبيهات عبر واتساب",
      "إخفاء تام لرقم هاتفك عن الماسحين",
      "كود تعريفي ليبي خاص (مثال: LY-123456)",
    ],
    permissions: BASIC_FEATURES,
  },
  nabbihni: {
    id: "nabbihni",
    name: SUBSCRIPTION_PLANS.yearly.nameAr,
    badge: "الأكثر طلباً في ليبيا",
    priceLyd: SUBSCRIPTION_PLANS.yearly.priceLyd,
    oldPriceLyd: null,
    period: SUBSCRIPTION_PLANS.yearly.periodLabelAr,
    description:
      "تغطية مزدوجة تضمن وصول التنبيه حتى بدون إنترنت، مع تذكير بمواعيد سيارتك وأمان لعائلتك.",
    ctaLabel: "اطلب الاشتراك السنوي",
    featured: true,
    featuresList: [
      "استلام التنبيهات عبر SMS + واتساب",
      "خدمة «نَبِّهْنِي» الذكية: تذكير تلقائي بمواعيد التأمين، رخصة القيادة، الفحص الفني، وتغيير الزيت",
      "إرفاق صور توضيحية مع البلاغ",
      "حماية ذكية ضد الإزعاج والرسائل غير اللاقة",
      "بوابة طوارئ لإبلاغ 3 من أفراد عائلتك عند الحوادث",
      "أولوية قصوى في توصيل الإشعارات الفورية",
    ],
    permissions: NABBIHNI_FEATURES,
  },
  elite: {
    id: "elite",
    name: "باقة إيليت للشركات",
    priceLyd: null,
    oldPriceLyd: null,
    period: "سنوياً",
    headerText: "تسعير مخصص",
    subheaderText: "لأسطول 10 سيارات فأكثر",
    description:
      "صمّم باقتك حسب حجم أسطولك، واختر المزايا التي تحتاجها شركتك فقط بسعر تنافسي.",
    ctaLabel: "خصّص باقتك",
    featured: false,
    featuresList: [
      "إمكانية تفصيل المزايا حسب الطلب (واتساب فقط، أو SMS + واتساب، أو خدمة «نَبِّهْنِي»)",
      "إدارة جميع سيارات الشركة وملصقاتها من حساب واحد موحّد",
      "ربط تنبيهات كل سيارة بالسائق أو بمسؤول الحركة مباشرة",
      "خصومات خاصة على الكميات لأساطيل 10 سيارات فأكثر",
      "مدير حساب مخصص لمتابعة وتفعيل ونقل ملصقات الأسطول بسرعة",
    ],
    permissions: NABBIHNI_FEATURES,
  },
};

export const CORPORATE_FEATURE_OPTIONS = [
  { id: "whatsapp", label: "تنبيهات واتساب" },
  { id: "sms_and_whatsapp", label: "SMS + واتساب" },
  { id: "nabbihni_reminders", label: "خدمة نَبِّهْنِي" },
  { id: "emergency_portal", label: "بوابة طوارئ الحوادث" },
  { id: "central_reports", label: "تقارير دورية وإدارة مركزية" },
] as const;

export type PlanType = "monthly" | "yearly" | "gift" | "basic" | "nabbihni";

export function resolvePlanType(params: {
  planType?: string | null;
  packageType?: string | null;
  activationSource?: string | null;
  notificationChannel?: string | null;
  defaultPlan?: PlanType;
}): PlanType {
  const rawPlan = String(params.planType || "").trim().toLowerCase();
  if (rawPlan === "gift" || rawPlan === "gift_promo" || rawPlan === "free_month") {
    return "gift";
  }
  if (rawPlan === "monthly" || rawPlan === "month" || rawPlan === "30d") {
    return "monthly";
  }
  if (rawPlan === "yearly" || rawPlan === "year" || rawPlan === "annual" || rawPlan === "365d") {
    return "yearly";
  }
  if (rawPlan === "basic" || rawPlan === "standard") {
    return "basic";
  }
  if (rawPlan === "nabbihni" || rawPlan === "premium" || rawPlan === "elite") {
    return "nabbihni";
  }

  const src = String(params.activationSource || "").trim().toLowerCase();
  if (src === "gift_promo" || src === "gift") {
    return "gift";
  }

  const rawPkg = String(params.packageType || "").trim().toLowerCase();
  if (rawPkg === "gift" || rawPkg === "gift_promo") {
    return "gift";
  }
  if (rawPkg === "monthly" || rawPkg === "month" || rawPkg === "30d") {
    return "monthly";
  }
  if (rawPkg === "yearly" || rawPkg === "year" || rawPkg === "annual" || rawPkg === "365d") {
    return "yearly";
  }
  if (rawPkg === "basic" || rawPkg === "standard") {
    return "basic";
  }
  if (rawPkg === "nabbihni" || rawPkg === "premium" || rawPkg === "elite") {
    return "nabbihni";
  }

  const ch = String(params.notificationChannel || "").trim().toUpperCase();
  if (ch === "WHATSAPP") {
    return "basic";
  }
  if (ch === "SMS") {
    return "gift";
  }
  if (ch === "BOTH") {
    return "yearly";
  }

  return params.defaultPlan || "yearly";
}

export function getPlanDisplayInfo(planType: PlanType): {
  planType: PlanType;
  badgeText: string;
  dashboardTitle: string;
  packageName: string;
} {
  if (planType === "gift") {
    return {
      planType: "gift",
      badgeText: "🎁 باقة هدية - شهر مجاني (30 يوماً)",
      dashboardTitle: "لوحة تحكم مركبتي — باقة هدية (شهر مجاني)",
      packageName: "باقة هدية - شهر مجاني (30 يوماً)",
    };
  }
  if (planType === "monthly") {
    return {
      planType: "monthly",
      badgeText: "📅 الاشتراك الشهري (10 د.ل / 30 يوماً)",
      dashboardTitle: "لوحة تحكم مركبتي — الاشتراك الشهري",
      packageName: "الاشتراك الشهري (10 د.ل / 30 يوماً)",
    };
  }
  if (planType === "yearly") {
    return {
      planType: "yearly",
      badgeText: "✨ الاشتراك السنوي (99 د.ل / 365 يوماً)",
      dashboardTitle: "لوحة تحكم مركبتي وخدمة «نَبِّهْنِي» — الاشتراك السنوي",
      packageName: "الاشتراك السنوي (99 د.ل / 365 يوماً)",
    };
  }
  if (planType === "nabbihni") {
    return {
      planType: "nabbihni",
      badgeText: "✨ الاشتراك السنوي — باقة نَبِّهْنِي (99 د.ل)",
      dashboardTitle: "لوحة تحكم مركبتي وخدمة «نَبِّهْنِي»",
      packageName: "الاشتراك السنوي (99 د.ل / 365 يوماً)",
    };
  }
  return {
    planType: "basic",
    badgeText: "الباقة الأساسية",
    dashboardTitle: "لوحة تحكم مركبتي — الباقة الأساسية",
    packageName: "الباقة الأساسية",
  };
}

export function normalizePackageType(raw?: string | null): PackageType {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "monthly" || val === "month" || val === "30d") return "monthly";
  if (val === "yearly" || val === "year" || val === "annual" || val === "365d") return "yearly";
  if (val === "basic" || val === "standard") return "basic";
  if (val === "elite" || val === "corporate") return "elite";
  if (val === "nabbihni" || val === "premium" || val === "gift" || val === "gift_promo") {
    return "nabbihni";
  }
  return "yearly";
}

export function getPackageConfig(raw?: string | null): PackageDefinition {
  return PACKAGES[normalizePackageType(raw)];
}

export function getDefaultFeaturesForPackage(
  raw?: string | null
): PackageFeatures {
  const val = String(raw || "").trim().toLowerCase();
  if (
    val === "monthly" ||
    val === "yearly" ||
    val === "gift" ||
    val === "gift_promo" ||
    val === "nabbihni" ||
    val === "elite" ||
    val === "corporate"
  ) {
    return { ...NABBIHNI_FEATURES };
  }
  const pkg = normalizePackageType(raw);
  if (pkg === "basic") return { ...BASIC_FEATURES };
  return { ...NABBIHNI_FEATURES };
}

export function getPackagePriceLyd(raw?: string | null): number {
  const planId = normalizeSubscriptionPlan(raw);
  return getSubscriptionPriceLyd(planId);
}

export function getPackageDurationDays(raw?: string | null): number {
  const planId = normalizeSubscriptionPlan(raw);
  return getSubscriptionDurationDays(planId);
}

export function computeCountdownDays(
  expiresAtIso?: string | null
): number | null {
  if (!expiresAtIso) return null;
  const target = new Date(expiresAtIso);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const startToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  const startTarget = Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate()
  );
  return Math.round((startTarget - startToday) / (1000 * 60 * 60 * 24));
}

export function formatSlashDateYmd(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}/${m}/${day}`;
}

export function getAdminWhatsappNumber(): string {
  return (
    process.env.ADMIN_WHATSAPP_NUMBER?.trim() || "218919009899"
  ).replace(/[^\d]/g, "");
}
