import { t } from "../i18n";

export const DEV_AUTHOR = "user";

export function personName(name: string): string {
  return name === DEV_AUTHOR ? t("lib.activity.someone") : name;
}
