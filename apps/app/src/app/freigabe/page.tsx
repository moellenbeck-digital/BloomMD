"use client";

import { useLocale } from "@bloommd/ui";
import { ReleaseQueue } from "./ReleaseQueue";

/** Maps that wait for their release, per area (#636). People release or reject here; agents use the CLI or the MCP tools. */
export default function FreigabePage() {
  const { locale } = useLocale();
  return <ReleaseQueue locale={locale === "en" ? "en" : "de"} />;
}
