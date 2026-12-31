import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getLocale, getT } from "@/lib/locale";
import { LanguageProvider } from "@/contexts/LanguageContext";
import { DeviceForm } from "@/components/agents/device-form";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getOAuthConfig } from "@/lib/oauth/config";
import { DEVICE_PATH } from "@/lib/oauth/callback-url";

// Where the user writes the code of a program (RFC 8628). Like the consent
// screen, outside the (app) layout and with its own approval check.
export default async function DevicePage() {
  await connection();
  const t = await getT();
  const session = await auth();
  if (!session?.user?.id) redirect(`/auth/signin?callbackUrl=${encodeURIComponent(DEVICE_PATH)}`);
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { status: true } });

  const problem = !getOAuthConfig()
    ? t.agentsAuthorizeUnavailable
    : user?.status !== "APPROVED"
      ? t.agentsAuthorizeNotApproved
      : null;

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-8 bg-muted/30">
      {problem ? (
        <Card className="w-full max-w-lg text-center">
          <CardHeader>
            <CardTitle>{t.agentsAuthorizeErrorTitle}</CardTitle>
            <CardDescription>{problem}</CardDescription>
          </CardHeader>
          <CardContent>
            <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>
              {t.agentsBackHome}
            </Link>
          </CardContent>
        </Card>
      ) : (
        // Outside the (app) layout nobody provides the language of client components.
        <LanguageProvider initialLocale={await getLocale()}>
          <DeviceForm />
        </LanguageProvider>
      )}
    </main>
  );
}
