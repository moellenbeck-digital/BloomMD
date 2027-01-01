import { NextResponse } from "next/server";
import { getBillingInterval, getBillingPlan, getSiteUrl, isBillingEnabled } from "../../../../lib/billing";
import { getSession } from "../../../../lib/auth";
import { getAppLocale } from "../../../../lib/locale";
import { isDatabaseConfigured, upsertMarketUser } from "../../../../lib/db";
import { assertSameOrigin, readUrlEncodedForm, RequestSecurityError } from "../../../../lib/request-security";

/** Return address after payment. An English start (`lang=en` in the form) comes back to the English app; the language lives in the URL only. */
function checkoutSuccessPath(tier: string, interval: string, locale: ReturnType<typeof getAppLocale>) {
  const base = `/app?checkout=success&tier=${encodeURIComponent(tier)}&interval=${interval}`;
  return locale === "en" ? `${base}&lang=en` : base;
}

export function GET() {
  if (!isBillingEnabled()) {
    return NextResponse.json({ error: "Billing is disabled during the BloomMD beta." }, { status: 404 });
  }
  return NextResponse.json({ error: "Method not allowed." }, { status: 405, headers: { Allow: "POST" } });
}

export async function POST(request: Request) {
  if (!isBillingEnabled()) {
    return NextResponse.json({ error: "Billing is disabled during the BloomMD beta." }, { status: 404 });
  }

  let form: URLSearchParams;
  try {
    assertSameOrigin(request);
    form = await readUrlEncodedForm(request);
  } catch (error) {
    if (error instanceof RequestSecurityError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  const plan = getBillingPlan(String(form.get("tier") || ""));
  const interval = getBillingInterval(String(form.get("interval") || ""));
  const siteUrl = getSiteUrl();

  if (!plan || !interval) {
    return NextResponse.redirect(new URL("/?billing=unknown-plan#pricing", siteUrl), 303);
  }

  const session = await getSession();
  if (!session) {
    const error = encodeURIComponent("Bitte melde dich an, bevor du einen Plan buchst.");
    return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent("/#pricing")}&error=${error}`, siteUrl), 303);
  }

  if (!isDatabaseConfigured()) {
    return NextResponse.redirect(new URL(`/?billing=database-not-configured&tier=${plan.tier}#pricing`, siteUrl), 303);
  }

  const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env[plan.intervals[interval].envKey];

  if (!stripeSecretKey || !priceId) {
    return NextResponse.redirect(new URL(`/?billing=not-configured&tier=${plan.tier}#pricing`, siteUrl), 303);
  }

  const marketUser = await upsertMarketUser({
    provider: session.provider,
    authUserId: session.userId ?? session.email,
    email: session.email,
    name: session.name,
  });

  if (!marketUser) {
    return NextResponse.redirect(new URL(`/?billing=user-not-created&tier=${plan.tier}#pricing`, siteUrl), 303);
  }

  const appUserId = marketUser.id;
  const body = new URLSearchParams({
    mode: plan.mode,
    success_url: `${siteUrl}${checkoutSuccessPath(plan.tier, interval, getAppLocale(form.get("lang")))}`,
    cancel_url: `${siteUrl}/?checkout=cancelled#pricing`,
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    // Billing address and VAT id are collected at checkout; Stripe Tax computes the VAT from them.
    // No promotion codes: there is no student discount.
    allow_promotion_codes: "false",
    billing_address_collection: "required",
    "tax_id_collection[enabled]": "true",
    "automatic_tax[enabled]": "true",
    client_reference_id: appUserId,
    "metadata[tier]": plan.tier,
    "metadata[interval]": interval,
    "metadata[app_user_id]": appUserId,
    "subscription_data[metadata][tier]": plan.tier,
    "subscription_data[metadata][interval]": interval,
    "subscription_data[metadata][app_user_id]": appUserId,
  });

  if (marketUser.stripeCustomerId) {
    body.set("customer", marketUser.stripeCustomerId);
    // Stripe requires this to save the name, address and tax id entered at checkout on the customer.
    body.set("customer_update[name]", "auto");
    body.set("customer_update[address]", "auto");
  } else {
    body.set("customer_email", session.email);
  }

  const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!stripeResponse.ok) {
    console.error("[BloomMD] Stripe checkout failed with status:", stripeResponse.status);
    return NextResponse.redirect(new URL(`/?billing=stripe-error&tier=${plan.tier}#pricing`, siteUrl), 303);
  }

  const checkoutSession = (await stripeResponse.json()) as { url?: string };
  if (!checkoutSession.url) {
    return NextResponse.redirect(new URL(`/?billing=stripe-missing-url&tier=${plan.tier}#pricing`, siteUrl), 303);
  }

  return NextResponse.redirect(checkoutSession.url, 303);
}
