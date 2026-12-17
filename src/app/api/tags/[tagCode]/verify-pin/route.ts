import { NextRequest, NextResponse } from "next/server";

interface RouteParams {
  params: Promise<{ tagCode: string }>;
}

/**
 * التحقق المسبق من رمز الخدش السري (PIN) للملصق قبل إرسال أي رمز OTP
 * مع حماية ضد التخمين (5 محاولات خاطئة كحد أقصى كل 15 دقيقة)
 */
export async function POST(_request: NextRequest, _context: RouteParams) {
  return NextResponse.json(
    {
      ok: false,
      cancelled: true,
      error:
        "تم إلغاء ميزة رمز الخدش السري (Scratch-PIN) نهائياً ولا تُستخدم لتفعيل الملصقات.",
    },
    { status: 410 }
  );
}
