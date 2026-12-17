"use client";

import * as React from "react";
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  Gift,
  KeyRound,
  LoaderCircle,
  PackageCheck,
  RefreshCw,
  ShoppingBag,
  Store,
  Trash2,
  Upload,
  UserPlus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  computeCountdownDays,
  formatSlashDateYmd,
  getPackageConfig,
  getPackageDurationDays,
  type PackageFeatures,
} from "@/lib/packages";

interface VendorItem {
  id: string;
  name: string;
  phone: string;
  city?: string | null;
  isActive: boolean;
  totalCustodyCount?: number;
  activatedByVendorCount?: number;
  unsettledAmountLyd?: number;
  totalCashCollectedLyd?: number;
}

interface CorporateLeadItem {
  id: string;
  companyName: string;
  contactName: string;
  phone: string;
  fleetSize: number;
  selectedFeatures: string[];
  notes?: string | null;
  status: string;
  createdAt: string;
}

interface UnassignedOrderItem {
  id: string;
  orderRef: string;
  customerName: string;
  customerPhone: string;
  packageType: string;
  totalLyd: number;
  createdAt: string;
}

interface AdminOrderItem {
  id: string;
  orderCode: string;
  customerName: string;
  customerPhone: string;
  city: string;
  address: string;
  vehicleModel?: string | null;
  packageType: string;
  quantity: number;
  totalLyd: number;
  paymentMethod: "online" | "cod";
  paymentStatus: string;
  assignedTagCode?: string | null;
  status: string;
  subscriptionStartsAt?: string | null;
  subscriptionExpiresAt?: string | null;
  createdAt: string;
}

interface GiftStickerRow {
  code: string;
  isLinked: boolean;
  ownerPhone: string | null;
  ownerName: string | null;
  vehicleInfo: string | null;
  subscriptionStartsAt: string | null;
  subscriptionExpiresAt: string | null;
  createdAt: string;
}

interface GiftSummaryState {
  totalGifts: number;
  linkedGifts: number;
  unlinkedGifts: number;
  items: GiftStickerRow[];
}

export function AdminLifecyclePanel({
  viewMode = "all",
  isSuperAdmin = false,
  permissions = [],
}: {
  viewMode?: "all" | "orders" | "partners" | "gifts" | "treasury";
  isSuperAdmin?: boolean;
  permissions?: string[];
}) {
  const [loading, setLoading] = React.useState(true);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const [vendors, setVendors] = React.useState<VendorItem[]>([]);
  const [corporateLeads, setCorporateLeads] = React.useState<
    CorporateLeadItem[]
  >([]);
  const [unassignedOrders, setUnassignedOrders] = React.useState<
    UnassignedOrderItem[]
  >([]);
  const [orders, setOrders] = React.useState<AdminOrderItem[]>([]);
  const [availableStickers, setAvailableStickers] = React.useState<string[]>(
    []
  );
  const [giftSummary, setGiftSummary] = React.useState<GiftSummaryState>({
    totalGifts: 0,
    linkedGifts: 0,
    unlinkedGifts: 0,
    items: [],
  });
  const [treasury, setTreasury] = React.useState<{
    openCashTotalLyd: number;
    openCashCount: number;
    todaySalesLyd: number;
    todayCount: number;
    monthSalesLyd: number;
    monthCount: number;
    yearSalesLyd: number;
    yearCount: number;
    entries: Array<{
      id: string;
      tagCode: string;
      orderCode?: string | null;
      customerName: string;
      operationType: "new_sale" | "gift_upgrade" | "gift_free";
      packageType: string;
      amountLyd: number;
      paymentMethod: "cash" | "online" | "free";
      custodyStatus: "open" | "closed" | "settled";
      createdAt: string;
    }>;
  }>({
    openCashTotalLyd: 0,
    openCashCount: 0,
    todaySalesLyd: 0,
    todayCount: 0,
    monthSalesLyd: 0,
    monthCount: 0,
    yearSalesLyd: 0,
    yearCount: 0,
    entries: [],
  });

  // CSV / TXT sticker import
  const [importCodesText, setImportCodesText] = React.useState("");
  const [importFileName, setImportFileName] = React.useState("");

  // Order sticker linking selection
  const [selectedOrderSticker, setSelectedOrderSticker] = React.useState<
    Record<string, string>
  >({});

  // Vendor creation & assignment
  const [vendorName, setVendorName] = React.useState("");
  const [vendorPhone, setVendorPhone] = React.useState("");
  const [vendorCity, setVendorCity] = React.useState("");
  const [vendorPin, setVendorPin] = React.useState("");
  const [assignVendorId, setAssignVendorId] = React.useState("");
  const [assignCodesText, setAssignCodesText] = React.useState("");

  // Gift batch
  const [giftCodesText, setGiftCodesText] = React.useState("");
  const [giftFileName, setGiftFileName] = React.useState("");

  // Unassigned order assignment
  const [orderAssignCode, setOrderAssignCode] = React.useState<
    Record<string, string>
  >({});

  // Corporate customizer
  const [corpName, setCorpName] = React.useState("");
  const [corpPhone, setCorpPhone] = React.useState("");
  const [corpCodesText, setCorpCodesText] = React.useState("");
  const [corpFeatures, setCorpFeatures] = React.useState<PackageFeatures>({
    whatsapp: true,
    sms_fallback: true,
    photo_attachments: true,
    nabbihni_reminders: true,
    emergency_portal: true,
  });

  // Reset subscription start date
  const [resetOrderRef, setResetOrderRef] = React.useState("");

  const getAdminLifecycleHeaders = React.useCallback(() => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (typeof window !== "undefined") {
      try {
        const raw =
          window.sessionStorage.getItem("balaghni_enterprise_admin_session") ||
          window.localStorage.getItem("balaghni_enterprise_admin_session") ||
          window.sessionStorage.getItem("balaghni_admin_profile_session") ||
          window.localStorage.getItem("balaghni_admin_profile_session");
        if (raw) {
          const parsed = JSON.parse(raw) as { sessionToken?: string };
          if (parsed?.sessionToken) {
            headers.Authorization = `Bearer ${parsed.sessionToken}`;
          }
        }
      } catch {
        // ignore
      }
    }
    return headers;
  }, []);

  const fetchLifecycle = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/lifecycle", {
        cache: "no-store",
        credentials: "same-origin",
        headers: getAdminLifecycleHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setVendors(Array.isArray(data.vendors) ? data.vendors : []);
        setCorporateLeads(
          Array.isArray(data.corporateLeads) ? data.corporateLeads : []
        );
        setUnassignedOrders(
          Array.isArray(data.unassignedPaidOrders)
            ? data.unassignedPaidOrders
            : []
        );
        setOrders(Array.isArray(data.orders) ? data.orders : []);
        setAvailableStickers(
          Array.isArray(data.availableStickers) ? data.availableStickers : []
        );
        if (data.giftSummary) {
          setGiftSummary(data.giftSummary);
        }
        if (data.treasury) {
          setTreasury(data.treasury);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [getAdminLifecycleHeaders]);

  React.useEffect(() => {
    fetchLifecycle();
  }, [fetchLifecycle]);

  React.useEffect(() => {
    const onUpdated = () => {
      void fetchLifecycle();
    };
    window.addEventListener("balaghni:orders-updated", onUpdated);
    return () => {
      window.removeEventListener("balaghni:orders-updated", onUpdated);
    };
  }, [fetchLifecycle]);

  const runAction = async (
    actionKey: string,
    payload: Record<string, unknown>,
    onSuccess?: () => void
  ) => {
    setBusyAction(actionKey);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/lifecycle", {
        method: "POST",
        credentials: "same-origin",
        headers: getAdminLifecycleHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setMessage({
          type: "err",
          text: data.error || "تعذر تنفيذ العملية.",
        });
        return;
      }
      setMessage({
        type: "ok",
        text: data.message || "تم تنفيذ العملية بنجاح.",
      });
      onSuccess?.();
      await fetchLifecycle();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("balaghni:orders-updated"));
      }
    } catch {
      setMessage({ type: "err", text: "خطأ في الاتصال بالخادم." });
    } finally {
      setBusyAction(null);
    }
  };

  const parseCodes = (raw: string) =>
    raw
      .split(/[\s,،]+/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-black text-white">
            {viewMode === "gifts"
              ? "ملصقات الهدايا (شهر مجاني) — حصري للمدير الرئيسي"
              : viewMode === "treasury"
                ? "منظومة المبيعات والخزينة (إغلاق العُهَد)"
                : viewMode === "partners"
                  ? "إدارة الباقات، المحلات/نقاط البيع، والشركات/الأساطيل"
                  : viewMode === "orders"
                    ? "الطلبات الواردة وربط الملصقات"
                    : "إدارة الباقات، المحلات، والشركات"}
          </h2>
          <p className="text-xs text-white/60">
            {viewMode === "gifts"
              ? "استيراد وتفعيل مسبق لملصقات الهدايا (30 يوماً مجاناً) مع تتبع حالة الارتباط بالهاتف."
              : viewMode === "treasury"
                ? "توثيق تلقائي لجميع المبيعات المدفوعة وترقيات الهدايا، ومتابعة عهدة الكاش المفتوحة وإغلاقها يومياً."
                : viewMode === "partners"
                  ? "النموذج الديناميكي والملف المالي الشامل لكل محل وشركة (الملصقات المفعّلة وغير المفعّلة، المبيعات، المسدد، وصافي المديونية)."
                  : "تحكم كامل في الطلبات ودورة حياة الملصقات وحسابات التجار والشركات."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchLifecycle}
            disabled={loading}
            className="rounded-xl border-white/15 bg-white/5 text-white hover:bg-white/10"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث البيانات</span>
          </Button>
          {isSuperAdmin && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busyAction === "wipe_all"}
            onClick={() => {
              const proceed = window.confirm(
                "تحذير خطير: سيتم مسح جميع الطلبات والبلاغات والملصقات القديمة في بيئة التطوير فقط (هذه العملية محظورة نهائياً في الإنتاج والمعاينة، ولا تمس سجل التدقيق). هل تريد المتابعة؟"
              );
              if (!proceed) return;
              const typed = window.prompt(
                "للتأكيد النهائي اكتب العبارة التالية حرفياً:\nWIPE_NON_PRODUCTION_DATA"
              );
              if (typed?.trim() !== "WIPE_NON_PRODUCTION_DATA") {
                setMessage({
                  type: "err",
                  text: "تم إلغاء عملية المسح لأن عبارة التأكيد غير مطابقة.",
                });
                return;
              }
              runAction("wipe_all", {
                action: "wipe_all_old_data",
                confirmWipe: true,
                confirmationText: typed.trim(),
              });
            }}
            className="rounded-xl border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="h-4 w-4" />
            <span>مسح كافة البيانات القديمة</span>
          </Button>
          )}
        </div>
      </div>

      {message && (
        <div
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs font-bold ${
            message.type === "ok"
              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/35 bg-rose-500/10 text-rose-300"
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{message.text}</span>
        </div>
      )}

      {/* 0. أداة استيراد مخزون غير مخصص (.csv / .txt) */}
      {(viewMode === "all" ||
        (viewMode === "partners" &&
          (isSuperAdmin || permissions.includes("import_batches")))) && (
      <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-black text-white">
            <Upload className="h-4 w-4 text-primary" />
            <span>استيراد ملف أكواد ملصقات إلى المخزن (.csv أو .txt)</span>
          </h3>
          <span className="rounded-full bg-white/5 px-3 py-1 text-[11px] font-bold text-white/70">
            مخزون غير مخصص بالمخزن: {availableStickers.length} ملصق (unactivated)
          </span>
        </div>

        <p className="text-xs text-white/65">
          ارفع ملف CSV أو TXT يحتوي على أكواد بصيغة{" "}
          <span dir="ltr" className="font-mono text-white">
            LY-XXXX-XXXX
          </span>{" "}
          لحفظها في المخزون بحالة{" "}
          <span dir="ltr" className="font-mono text-emerald-300">
            unactivated
          </span>{" "}
          دون تخصيص فوري حتى يتم توزيعها لاحقاً (ميزة Scratch-PIN ملغاة نهائياً).
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-4 py-2 text-xs font-bold text-white hover:bg-white/10">
            <Upload className="h-4 w-4 text-primary" />
            <span>
              {importFileName
                ? `الملف المحدد: ${importFileName}`
                : "اختر ملف (.csv أو .txt)"}
            </span>
            <input
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setImportFileName(file.name);
                const reader = new FileReader();
                reader.onload = () => {
                  const text = String(reader.result || "");
                  const lines = text
                    .split(/\r?\n/)
                    .map((l) => l.replace(/["']/g, "").trim())
                    .filter((l) => l && l.toLowerCase() !== "code");
                  setImportCodesText(lines.join("\n"));
                };
                reader.readAsText(file);
              }}
            />
          </label>

          <Button
            type="button"
            size="sm"
            disabled={!importCodesText.trim() || busyAction === "import_csv"}
            onClick={() =>
              runAction(
                "import_csv",
                {
                  action: "import_stickers",
                  codes: parseCodes(importCodesText),
                },
                () => {
                  setImportCodesText("");
                  setImportFileName("");
                }
              )
            }
            className="rounded-xl"
          >
            {busyAction === "import_csv" && (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            )}
            <span>استيراد الأكواد إلى المخزن</span>
          </Button>
        </div>

        <textarea
          rows={3}
          dir="ltr"
          placeholder="أو الصق الأكواد هنا مباشرة (كود في كل سطر):&#10;LY-XXXX-XXXX"
          value={importCodesText}
          onChange={(e) => setImportCodesText(e.target.value)}
          className="w-full rounded-xl border border-white/15 bg-black/40 p-2.5 font-mono text-xs text-white outline-none focus:border-primary"
        />
      </section>
      )}

      {/* 0.5. جدول جميع الطلبات (الأونلاين + الدفع عند الاستلام) مع ربط الملصقات */}
      {(viewMode === "all" || viewMode === "orders") && (
      <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-black text-white">
            <ShoppingBag className="h-4 w-4 text-primary" />
            <span>جميع طلبات المتجر والتفعيل ({orders.length})</span>
          </h3>
          {orders.filter(
            (o) =>
              o.paymentMethod === "cod" &&
              (o.status === "pending_delivery" || o.paymentStatus === "pending_cod")
          ).length > 0 && (
            <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-3 py-1 text-[11px] font-black text-amber-300">
              طلبات كاش بانتظار التوصيل والدفع:{" "}
              {
                orders.filter(
                  (o) =>
                    o.paymentMethod === "cod" &&
                    (o.status === "pending_delivery" ||
                      o.paymentStatus === "pending_cod")
                ).length
              }
            </span>
          )}
        </div>

        {orders.length === 0 ? (
          <p className="text-xs text-white/50">لا توجد طلبات مسجلة حالياً.</p>
        ) : (
          <div className="space-y-3">
            {orders.map((ord) => {
              const pkg = getPackageConfig(ord.packageType);
              const daysLeft = computeCountdownDays(ord.subscriptionExpiresAt);
              const isOnline = ord.paymentMethod === "online";
              const isCancelled =
                ord.status === "cancelled" || ord.paymentStatus === "cancelled";
              const isPendingCod =
                !isOnline &&
                !isCancelled &&
                (ord.status === "pending_delivery" ||
                  ord.paymentStatus === "pending_cod");
              const chosenSticker =
                selectedOrderSticker[ord.id] ?? availableStickers[0] ?? "";

              return (
                <div
                  key={ord.id}
                  className={`rounded-2xl border p-4 space-y-3 ${
                    isPendingCod
                      ? "border-amber-500/35 bg-amber-500/[0.04]"
                      : isCancelled
                        ? "border-red-500/20 bg-red-500/[0.02] opacity-70"
                        : "border-white/10 bg-white/[0.03]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        dir="ltr"
                        className="font-mono text-xs font-black text-primary"
                      >
                        {ord.orderCode}
                      </span>
                      <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-bold text-white">
                        {pkg.name} ({ord.totalLyd} د.ل)
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          isOnline
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {isOnline ? "دفع أونلاين ✅" : "دفع كاش عند الاستلام 💵"}
                      </span>
                    </div>

                    {isCancelled ? (
                      <span className="rounded-full border border-red-500/35 bg-red-500/15 px-3 py-1 text-[11px] font-bold text-red-300">
                        طلب ملغى
                      </span>
                    ) : isPendingCod ? (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/20 px-3 py-1 text-[11px] font-black text-amber-300">
                        بانتظار التوصيل والدفع
                        {ord.assignedTagCode ? ` · محجوز: ${ord.assignedTagCode}` : ""}
                      </span>
                    ) : ord.assignedTagCode ? (
                      <span
                        dir="ltr"
                        className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 font-mono text-xs font-bold text-emerald-300"
                      >
                        مفعّل ومرتبط بالملصق: {ord.assignedTagCode}
                      </span>
                    ) : (
                      <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-3 py-1 text-[11px] font-bold text-amber-300">
                        بانتظار ربط ملصق
                      </span>
                    )}
                  </div>

                  <div className="grid gap-2 text-xs text-white/80 sm:grid-cols-2 lg:grid-cols-5">
                    <div>
                      <span className="text-white/50">الزبون: </span>
                      <strong className="text-white">{ord.customerName}</strong>
                    </div>
                    <div>
                      <span className="text-white/50">الهاتف: </span>
                      <span dir="ltr" className="font-mono text-white">
                        {ord.customerPhone}
                      </span>
                      {ord.customerPhone && (
                        <span className="ms-2 inline-flex items-center gap-1">
                          <a
                            href={`tel:${ord.customerPhone}`}
                            className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-white/80 hover:bg-white/20"
                          >
                            اتصال
                          </a>
                          <a
                            href={`https://wa.me/${(() => {
                              const d = String(ord.customerPhone || "").replace(/\D/g, "");
                              return d.startsWith("0")
                                ? `218${d.slice(1)}`
                                : d.startsWith("218")
                                ? d
                                : `218${d}`;
                            })()}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/30"
                          >
                            واتساب
                          </a>
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-white/50">السيارة: </span>
                      <span className="font-bold text-white">
                        {ord.vehicleModel || "—"}
                      </span>
                    </div>
                    <div>
                      <span className="text-white/50">المدينة والعنوان: </span>
                      <span>
                        {ord.city} — {ord.address}
                      </span>
                    </div>
                    <div>
                      <span className="text-white/50">الاشتراك: </span>
                      {isPendingCod ? (
                        <span className="font-bold text-amber-300">
                          يبدأ عند تأكيد التسليم ({getPackageDurationDays(ord.packageType)} يوماً)
                        </span>
                      ) : isCancelled ? (
                        <span className="text-red-300">ملغى</span>
                      ) : (
                        <>
                          <span>
                            {formatSlashDateYmd(ord.subscriptionStartsAt)} ⟵{" "}
                            {formatSlashDateYmd(ord.subscriptionExpiresAt)}
                          </span>
                          {daysLeft !== null && (
                            <span className="ms-1.5 font-bold text-sky-300">
                              (باقي {Math.max(0, daysLeft)} يوم)
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {isPendingCod && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-amber-500/20 pt-3">
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          busyAction === `confirm-${ord.id}` ||
                          busyAction === `cancel-${ord.id}`
                        }
                        onClick={() =>
                          runAction(`confirm-${ord.id}`, {
                            action: "confirm_cod_delivery",
                            orderId: ord.id,
                            orderCode: ord.orderCode,
                          })
                        }
                        className="rounded-xl bg-emerald-600 text-white hover:bg-emerald-500"
                      >
                        {busyAction === `confirm-${ord.id}`
                          ? "جاري التفعيل..."
                          : "تم التسليم والدفع (تفعيل الآن)"}
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={
                          busyAction === `confirm-${ord.id}` ||
                          busyAction === `cancel-${ord.id}`
                        }
                        onClick={() =>
                          runAction(`cancel-${ord.id}`, {
                            action: "cancel_cod_order",
                            orderId: ord.id,
                            orderCode: ord.orderCode,
                          })
                        }
                        className="rounded-xl border-red-500/35 bg-red-500/10 text-red-300 hover:bg-red-600 hover:text-white"
                      >
                        {busyAction === `cancel-${ord.id}`
                          ? "جاري الإلغاء..."
                          : "إلغاء الطلب وتحرير الملصق"}
                      </Button>
                    </div>
                  )}

                  {!isPendingCod &&
                    !isCancelled &&
                    ord.paymentMethod === "cod" &&
                    (ord.status === "completed" ||
                      ord.status === "delivered" ||
                      ord.paymentStatus === "paid") &&
                    !treasury.entries.some(
                      (e) =>
                        (e.orderCode && e.orderCode === ord.orderCode) ||
                        (ord.assignedTagCode &&
                          ord.assignedTagCode
                            .split(",")
                            .map((c) => c.trim().toUpperCase())
                            .includes(e.tagCode.toUpperCase()))
                    ) && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-emerald-500/20 pt-3">
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyAction === `sync-${ord.id}`}
                          onClick={() =>
                            runAction(`sync-${ord.id}`, {
                              action: "sync_cod_to_treasury",
                              orderId: ord.id,
                              orderCode: ord.orderCode,
                            })
                          }
                          className="rounded-xl bg-emerald-600 text-white hover:bg-emerald-500"
                        >
                          {busyAction === `sync-${ord.id}`
                            ? "جاري الترحيل..."
                            : "تأكيد استلام الكاش وترحيله للخزينة"}
                        </Button>
                      </div>
                    )}

                  {!ord.assignedTagCode && !isCancelled && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
                      {availableStickers.length > 0 ? (
                        <select
                          dir="ltr"
                          value={chosenSticker}
                          onChange={(e) =>
                            setSelectedOrderSticker((prev) => ({
                              ...prev,
                              [ord.id]: e.target.value,
                            }))
                          }
                          className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-xs text-white outline-none focus:border-primary"
                        >
                          {availableStickers.map((code) => (
                            <option key={code} value={code}>
                              {code}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          dir="ltr"
                          placeholder="LY-XXXX-XXXX"
                          value={chosenSticker}
                          onChange={(e) =>
                            setSelectedOrderSticker((prev) => ({
                              ...prev,
                              [ord.id]: e.target.value,
                            }))
                          }
                          className="h-9 w-40 rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-xs text-white outline-none focus:border-primary"
                        />
                      )}

                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          !chosenSticker.trim() ||
                          busyAction === `link-${ord.id}`
                        }
                        onClick={() =>
                          runAction(`link-${ord.id}`, {
                            action: "assign_order_sticker",
                            orderId: ord.id,
                            orderCode: ord.orderCode,
                            stickerCode: chosenSticker,
                          })
                        }
                        className="rounded-xl"
                      >
                        ربط وتفعيل وإرسال واتساب
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      )}

      {(viewMode === "all" || viewMode === "partners") && (
      <>
      {/* 1. الطلبات الأونلاين المدفوعة بانتظار ربط ملصق (Race-condition / Unassigned Paid) */}
      <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-black text-white">
            <PackageCheck className="h-4 w-4 text-primary" />
            <span>طلبات أونلاين بانتظار تخصيص ملصق ({unassignedOrders.length})</span>
          </h3>
        </div>

        {unassignedOrders.length === 0 ? (
          <p className="text-xs text-white/50">
            لا توجد طلبات مدفوعة معلقة حالياً.
          </p>
        ) : (
          <div className="space-y-2.5">
            {unassignedOrders.map((order) => (
              <div
                key={order.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span dir="ltr" className="font-mono text-xs font-bold text-primary">
                      {order.orderRef}
                    </span>
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                      {getPackageConfig(order.packageType).name}
                    </span>
                  </div>
                  <p className="text-xs text-white/80">
                    {order.customerName} —{" "}
                    <span dir="ltr" className="font-mono">
                      {order.customerPhone}
                    </span>{" "}
                    ({order.totalLyd} د.ل)
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    dir="ltr"
                    placeholder="BLG-XXXX"
                    value={orderAssignCode[order.orderRef] || ""}
                    onChange={(e) =>
                      setOrderAssignCode((prev) => ({
                        ...prev,
                        [order.orderRef]: e.target.value,
                      }))
                    }
                    className="h-9 w-36 rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-xs text-white outline-none focus:border-primary"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyAction === `assign-${order.orderRef}`}
                    onClick={() =>
                      runAction(`assign-${order.orderRef}`, {
                        action: "assign_unassigned_paid",
                        orderRef: order.orderRef,
                        code: orderAssignCode[order.orderRef] || "",
                      })
                    }
                    className="rounded-xl"
                  >
                    ربط وتفعيل
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* إعادة ضبط بداية الاشتراك لطلب توصيل */}
        <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
          <CalendarClock className="h-4 w-4 text-white/60" />
          <span className="text-xs text-white/70">
            إعادة ضبط بداية الاشتراك (30 يوماً شهري / 365 يوماً سنوي حسب الباقة) لطلب:
          </span>
          <input
            type="text"
            dir="ltr"
            placeholder="ORD-XXXX"
            value={resetOrderRef}
            onChange={(e) => setResetOrderRef(e.target.value)}
            className="h-8 w-36 rounded-xl border border-white/15 bg-black/40 px-2.5 font-mono text-xs text-white outline-none focus:border-primary"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!resetOrderRef.trim() || busyAction === "reset_sub"}
            onClick={() =>
              runAction(
                "reset_sub",
                {
                  action: "reset_order_subscription_start",
                  orderRef: resetOrderRef.trim(),
                },
                () => setResetOrderRef("")
              )
            }
            className="h-8 rounded-xl border-white/15 bg-white/5 text-xs text-white"
          >
            إعادة الضبط
          </Button>
        </div>
      </section>

      {/* 2. التجار ونقاط البيع + التسوية الشهرية */}
      <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-5">
        <h3 className="flex items-center gap-2 text-sm font-black text-white">
          <Store className="h-4 w-4 text-primary" />
          <span>حسابات التجار ونقاط البيع ({vendors.length})</span>
        </h3>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* إضافة تاجر */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-white/90">
              <UserPlus className="h-3.5 w-3.5 text-primary" />
              <span>إضافة تاجر جديد</span>
            </h4>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                placeholder="اسم المتجر / التاجر *"
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 text-xs text-white outline-none focus:border-primary"
              />
              <input
                type="tel"
                dir="ltr"
                placeholder="رقم الهاتف إلزامي (091XXXXXXX) *"
                value={vendorPhone}
                onChange={(e) => setVendorPhone(e.target.value)}
                className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-xs text-white outline-none focus:border-primary"
              />
              <input
                type="text"
                placeholder="المدينة (اختياري)"
                value={vendorCity}
                onChange={(e) => setVendorCity(e.target.value)}
                className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 text-xs text-white outline-none focus:border-primary"
              />
              <input
                type="text"
                dir="ltr"
                placeholder="PIN الدخول للتاجر (مثال: 4455) *"
                value={vendorPin}
                onChange={(e) => setVendorPin(e.target.value)}
                className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-xs text-white outline-none focus:border-primary"
              />
            </div>
            <Button
              type="button"
              size="sm"
              disabled={
                !vendorName.trim() ||
                !vendorPhone.trim() ||
                !vendorPin.trim() ||
                busyAction === "create_vendor"
              }
              onClick={() => {
                const digits = vendorPhone.replace(/\D/g, "");
                const validLibyan =
                  (digits.startsWith("09") && digits.length === 10) ||
                  (digits.startsWith("2189") && digits.length === 12);
                if (!validLibyan) {
                  setMessage({
                    type: "err",
                    text: "رقم هاتف المورد إلزامي منذ البداية ويجب أن يكون رقماً ليبياً صحيحاً (مثال: 091XXXXXXX).",
                  });
                  return;
                }
                runAction(
                  "create_vendor",
                  {
                    action: "create_vendor",
                    name: vendorName.trim(),
                    phone: vendorPhone.trim(),
                    city: vendorCity.trim() || undefined,
                    pin: vendorPin.trim(),
                  },
                  () => {
                    setVendorName("");
                    setVendorPhone("");
                    setVendorCity("");
                    setVendorPin("");
                  }
                );
              }}
              className="rounded-xl"
            >
              إنشاء حساب التاجر
            </Button>
          </div>

          {/* تخصيص ملصقات لعهدة تاجر */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
            <h4 className="text-xs font-bold text-white/90">
              تسليم دفعة ملصقات لعهدة تاجر
            </h4>
            <select
              value={assignVendorId}
              onChange={(e) => setAssignVendorId(e.target.value)}
              className="h-9 w-full rounded-xl border border-white/15 bg-black/40 px-3 text-xs text-white outline-none focus:border-primary"
            >
              <option value="">اختر التاجر...</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.phone})
                </option>
              ))}
            </select>
            <textarea
              rows={2}
              dir="ltr"
              placeholder="BLG-1001, BLG-1002 ..."
              value={assignCodesText}
              onChange={(e) => setAssignCodesText(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-black/40 p-2.5 font-mono text-xs text-white outline-none focus:border-primary"
            />
            <Button
              type="button"
              size="sm"
              disabled={
                !assignVendorId ||
                !assignCodesText.trim() ||
                busyAction === "assign_vendor"
              }
              onClick={() =>
                runAction(
                  "assign_vendor",
                  {
                    action: "assign_vendor_stickers",
                    vendorId: assignVendorId,
                    codes: parseCodes(assignCodesText),
                  },
                  () => setAssignCodesText("")
                )
              }
              className="rounded-xl"
            >
              تخصيص العهدة للتاجر
            </Button>
          </div>
        </div>

        {vendors.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {vendors.map((v) => {
              const activeCount = v.activatedByVendorCount ?? 0;
              const inactiveCount = Math.max(0, (v.totalCustodyCount ?? 0) - activeCount);
              const totalSalesLyd = v.totalCashCollectedLyd ?? v.unsettledAmountLyd ?? 0;
              const debtLyd = v.unsettledAmountLyd ?? 0;
              const paidLyd = Math.max(0, totalSalesLyd - debtLyd);
              return (
              <div
                key={v.id}
                className="rounded-2xl border border-white/10 bg-black/30 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black text-white">{v.name}</span>
                  <span dir="ltr" className="font-mono text-[11px] text-white/60">
                    {v.phone}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-white/[0.03] p-2 text-[11px] text-white/80">
                  <span>المفعّلة: <strong className="text-emerald-300">{activeCount}</strong></span>
                  <span>غير المفعّلة: <strong className="text-slate-300">{inactiveCount}</strong></span>
                  <span>المبيعات: <strong className="text-white">{totalSalesLyd} د.ل</strong></span>
                  <span>المسدد: <strong className="text-sky-300">{paidLyd} د.ل</strong></span>
                  <span className="col-span-2 font-bold text-amber-300">
                    صافي المديونية: {debtLyd} د.ل
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyAction === `settle-${v.id}`}
                    onClick={() =>
                      runAction(`settle-${v.id}`, {
                        action: "settle_vendor_month",
                        vendorId: v.id,
                      })
                    }
                    className="h-8 w-full rounded-xl border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                  >
                    تصفية حساب الشهر وتأكيد التسوية
                  </Button>
                  {isSuperAdmin && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyAction === `reset-pin-${v.id}`}
                      onClick={() => {
                        const newPin = window.prompt(
                          `أدخل رمز PIN الجديد لحساب التاجر "${v.name}" (للدخول فقط):`
                        );
                        if (!newPin || !newPin.trim()) return;
                        runAction(`reset-pin-${v.id}`, {
                          action: "reset_vendor_pin",
                          vendorId: v.id,
                          newPin: newPin.trim(),
                        });
                      }}
                      className="h-8 w-full rounded-xl border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-300 hover:bg-amber-500/20"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>إعادة تعيين PIN التاجر (المالك فقط)</span>
                    </Button>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. باقة النخبة للشركات وطلبات التسعير */}
      <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
        <h3 className="flex items-center gap-2 text-sm font-black text-white">
          <Building2 className="h-4 w-4 text-primary" />
          <span>باقة النخبة للشركات والأساطيل ({corporateLeads.length} طلب)</span>
        </h3>

        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
          <h4 className="text-xs font-bold text-white/90">
            تفعيل باقة شركة مخصصة (Custom Feature Matrix)
          </h4>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              placeholder="اسم الشركة / الأسطول"
              value={corpName}
              onChange={(e) => setCorpName(e.target.value)}
              className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 text-xs text-white outline-none focus:border-primary"
            />
            <input
              type="tel"
              dir="ltr"
              placeholder="هاتف مسؤول الشركة (091XXXXXXX)"
              value={corpPhone}
              onChange={(e) => setCorpPhone(e.target.value)}
              className="h-9 rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-xs text-white outline-none focus:border-primary"
            />
          </div>
          <textarea
            rows={2}
            dir="ltr"
            placeholder="أكواد ملصقات الأسطول: BLG-5001, BLG-5002 ..."
            value={corpCodesText}
            onChange={(e) => setCorpCodesText(e.target.value)}
            className="w-full rounded-xl border border-white/15 bg-black/40 p-2.5 font-mono text-xs text-white outline-none focus:border-primary"
          />
          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                { key: "whatsapp", label: "تنبيهات واتساب" },
                { key: "sms_fallback", label: "تحويل تلقائي SMS" },
                { key: "photo_attachments", label: "إرفاق صور البلاغات" },
                { key: "nabbihni_reminders", label: "خدمة نَبِّهْنِي والوثائق" },
                { key: "emergency_portal", label: "بوابة طوارئ الحوادث" },
              ] as const
            ).map((opt) => {
              const checked = !!corpFeatures[opt.key];
              return (
                <label
                  key={opt.key}
                  className="flex cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white/85"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setCorpFeatures((prev) => ({
                        ...prev,
                        [opt.key]: e.target.checked,
                      }))
                    }
                    className="accent-primary"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
          <Button
            type="button"
            size="sm"
            disabled={
              !corpName.trim() ||
              !corpPhone.trim() ||
              !corpCodesText.trim() ||
              busyAction === "corp_create"
            }
            onClick={() =>
              runAction(
                "corp_create",
                {
                  action: "create_corporate_account",
                  companyName: corpName.trim(),
                  phone: corpPhone.trim(),
                  codes: parseCodes(corpCodesText),
                  features: corpFeatures,
                },
                () => {
                  setCorpName("");
                  setCorpPhone("");
                  setCorpCodesText("");
                }
              )
            }
            className="rounded-xl"
          >
            تفعيل باقة الشركة والملصقات
          </Button>
        </div>

        {corporateLeads.length > 0 && (
          <div className="space-y-2">
            {corporateLeads.map((lead) => (
              <div
                key={lead.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-black/30 p-3 text-xs"
              >
                <div>
                  <span className="font-black text-white">
                    {lead.companyName}
                  </span>{" "}
                  <span className="text-white/60">
                    ({lead.contactName} •{" "}
                    <span dir="ltr" className="font-mono">
                      {lead.phone}
                    </span>
                    )
                  </span>
                  <p className="mt-0.5 text-[11px] text-white/60">
                    حجم الأسطول: {lead.fleetSize} مركبة • المزايا:{" "}
                    {lead.selectedFeatures.join("، ")}
                  </p>
                </div>
                <span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-primary">
                  {lead.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
      </>
      )}

      {viewMode === "gifts" && (
        <div className="space-y-5">
          {/* 3 مربعات إحصائية لملصقات الهدايا */}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-3xl border border-white/10 bg-[#10131C] p-5">
              <p className="text-xs font-bold text-white/60">
                إجمالي ملصقات الهدايا المستوردة
              </p>
              <p className="mt-2 font-mono text-3xl font-black text-white">
                {giftSummary.totalGifts}
              </p>
            </div>
            <div className="rounded-3xl border border-emerald-500/25 bg-emerald-500/10 p-5">
              <p className="text-xs font-bold text-emerald-300">
                مرتبطة برقم (تم مسحها وتفعيلها)
              </p>
              <p className="mt-2 font-mono text-3xl font-black text-emerald-400">
                {giftSummary.linkedGifts}
              </p>
            </div>
            <div className="rounded-3xl border border-amber-500/25 bg-amber-500/10 p-5">
              <p className="text-xs font-bold text-amber-300">
                غير مرتبطة برقم (جاهزة للتوزيع)
              </p>
              <p className="mt-2 font-mono text-3xl font-black text-amber-400">
                {giftSummary.unlinkedGifts}
              </p>
            </div>
          </div>

          {/* أداة استيراد وتفعيل مسبق لملصقات الهدايا */}
          <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-black text-white">
                <Gift className="h-4 w-4 text-primary" />
                <span>استيراد ملف أكواد الهدايا (CSV / Excel / نصي)</span>
              </h3>
              <span className="rounded-full bg-amber-500/15 px-3 py-1 text-[11px] font-bold text-amber-300">
                تتحول تلقائياً إلى ACTIVE بدون رقم هاتف • لا تدخل مخزون الشراء
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-bold text-white hover:bg-white/10">
                <Upload className="h-3.5 w-3.5 text-primary" />
                <span>
                  {giftFileName
                    ? `تم اختيار: ${giftFileName}`
                    : "اختر ملف (.csv / .txt / .xls)"}
                </span>
                <input
                  type="file"
                  accept=".csv,.txt,.tsv,.xls"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setGiftFileName(file.name);
                    const reader = new FileReader();
                    reader.onload = () => {
                      const raw = String(reader.result || "");
                      const matches =
                        raw.toUpperCase().match(/LY-[A-Z0-9]{4}-[A-Z0-9]{4}/g) ||
                        [];
                      const cleaned =
                        matches.length > 0
                          ? Array.from(new Set(matches)).join("\n")
                          : raw;
                      setGiftCodesText(cleaned);
                    };
                    reader.readAsText(file);
                  }}
                />
              </label>

              <Button
                type="button"
                size="sm"
                disabled={!giftCodesText.trim() || busyAction === "import_gifts"}
                onClick={() =>
                  runAction(
                    "import_gifts",
                    {
                      action: "import_gift_stickers",
                      codes: parseCodes(giftCodesText),
                    },
                    () => {
                      setGiftCodesText("");
                      setGiftFileName("");
                    }
                  )
                }
                className="rounded-xl"
              >
                {busyAction === "import_gifts" && (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>استيراد وتفعيل مسبق كملصقات هدايا (30 يوماً)</span>
              </Button>
            </div>

            <textarea
              rows={3}
              dir="ltr"
              placeholder="أو الصق أكواد الهدايا هنا (LY-XXXX-XXXX) مفصولة بفاصلة أو سطر جديد..."
              value={giftCodesText}
              onChange={(e) => setGiftCodesText(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-black/40 p-3 font-mono text-xs text-white outline-none focus:border-primary"
            />
          </section>

          {/* جدول ملصقات الهدايا */}
          <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
            <h3 className="flex items-center gap-2 text-sm font-black text-white">
              <Gift className="h-4 w-4 text-primary" />
              <span>سجل ملصقات الهدايا ({giftSummary.items.length})</span>
            </h3>

            {giftSummary.items.length === 0 ? (
              <p className="text-xs text-white/50">
                لا توجد ملصقات هدايا مستوردة بعد.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-right text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-white/60">
                      <th className="px-3 py-2.5">كود الهدية</th>
                      <th className="px-3 py-2.5">حالة الارتباط</th>
                      <th className="px-3 py-2.5">رقم الهاتف</th>
                      <th className="px-3 py-2.5">المركبة</th>
                      <th className="px-3 py-2.5">بداية الشهر المجاني</th>
                      <th className="px-3 py-2.5">انتهاء الشهر المجاني</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {giftSummary.items.map((item) => (
                      <tr key={item.code} className="hover:bg-white/[0.02]">
                        <td
                          dir="ltr"
                          className="px-3 py-2.5 font-mono font-bold text-white"
                        >
                          {item.code}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              item.isLinked
                                ? "bg-emerald-500/15 text-emerald-300"
                                : "bg-amber-500/15 text-amber-300"
                            }`}
                          >
                            {item.isLinked
                              ? "مرتبط برقم"
                              : "بانتظار المسح والربط"}
                          </span>
                        </td>
                        <td dir="ltr" className="px-3 py-2.5 font-mono text-white/80">
                          {item.ownerPhone || "—"}
                        </td>
                        <td className="px-3 py-2.5 text-white/80">
                          {item.vehicleInfo || "—"}
                        </td>
                        <td dir="ltr" className="px-3 py-2.5 font-mono text-white/60">
                          {item.subscriptionStartsAt
                            ? item.subscriptionStartsAt.slice(0, 10)
                            : "—"}
                        </td>
                        <td dir="ltr" className="px-3 py-2.5 font-mono text-white/60">
                          {item.subscriptionExpiresAt ? (
                            <div className="flex flex-col gap-0.5">
                              <span>{item.subscriptionExpiresAt.slice(0, 10)}</span>
                              {(() => {
                                const d = computeCountdownDays(
                                  item.subscriptionExpiresAt
                                );
                                return d !== null ? (
                                  <span
                                    dir="rtl"
                                    className="text-[10px] font-bold text-amber-300"
                                  >
                                    متبقي {Math.max(0, d)} يوم
                                  </span>
                                ) : null;
                              })()}
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* قسم منظومة المبيعات والخزينة (إغلاق العُهَد) */}
      {viewMode === "treasury" && (
        <div className="space-y-5">
          {/* بطاقة عهدة الكاش الحالية المفتوحة */}
          <section className="rounded-3xl border border-emerald-500/35 bg-gradient-to-l from-[#10131C] via-[#121A24] to-[#0E1E1A] p-6 shadow-card-soft">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-1.5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-3 py-1 text-[11px] font-black text-emerald-300">
                  عهدة الكاش الحالية المفتوحة
                </span>
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-3xl font-black text-white">
                    {treasury.openCashTotalLyd.toLocaleString("en-US")}
                  </span>
                  <span className="text-sm font-bold text-emerald-300">د.ل</span>
                </div>
                <p className="text-xs text-white/65">
                  عدد العمليات النقدية المفتوحة: {treasury.openCashCount} عملية
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="lg"
                  disabled={
                    treasury.openCashTotalLyd <= 0 ||
                    busyAction === "close-custody"
                  }
                  onClick={() =>
                    runAction("close-custody", {
                      action: "close_cash_custody",
                    })
                  }
                  className="rounded-2xl bg-emerald-600 text-white hover:bg-emerald-500 font-black"
                >
                  {busyAction === "close-custody"
                    ? "جاري إغلاق العهدة..."
                    : "إغلاق العهدة اليومية وتصفية الكاش"}
                </Button>
              </div>
            </div>
          </section>

          {/* بطاقات مبيعات وأرباح اليوم والشهر والسنة */}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-3xl border border-white/10 bg-[#10131C] p-5">
              <p className="text-xs font-bold text-white/60">
                مبيعات وصافي أرباح اليوم
              </p>
              <p className="mt-2 font-mono text-2xl font-black text-white">
                {treasury.todaySalesLyd.toLocaleString("en-US")}{" "}
                <span className="text-xs text-primary">د.ل</span>
              </p>
              <p className="mt-1 text-[11px] text-white/50">
                {treasury.todayCount} عملية مدفوعة اليوم
              </p>
            </div>
            <div className="rounded-3xl border border-white/10 bg-[#10131C] p-5">
              <p className="text-xs font-bold text-white/60">
                مبيعات وأرباح الشهر الحالي
              </p>
              <p className="mt-2 font-mono text-2xl font-black text-white">
                {treasury.monthSalesLyd.toLocaleString("en-US")}{" "}
                <span className="text-xs text-sky-400">د.ل</span>
              </p>
              <p className="mt-1 text-[11px] text-white/50">
                {treasury.monthCount} عملية مدفوعة هذا الشهر
              </p>
            </div>
            <div className="rounded-3xl border border-white/10 bg-[#10131C] p-5">
              <p className="text-xs font-bold text-white/60">
                مبيعات وأرباح السنة الحالية
              </p>
              <p className="mt-2 font-mono text-2xl font-black text-white">
                {treasury.yearSalesLyd.toLocaleString("en-US")}{" "}
                <span className="text-xs text-emerald-400">د.ل</span>
              </p>
              <p className="mt-1 text-[11px] text-white/50">
                {treasury.yearCount} عملية مدفوعة هذه السنة
              </p>
            </div>
          </div>

          {/* جدول سجل المبيعات والعُهَد بالتفصيل + تصدير CSV */}
          <section className="rounded-3xl border border-white/10 bg-[#10131C] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black text-white">
                سجل المبيعات والعُهَد ({treasury.entries.length})
              </h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={treasury.entries.length === 0}
                onClick={() => {
                  const headers = [
                    "التاريخ",
                    "كود الملصق",
                    "اسم الزبون",
                    "نوع العملية",
                    "المبلغ (د.ل)",
                    "طريقة الدفع",
                    "حالة العهدة",
                  ];
                  const rows = treasury.entries.map((e) => [
                    e.createdAt.slice(0, 19).replace("T", " "),
                    e.tagCode,
                    e.customerName,
                    e.operationType === "gift_upgrade"
                      ? "ترقية هدية"
                      : e.operationType === "gift_free"
                      ? "هدية مجانية 0 د.ل"
                      : "بيع جديد",
                    String(e.amountLyd),
                    e.paymentMethod === "cash"
                      ? "كاش"
                      : e.paymentMethod === "online"
                      ? "أونلاين"
                      : "مجاني",
                    e.custodyStatus === "open"
                      ? "مفتوحة"
                      : e.custodyStatus === "closed"
                      ? "مغلقة"
                      : "إلكتروني/مجاني",
                  ]);
                  const csv =
                    "\uFEFF" +
                    [headers, ...rows]
                      .map((r) =>
                        r
                          .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
                          .join(",")
                      )
                      .join("\n");
                  const blob = new Blob([csv], {
                    type: "text/csv;charset=utf-8;",
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `balaghni-sales-${new Date()
                    .toISOString()
                    .slice(0, 10)}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="rounded-xl border-white/20 bg-white/5 text-white hover:border-primary"
              >
                تصدير التقرير (Excel/CSV)
              </Button>
            </div>

            {treasury.entries.length === 0 ? (
              <p className="text-xs text-white/50">
                لا توجد عمليات مسجلة في منظومة المبيعات حتى الآن.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-white/10 text-white/60">
                    <tr>
                      <th className="px-3 py-2.5">التاريخ</th>
                      <th className="px-3 py-2.5">كود الملصق</th>
                      <th className="px-3 py-2.5">اسم الزبون</th>
                      <th className="px-3 py-2.5">نوع العملية</th>
                      <th className="px-3 py-2.5">المبلغ</th>
                      <th className="px-3 py-2.5">طريقة الدفع</th>
                      <th className="px-3 py-2.5">حالة العهدة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {treasury.entries.map((entry) => (
                      <tr key={entry.id} className="hover:bg-white/[0.02]">
                        <td
                          dir="ltr"
                          className="px-3 py-2.5 font-mono text-white/70"
                        >
                          {entry.createdAt.slice(0, 10)}
                        </td>
                        <td
                          dir="ltr"
                          className="px-3 py-2.5 font-mono font-bold text-white"
                        >
                          {entry.tagCode}
                        </td>
                        <td className="px-3 py-2.5 font-bold text-white">
                          {entry.customerName}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              entry.operationType === "gift_upgrade"
                                ? "bg-sky-500/15 text-sky-300"
                                : entry.operationType === "gift_free"
                                ? "bg-purple-500/15 text-purple-300"
                                : "bg-emerald-500/15 text-emerald-300"
                            }`}
                          >
                            {entry.operationType === "gift_upgrade"
                              ? "ترقية هدية"
                              : entry.operationType === "gift_free"
                              ? "هدية مجانية 0 د.ل"
                              : "بيع جديد"}
                          </span>
                        </td>
                        <td
                          dir="ltr"
                          className="px-3 py-2.5 font-mono font-black text-white"
                        >
                          {entry.amountLyd} د.ل
                        </td>
                        <td className="px-3 py-2.5 text-white/80">
                          {entry.paymentMethod === "cash"
                            ? "كاش 💵"
                            : entry.paymentMethod === "online"
                            ? "أونلاين 💳"
                            : "مجاني 🎁"}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              entry.custodyStatus === "open"
                                ? "bg-amber-500/20 text-amber-300"
                                : entry.custodyStatus === "closed"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : "bg-white/10 text-white/60"
                            }`}
                          >
                            {entry.custodyStatus === "open"
                              ? "عهدة مفتوحة"
                              : entry.custodyStatus === "closed"
                              ? "مغلقة ومصفّاة"
                              : "إلكتروني"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
