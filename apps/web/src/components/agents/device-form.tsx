"use client";

import Link from "next/link";
import { useActionState } from "react";
import { CircleCheck, CircleX, MonitorSmartphone } from "lucide-react";
import { submitDeviceDecision, submitUserCode, type DeviceState } from "@/app/oauth/device/actions";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/contexts/LanguageContext";
import type { WebTKeys } from "@/i18n";

// Both steps of /oauth/device in one card: write the code, then see what is
// being authorized and decide.

function reduce(previous: DeviceState, formData: FormData): Promise<DeviceState> {
  return formData.has("decision") ? submitDeviceDecision(previous, formData) : submitUserCode(previous, formData);
}

function errorText(t: WebTKeys, state: DeviceState): string | null {
  if (state.step !== "code" && state.step !== "confirm") return null;
  switch (state.error) {
    case undefined:
      return null;
    case "code":
      return t.deviceErrorCode;
    case "too_many":
      return t.deviceErrorTooMany.replace("{minutes}", String(state.minutes));
    case "expired":
      return t.deviceErrorExpired;
    case "unavailable":
      return t.agentsAuthorizeUnavailable;
    case "limit":
      return t.agentsConsentErrorLimit;
    case "invalid":
      return t.deviceErrorInvalid;
  }
}

function Header({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <CardHeader>
      <div className="flex items-center gap-2">
        {icon}
        <CardTitle role="heading" aria-level={1}>
          {title}
        </CardTitle>
      </div>
      <CardDescription>{text}</CardDescription>
    </CardHeader>
  );
}

export function DeviceForm() {
  const { t } = useT();
  const [state, formAction, pending] = useActionState<DeviceState, FormData>(reduce, { step: "code" });
  const error = errorText(t, state);
  const alert = error && (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  );

  if (state.step === "approved" || state.step === "denied") {
    const approved = state.step === "approved";
    return (
      <Card className="w-full max-w-lg" role="status">
        <Header
          icon={approved ? <CircleCheck className="h-6 w-6 text-primary" aria-hidden /> : <CircleX className="h-6 w-6 text-muted-foreground" aria-hidden />}
          title={approved ? t.deviceApprovedTitle : t.deviceDeniedTitle}
          text={approved ? t.deviceApproved : t.deviceDenied}
        />
        <CardContent>
          <Link href={approved ? "/profile/agents" : "/dashboard"} className={buttonVariants({ variant: "outline" })}>
            {approved ? t.agentsGoToConnections : t.agentsBackHome}
          </Link>
        </CardContent>
      </Card>
    );
  }

  const icon = <MonitorSmartphone className="h-6 w-6 text-primary" aria-hidden />;
  if (state.step === "code") {
    return (
      <Card className="w-full max-w-lg">
        <Header icon={icon} title={t.deviceTitle} text={t.deviceIntro} />
        <CardContent>
          <form key="code" action={formAction} className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="user-code">{t.deviceCode}</Label>
              <Input
                id="user-code"
                name="userCode"
                required
                autoFocus
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={20}
                placeholder="XXXX-XXXX"
                className="h-12 text-center font-mono text-xl uppercase tracking-widest"
              />
            </div>
            {alert}
            <div className="flex justify-end">
              <Button type="submit" disabled={pending} className="max-sm:w-full">
                {t.deviceContinue}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-lg">
      <Header icon={icon} title={t.deviceTitle} text={t.deviceConfirmIntro.replace("{code}", state.userCode)} />
      <CardContent>
        <form key="confirm" action={formAction} className="space-y-5">
          <input type="hidden" name="userCode" value={state.userCode} />
          <input type="hidden" name="csrfToken" value={state.csrfToken} />
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
            {t.deviceWarning}
          </p>
          <div className="space-y-1 text-sm">
            <p className="font-medium">{t.devicePermission}</p>
            <p>{t.devicePermissionImport}</p>
            <p className="text-muted-foreground">{t.devicePermissionLimit}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="device-name">{t.agentsConsentName}</Label>
            <Input id="device-name" name="name" defaultValue="Diving Log" maxLength={60} />
          </div>
          <p className="text-sm text-muted-foreground">{t.agentsConsentOffline}</p>
          {alert}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="submit" name="decision" value="deny" variant="outline" disabled={pending}>
              {t.agentsConsentCancel}
            </Button>
            <Button type="submit" name="decision" value="allow" disabled={pending}>
              {t.agentsConsentAuthorize}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
