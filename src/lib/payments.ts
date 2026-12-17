export type PaymentMethodId =
  | "cash"
  | "bank_card"
  | "bank_transfer"
  | "other_service";

export interface PaymentMethodDefinition {
  id: PaymentMethodId;
  labelAr: string;
  descriptionAr: string;
  confirmationMode: "manual_cash_confirmation" | "external_provider_api";
  extensible?: boolean;
}

export const PAYMENT_METHODS: readonly PaymentMethodDefinition[] = [
  {
    id: "cash",
    labelAr: "الدفع نقداً (كاش)",
    descriptionAr:
      "الدفع نقداً عند الاستلام أو عبر نقطة بيع معتمدة بعد تأكيد الاستلام.",
    confirmationMode: "manual_cash_confirmation",
  },
  {
    id: "bank_card",
    labelAr: "البطاقات المصرفية",
    descriptionAr:
      "الدفع بالبطاقات المصرفية عبر واجهة شركة الدفع المعتمدة فور ربطها.",
    confirmationMode: "external_provider_api",
  },
  {
    id: "bank_transfer",
    labelAr: "التحويل المصرفي",
    descriptionAr:
      "الدفع عبر التحويل المصرفي بعد التحقق وتأكيد الاستلام من المزود المعتمد.",
    confirmationMode: "external_provider_api",
  },
  {
    id: "other_service",
    labelAr: "خدمات الدفع الأخرى",
    descriptionAr:
      "فئة قابلة للتوسع لربط خدمات الدفع الإلكتروني من شركات الدفع المعتمدة لاحقاً.",
    confirmationMode: "external_provider_api",
    extensible: true,
  },
] as const;

export interface PaymentProviderAdapter {
  id: string;
  methodId: Exclude<PaymentMethodId, "cash">;
  verifyPayment(params: {
    paymentReference?: string | null;
    expectedAmountLyd: number;
  }): Promise<{
    confirmed: boolean;
    transactionId?: string;
    error?: string;
  }>;
}

const providerAdapters = new Map<
  Exclude<PaymentMethodId, "cash">,
  PaymentProviderAdapter
>();

export function registerPaymentProviderAdapter(
  adapter: PaymentProviderAdapter
): void {
  providerAdapters.set(adapter.methodId, adapter);
}

export function unregisterPaymentProviderAdapterForTest(
  methodId: Exclude<PaymentMethodId, "cash">
): void {
  providerAdapters.delete(methodId);
}

export function getPaymentProviderAdapter(
  methodId: PaymentMethodId
): PaymentProviderAdapter | null {
  if (methodId === "cash") return null;
  return providerAdapters.get(methodId) || null;
}

export function isExternalPaymentProviderConfigured(
  methodId: PaymentMethodId
): boolean {
  return getPaymentProviderAdapter(methodId) !== null;
}

export function normalizePaymentMethod(raw?: string | null): PaymentMethodId {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "cash" || val === "cod") {
    return "cash";
  }
  if (val === "bank_card" || val === "card" || val === "online") {
    return "bank_card";
  }
  if (val === "bank_transfer" || val === "transfer") {
    return "bank_transfer";
  }
  if (
    val === "other_service" ||
    val === "other" ||
    val === "payment_service"
  ) {
    return "other_service";
  }
  return "cash";
}

export async function verifyExternalPaymentConfirmation(params: {
  methodId: PaymentMethodId;
  paymentReference?: string | null;
  expectedAmountLyd: number;
}): Promise<{
  confirmed: boolean;
  code:
    | "CASH_REQUIRES_MANUAL_CONFIRMATION"
    | "PAYMENT_PROVIDER_PENDING"
    | "PROVIDER_CONFIRMED"
    | "PROVIDER_REJECTED";
  transactionId?: string;
  error?: string;
}> {
  if (params.methodId === "cash") {
    return {
      confirmed: false,
      code: "CASH_REQUIRES_MANUAL_CONFIRMATION",
      error: "الدفع نقداً يتطلب تأكيد الاستلام من الإدارة أو نقطة البيع المعتمدة.",
    };
  }

  const adapter = getPaymentProviderAdapter(params.methodId);
  if (!adapter) {
    return {
      confirmed: false,
      code: "PAYMENT_PROVIDER_PENDING",
      error:
        "بوابة الدفع الإلكتروني لهذه الوسيلة قيد الربط مع شركة الدفع المعتمدة ولم تُفعّل بعد. لا يمكن إتمام الدفع الإلكتروني دون تأكيد مزود دفع معتمد.",
    };
  }

  const verification = await adapter.verifyPayment({
    paymentReference: params.paymentReference,
    expectedAmountLyd: params.expectedAmountLyd,
  });

  if (!verification.confirmed) {
    return {
      confirmed: false,
      code: "PROVIDER_REJECTED",
      error:
        verification.error || "لم يتم تأكيد عملية الدفع من مزود الخدمة.",
    };
  }

  return {
    confirmed: true,
    code: "PROVIDER_CONFIRMED",
    transactionId: verification.transactionId,
  };
}
