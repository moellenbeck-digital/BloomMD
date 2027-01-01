import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { DUPLICATE_TRIAL_ERROR, localizeAuthError, MAIL_UNAVAILABLE_ERROR, SIGNUP_CONSENT_REQUIRED_ERROR, SIGNUP_UNAVAILABLE_ERROR, VERIFICATION_NOT_SENT_ERROR } from "../../../lib/auth-copy";
import { canonicalEmail } from "../../../lib/email-canonical";
import { parseSignupDraft } from "../../../lib/signup-draft";
import { resetMailBudgetForTests } from "../../../lib/mail-budget";
import { RateLimitError, SIGNUP_RATE_LIMIT, resetMemoryRateLimitsForTests } from "../../../lib/request-security";

/**
 * Open self-registration (#104) through the real route handlers, with the database and the mail
 * provider replaced by small in-memory fakes. The fakes keep the behaviour the routes rely on:
 * a new auth token invalidates the previous one of the same purpose, and tokens are single-use.
 */

interface FakeUser {
  id: string;
  email: string;
  name: string | null;
  passwordHash: string | null;
  emailVerifiedAt: string | null;
}

interface FakeToken {
  hash: string;
  userId: string;
  email: string;
  purpose: string;
  consumed: boolean;
}

const users = new Map<string, FakeUser>();
let tokens: FakeToken[] = [];
const mails: Array<{ kind: "verification" | "reset"; to: string; token: string }> = [];
let mailDelivers = true;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

const realDb = await import("../../../lib/db");
mock.module("../../../lib/db", () => ({
  ...realDb,
  consumeRateLimit: async () => null,
  hasActiveBetaInvite: async () => false,
  acceptBetaInvite: async () => false,
  findPasswordUserByEmail: async (email: string) => users.get(email.trim().toLowerCase()) ?? null,
  createPasswordUser: async (input: { email: string; name?: string | null; passwordHash: string }) => {
    const email = input.email.trim().toLowerCase();
    if (users.has(email)) throw new Error("Für diese E-Mail existiert bereits ein Account.");
    const user: FakeUser = { id: randomUUID(), email, name: input.name ?? null, passwordHash: input.passwordHash, emailVerifiedAt: null };
    users.set(email, user);
    return user;
  },
  updatePasswordForEmail: async (input: { email: string; passwordHash: string }) => {
    const user = users.get(input.email.trim().toLowerCase());
    if (user) user.passwordHash = input.passwordHash;
    return Boolean(user);
  },
  // Same rules as the SQL: another confirmed account of the mailbox blocks the confirmation (#277).
  hasConfirmedMailboxTwin: async (email: string) => [...users.values()].some((user) => user.emailVerifiedAt && user.email !== email.trim().toLowerCase() && canonicalEmail(user.email) === canonicalEmail(email)),
  markEmailVerified: async (userId: string) => {
    for (const user of users.values()) {
      if (user.id !== userId) continue;
      const twin = [...users.values()].some((other) => other.id !== user.id && other.emailVerifiedAt && canonicalEmail(other.email) === canonicalEmail(user.email));
      if (!user.emailVerifiedAt && twin) return "duplicate-trial" as const;
      user.emailVerifiedAt ??= new Date().toISOString();
    }
    return "ok" as const;
  },
  createAuthToken: async (input: { userId: string; email: string; purpose: string }) => {
    const token = randomUUID() + randomUUID();
    for (const existing of tokens) if (existing.userId === input.userId && existing.purpose === input.purpose) existing.consumed = true;
    tokens.push({ hash: tokenHash(token), userId: input.userId, email: input.email, purpose: input.purpose, consumed: false });
    return { token, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  },
  consumeAuthToken: async (input: { token: string; purpose: string }) => {
    const match = tokens.find((entry) => entry.hash === tokenHash(input.token) && entry.purpose === input.purpose && !entry.consumed);
    if (!match) return null;
    match.consumed = true;
    return { userId: match.userId, email: match.email };
  },
}));

const realEmail = await import("../../../lib/email");
mock.module("../../../lib/email", () => ({
  ...realEmail,
  sendVerificationEmail: async (to: string, token: string) => {
    if (!mailDelivers) return { sent: false as const, reason: "not-configured" as const };
    mails.push({ kind: "verification", to, token });
    return { sent: true as const };
  },
  sendPasswordResetEmail: async (to: string, token: string) => {
    mails.push({ kind: "reset", to, token });
    return { sent: true as const };
  },
}));

const { POST: signup } = await import("./signup/route");
const { POST: resendVerification } = await import("./resend-verification/route");
const { POST: login } = await import("./login/route");
const { POST: requestPasswordReset } = await import("./request-password-reset/route");
const { POST: resetPassword } = await import("./reset-password/route");
const { GET: verifyEmail } = await import("./verify-email/route");

const mutableEnv = process.env as Record<string, string | undefined>;
const envKeys = [
  "BLOOMMD_BETA_ACCESS",
  "BLOOMMD_BETA_ALLOWED_EMAILS",
  "BLOOMMD_BETA_INVITE_CODES",
  "BLOOMMD_AUTH_SECRET",
  "BLOOMMD_E2E_AUTH_BYPASS",
  "BLOOMMD_E2E_TEST_MODE",
  "BLOOMMD_LOCAL_DEPLOYMENT",
  "BLOOMMD_MAIL_DAILY_LIMIT",
  "BLOOMMD_MAIL_HOURLY_LIMIT",
  "DATABASE_URL",
  "NEXT_PUBLIC_APP_URL",
  "NEXT_PUBLIC_SITE_URL",
  "NODE_ENV",
] as const;
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

const ORIGIN = "https://bloommd.app";
const PASSWORD = "Testpass12345";
const NEW_PASSWORD = "AnotherPass67890";
let addressCounter = 0;

function freshAddress() {
  addressCounter += 1;
  return `203.0.113.${(addressCounter % 250) + 1}`;
}

function formRequest(path: string, form: Record<string, string>, address = freshAddress()) {
  return new Request(`https://localhost:3000${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN, "X-Forwarded-For": address },
    body: new URLSearchParams({ website: "", formStartedAt: String(Date.now() - 1_000), ...form }),
  });
}

function signupForm(email: string, extra: Record<string, string> = {}) {
  return { email, password: PASSWORD, acceptTerms: "1", next: "/app", ...extra };
}

function decodedLocation(response: Response) {
  return decodeURIComponent(response.headers.get("location") ?? "");
}

function lastMail(kind: "verification" | "reset", to: string) {
  return [...mails].reverse().find((mail) => mail.kind === kind && mail.to === to);
}

async function confirmEmail(token: string) {
  return verifyEmail(new Request(`https://localhost:3000/api/auth/verify-email?token=${encodeURIComponent(token)}`, {
    headers: { "X-Forwarded-For": freshAddress() },
  }));
}

const realNow = Date.now;

beforeEach(() => {
  // The limiter counts in fixed windows of the clock: stop it, so that no series of calls runs across a boundary.
  const now = realNow();
  Date.now = () => now;
  users.clear();
  tokens = [];
  mails.length = 0;
  mailDelivers = true;
  mutableEnv.NODE_ENV = "production";
  mutableEnv.NEXT_PUBLIC_SITE_URL = ORIGIN;
  mutableEnv.NEXT_PUBLIC_APP_URL = ORIGIN;
  mutableEnv.BLOOMMD_AUTH_SECRET = "unit-test-auth-secret-that-is-long-and-random";
  delete mutableEnv.BLOOMMD_BETA_ACCESS;
  delete mutableEnv.BLOOMMD_BETA_ALLOWED_EMAILS;
  delete mutableEnv.BLOOMMD_BETA_INVITE_CODES;
  delete mutableEnv.BLOOMMD_E2E_AUTH_BYPASS;
  delete mutableEnv.BLOOMMD_E2E_TEST_MODE;
  delete mutableEnv.BLOOMMD_LOCAL_DEPLOYMENT;
  delete mutableEnv.DATABASE_URL;
  delete mutableEnv.BLOOMMD_MAIL_DAILY_LIMIT;
  delete mutableEnv.BLOOMMD_MAIL_HOURLY_LIMIT;
  resetMemoryRateLimitsForTests();
  resetMailBudgetForTests();
});

afterEach(() => {
  Date.now = realNow;
  for (const key of envKeys) {
    const value = originalEnv[key];
    if (value == null) delete mutableEnv[key];
    else mutableEnv[key] = value;
  }
  resetMemoryRateLimitsForTests();
});

describe("signup with the access gate off", () => {
  test("registers without an invitation and sends the confirmation mail", async () => {
    const response = await signup(formRequest("/api/auth/signup", signupForm("new@example.test")));

    expect(response.status).toBe(303);
    const location = decodedLocation(response);
    expect(location.startsWith(`${ORIGIN}/login?`)).toBe(true);
    expect(location).toContain("verification=sent");
    expect(response.headers.get("set-cookie") ?? "").not.toContain("bloommd_session");
    expect(users.get("new@example.test")?.emailVerifiedAt).toBeNull();
    expect(lastMail("verification", "new@example.test")).toBeDefined();
  });

  test("treats any value other than 1 as gate off", async () => {
    mutableEnv.BLOOMMD_BETA_ACCESS = "0";
    const response = await signup(formRequest("/api/auth/signup", signupForm("zero@example.test")));

    expect(decodedLocation(response)).toContain("verification=sent");
  });
});

describe("signup with the access gate on", () => {
  beforeEach(() => {
    mutableEnv.BLOOMMD_BETA_ACCESS = "1";
    mutableEnv.BLOOMMD_BETA_ALLOWED_EMAILS = "invited@example.test";
    mutableEnv.BLOOMMD_BETA_INVITE_CODES = "beta-code";
  });

  test("still rejects an uninvited address", async () => {
    const response = await signup(formRequest("/api/auth/signup", signupForm("stranger@example.test")));

    expect(response.status).toBe(303);
    expect(decodedLocation(response)).toContain(`${ORIGIN}/signup?`);
    expect(decodedLocation(response)).toContain("Dein kostenloser Testaccount ist für diese E-Mail-Adresse noch nicht freigeschaltet.");
    expect(users.size).toBe(0);
    expect(mails).toHaveLength(0);
  });

  test("rejects a wrong invite code", async () => {
    const response = await signup(formRequest("/api/auth/signup", signupForm("stranger@example.test", { inviteCode: "nope" })));

    expect(decodedLocation(response)).toContain("Der Zugangscode ist ungültig.");
    expect(users.size).toBe(0);
  });

  test("accepts an invited address and a valid code", async () => {
    const invited = await signup(formRequest("/api/auth/signup", signupForm("invited@example.test")));
    const withCode = await signup(formRequest("/api/auth/signup", signupForm("guest@example.test", { inviteCode: "beta-code" })));

    expect(decodedLocation(invited)).toContain("verification=sent");
    expect(decodedLocation(withCode)).toContain("verification=sent");
    expect([...users.keys()].sort()).toEqual(["guest@example.test", "invited@example.test"]);
  });
});

describe("signup consent", () => {
  for (const gate of ["off", "on"] as const) {
    test(`is enforced on the server with the gate ${gate}`, async () => {
      if (gate === "on") {
        mutableEnv.BLOOMMD_BETA_ACCESS = "1";
        mutableEnv.BLOOMMD_BETA_ALLOWED_EMAILS = "invited@example.test";
      }
      const email = gate === "on" ? "invited@example.test" : "consent@example.test";
      const { acceptTerms: _omitted, ...withoutConsent } = signupForm(email);

      for (const form of [withoutConsent, { ...withoutConsent, acceptTerms: "" }, { ...withoutConsent, acceptTerms: "on" }]) {
        const response = await signup(formRequest("/api/auth/signup", form));
        expect(response.status).toBe(303);
        expect(decodedLocation(response)).toContain(`${ORIGIN}/signup?`);
        expect(decodedLocation(response)).toContain("Bitte stimme der Datenschutzerklärung und den AGB zu.");
      }
      expect(users.size).toBe(0);
      expect(mails).toHaveLength(0);
    });
  }

  test("does not count against the rate limit", async () => {
    const address = "198.51.100.77";
    for (let attempt = 0; attempt < SIGNUP_RATE_LIMIT.perSource + 5; attempt += 1) {
      await signup(formRequest("/api/auth/signup", { email: `nc${attempt}@example.test`, password: PASSWORD }, address));
    }
    const response = await signup(formRequest("/api/auth/signup", signupForm("fine@example.test"), address));

    expect(decodedLocation(response)).toContain("verification=sent");
  });
});

describe("signup rate limits", () => {
  test("stops repeated signups for one address from different sources", async () => {
    const email = "repeat@example.test";
    for (let attempt = 0; attempt < SIGNUP_RATE_LIMIT.perAccount; attempt += 1) {
      const response = await signup(formRequest("/api/auth/signup", signupForm(email)));
      expect(decodedLocation(response)).toContain("verification=sent");
    }

    const blocked = await signup(formRequest("/api/auth/signup", signupForm(email)));

    expect(blocked.status).toBe(303);
    expect(decodedLocation(blocked)).toContain(`${ORIGIN}/signup?`);
    expect(decodedLocation(blocked)).toContain("Zu viele Versuche");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(blocked.headers.get("retry-after"))).toBeLessThanOrEqual(SIGNUP_RATE_LIMIT.windowMs / 1000);
  });

  test("stops mass registration with many addresses from one source", async () => {
    const address = "198.51.100.9";
    for (let attempt = 0; attempt < SIGNUP_RATE_LIMIT.perSource; attempt += 1) {
      const response = await signup(formRequest("/api/auth/signup", signupForm(`bulk${attempt}@example.test`), address));
      expect(decodedLocation(response)).toContain("verification=sent");
    }

    const blocked = await signup(formRequest("/api/auth/signup", signupForm("bulk-extra@example.test"), address));

    expect(blocked.status).toBe(303);
    expect(decodedLocation(blocked)).toContain("Zu viele Versuche");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(users.has("bulk-extra@example.test")).toBe(false);
    expect(users.size).toBe(SIGNUP_RATE_LIMIT.perSource);

    const otherSource = await signup(formRequest("/api/auth/signup", signupForm("bulk-other@example.test"), "198.51.100.10"));
    expect(decodedLocation(otherSource)).toContain("verification=sent");
  });

  test("allows more signups per source than per account", () => {
    expect(SIGNUP_RATE_LIMIT.perSource).toBeGreaterThan(SIGNUP_RATE_LIMIT.perAccount);
  });

  test("has English wording for the signup errors", () => {
    for (const message of [SIGNUP_CONSENT_REQUIRED_ERROR, VERIFICATION_NOT_SENT_ERROR, new RateLimitError(60).message]) {
      expect(localizeAuthError(message, "de")).toBe(message);
      expect(localizeAuthError(message, "en")).not.toBe(message);
    }
  });
});

describe("email confirmation stays mandatory", () => {
  test("register, confirm, sign in and reset the password without an invitation", async () => {
    const email = "chain@example.test";
    await signup(formRequest("/api/auth/signup", signupForm(email)));

    const early = await login(formRequest("/api/auth/login", { email, password: PASSWORD, next: "/app" }));
    expect(decodedLocation(early)).toContain(`${ORIGIN}/login?`);
    expect(decodedLocation(early)).toContain("Bitte bestätige zuerst deine E-Mail-Adresse.");
    expect(early.headers.get("set-cookie")).toBeNull();

    const verified = await confirmEmail(lastMail("verification", email)!.token);
    expect(decodedLocation(verified)).toContain("verified=1");

    const signedIn = await login(formRequest("/api/auth/login", { email, password: PASSWORD, next: "/app" }));
    expect(signedIn.status).toBe(303);
    expect(signedIn.headers.get("location")).toBe(`${ORIGIN}/app`);
    expect(signedIn.headers.get("set-cookie")).toContain("bloommd_session=");

    const requested = await requestPasswordReset(formRequest("/api/auth/request-password-reset", { email }));
    expect(decodedLocation(requested)).toContain("reset=requested");
    const reset = await resetPassword(formRequest("/api/auth/reset-password", { token: lastMail("reset", email)!.token, password: NEW_PASSWORD }));
    expect(decodedLocation(reset)).toContain("reset=complete");

    const oldPassword = await login(formRequest("/api/auth/login", { email, password: PASSWORD, next: "/app" }));
    expect(decodedLocation(oldPassword)).toContain("E-Mail oder Passwort ist falsch.");
    const newPassword = await login(formRequest("/api/auth/login", { email, password: NEW_PASSWORD, next: "/app" }));
    expect(newPassword.headers.get("set-cookie")).toContain("bloommd_session=");
  });

  test("a confirmation link works only once", async () => {
    const email = "once@example.test";
    await signup(formRequest("/api/auth/signup", signupForm(email)));
    const { token } = lastMail("verification", email)!;

    expect(decodedLocation(await confirmEmail(token))).toContain("verified=1");
    expect(decodedLocation(await confirmEmail(token))).toContain("error=");
  });

  test("never hands out a session at signup, even when the mail cannot be sent", async () => {
    mailDelivers = false;
    const response = await signup(formRequest("/api/auth/signup", signupForm("nomail@example.test")));

    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie") ?? "").not.toContain("bloommd_session");
    expect(decodedLocation(response)).toContain(`${ORIGIN}/signup?`);
    expect(decodedLocation(response)).toContain("Bestätigungs-E-Mail konnte nicht gesendet werden.");
    expect(decodedLocation(response)).not.toContain("verification=sent");
    expect(users.get("nomail@example.test")?.emailVerifiedAt).toBeNull();
  });

  test("ignores the E2E bypass flag in a production server without the test marker", async () => {
    mutableEnv.BLOOMMD_E2E_AUTH_BYPASS = "1";
    const response = await signup(formRequest("/api/auth/signup", signupForm("bypass@example.test")));

    expect(response.headers.get("set-cookie") ?? "").not.toContain("bloommd_session");
    expect(decodedLocation(response)).toContain("verification=sent");
    expect(users.get("bypass@example.test")?.emailVerifiedAt).toBeNull();

    const attempt = await login(formRequest("/api/auth/login", { email: "bypass@example.test", password: PASSWORD, next: "/app" }));
    expect(attempt.headers.get("set-cookie")).toBeNull();
  });
});

describe("the E2E bypass is fail-closed in a production server (#169)", () => {
  test("bypass flag plus test marker without the local-deployment marker still needs the confirmation mail", async () => {
    mutableEnv.BLOOMMD_E2E_AUTH_BYPASS = "1";
    mutableEnv.BLOOMMD_E2E_TEST_MODE = "1";
    const response = await signup(formRequest("/api/auth/signup", signupForm("closed@example.test")));

    expect(response.headers.get("set-cookie") ?? "").not.toContain("bloommd_session");
    expect(decodedLocation(response)).toContain("verification=sent");
    expect(users.get("closed@example.test")?.emailVerifiedAt).toBeNull();
    const attempt = await login(formRequest("/api/auth/login", { email: "closed@example.test", password: PASSWORD, next: "/app" }));
    expect(attempt.headers.get("set-cookie")).toBeNull();
  });

  test("all three markers (local test server) sign in without mail", async () => {
    mutableEnv.BLOOMMD_E2E_AUTH_BYPASS = "1";
    mutableEnv.BLOOMMD_E2E_TEST_MODE = "1";
    mutableEnv.BLOOMMD_LOCAL_DEPLOYMENT = "1";
    const response = await signup(formRequest("/api/auth/signup", signupForm("local@example.test")));

    expect(response.headers.get("set-cookie")).toContain("bloommd_session=");
    expect(mails).toHaveLength(0);
  });
});

describe("registering an address someone else already registered", () => {
  test("the real owner's signup replaces a password set by an earlier, unconfirmed signup", async () => {
    const email = "victim@example.test";
    await signup(formRequest("/api/auth/signup", signupForm(email, { password: "AttackerPass1234" })));
    const attackerToken = lastMail("verification", email)!.token;

    await signup(formRequest("/api/auth/signup", signupForm(email, { password: PASSWORD })));
    const ownerToken = lastMail("verification", email)!.token;
    expect(ownerToken).not.toBe(attackerToken);

    expect(decodedLocation(await confirmEmail(attackerToken))).toContain("error=");
    expect(decodedLocation(await confirmEmail(ownerToken))).toContain("verified=1");

    const attacker = await login(formRequest("/api/auth/login", { email, password: "AttackerPass1234", next: "/app" }));
    expect(attacker.headers.get("set-cookie")).toBeNull();
    const owner = await login(formRequest("/api/auth/login", { email, password: PASSWORD, next: "/app" }));
    expect(owner.headers.get("set-cookie")).toContain("bloommd_session=");
  });

  test("does not touch a confirmed account and sends no mail", async () => {
    const email = "member@example.test";
    await signup(formRequest("/api/auth/signup", signupForm(email)));
    await confirmEmail(lastMail("verification", email)!.token);
    const mailsBefore = mails.length;
    const hashBefore = users.get(email)!.passwordHash;

    const response = await signup(formRequest("/api/auth/signup", signupForm(email, { password: "AttackerPass1234" })));

    expect(decodedLocation(response)).toContain("verification=sent");
    expect(mails).toHaveLength(mailsBefore);
    expect(users.get(email)!.passwordHash).toBe(hashBefore);
    const attacker = await login(formRequest("/api/auth/login", { email, password: "AttackerPass1234", next: "/app" }));
    expect(attacker.headers.get("set-cookie")).toBeNull();
  });
});

describe("global cap for outgoing account mails (#169)", () => {
  beforeEach(() => {
    mutableEnv.BLOOMMD_MAIL_DAILY_LIMIT = "2";
  });

  test("answers 'temporarily unavailable' at the cap, sends no mail and leaves no account", async () => {
    for (const email of ["a@example.test", "b@example.test"]) {
      const ok = await signup(formRequest("/api/auth/signup", signupForm(email)));
      expect(decodedLocation(ok)).toContain("verification=sent");
    }
    expect(mails).toHaveLength(2);

    const refused = await signup(formRequest("/api/auth/signup", signupForm("c@example.test")));

    expect(refused.status).toBe(303);
    expect(decodedLocation(refused)).toContain(`${ORIGIN}/signup?`);
    expect(decodedLocation(refused)).toContain(SIGNUP_UNAVAILABLE_ERROR);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(refused.headers.get("set-cookie") ?? "").not.toContain("bloommd_session");
    expect(mails).toHaveLength(2);
    expect(users.has("c@example.test")).toBe(false);
  });

  test("covers resend-verification and password reset with the same budget", async () => {
    mutableEnv.BLOOMMD_MAIL_DAILY_LIMIT = "3";
    await signup(formRequest("/api/auth/signup", signupForm("d@example.test")));
    await signup(formRequest("/api/auth/signup", signupForm("e@example.test")));
    await confirmEmail(lastMail("verification", "e@example.test")!.token);
    expect(mails).toHaveLength(2);

    const reset = await requestPasswordReset(formRequest("/api/auth/request-password-reset", { email: "e@example.test", next: "/login" }));
    expect(decodedLocation(reset)).toContain("reset=requested");
    expect(mails).toHaveLength(3);

    const resend = await resendVerification(formRequest("/api/auth/resend-verification", { email: "d@example.test" }));
    expect(decodedLocation(resend)).toContain(MAIL_UNAVAILABLE_ERROR);
    const resetRefused = await requestPasswordReset(formRequest("/api/auth/request-password-reset", { email: "e@example.test", next: "/login" }));
    expect(decodedLocation(resetRefused)).toContain(`${ORIGIN}/forgot-password?`);
    expect(decodedLocation(resetRefused)).toContain(MAIL_UNAVAILABLE_ERROR);
    expect(resetRefused.headers.get("retry-after")).not.toBeNull();
    expect(mails).toHaveLength(3);
  });

  test("an hourly limit applies on top of the daily one", async () => {
    mutableEnv.BLOOMMD_MAIL_DAILY_LIMIT = "100";
    mutableEnv.BLOOMMD_MAIL_HOURLY_LIMIT = "1";
    await signup(formRequest("/api/auth/signup", signupForm("f@example.test")));
    const refused = await signup(formRequest("/api/auth/signup", signupForm("g@example.test")));

    expect(decodedLocation(refused)).toContain(SIGNUP_UNAVAILABLE_ERROR);
    expect(mails).toHaveLength(1);
  });

  test("a confirmed account that registers again uses no mail budget", async () => {
    await signup(formRequest("/api/auth/signup", signupForm("h@example.test")));
    await confirmEmail(lastMail("verification", "h@example.test")!.token);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const again = await signup(formRequest("/api/auth/signup", signupForm("h@example.test")));
      expect(decodedLocation(again)).toContain("verification=sent");
    }
    const other = await signup(formRequest("/api/auth/signup", signupForm("i@example.test")));
    expect(decodedLocation(other)).toContain("verification=sent");
  });

  test("has English wording", () => {
    expect(localizeAuthError(SIGNUP_UNAVAILABLE_ERROR, "en")).toBe("Sign-up is temporarily unavailable. Please try again later.");
    expect(localizeAuthError(MAIL_UNAVAILABLE_ERROR, "en")).toBe("Sending email is temporarily unavailable. Please try again later.");
  });
});

describe("several addresses of one mailbox (#277)", () => {
  async function registerAndConfirm(email: string) {
    await signup(formRequest("/api/auth/signup", signupForm(email)));
    return confirmEmail(lastMail("verification", email)!.token);
  }

  function withoutEmail(response: Response) {
    const url = new URL(decodedLocation(response));
    url.searchParams.delete("email");
    return url.toString();
  }

  test("a variant of a confirmed mailbox gets no account and no mail, and the answer of a confirmed address", async () => {
    await registerAndConfirm("owner@example.test");
    const confirmedAnswer = await signup(formRequest("/api/auth/signup", signupForm("owner@example.test")));
    const mailsBefore = mails.length;
    const usersBefore = users.size;

    for (const variant of ["owner+2@example.test", "Owner+Shop+x@Example.test"]) {
      const response = await signup(formRequest("/api/auth/signup", signupForm(variant)));
      expect(response.status).toBe(303);
      expect(withoutEmail(response)).toBe(withoutEmail(confirmedAnswer));
      expect(decodedLocation(response)).toContain("verification=sent");
      expect(response.headers.get("set-cookie") ?? "").not.toContain("bloommd_session");
    }
    expect(mails).toHaveLength(mailsBefore);
    expect(users.size).toBe(usersBefore);
  });

  test("Gmail dots and googlemail.com belong to the same mailbox, other domains keep their dots", async () => {
    await registerAndConfirm("first.last@gmail.com");
    for (const variant of ["firstlast@gmail.com", "first.last+x@googlemail.com", "f.i.r.s.t.l.a.s.t@gmail.com"]) {
      await signup(formRequest("/api/auth/signup", signupForm(variant)));
      expect(users.has(variant)).toBe(false);
    }
    await registerAndConfirm("first.last@example.test");
    await signup(formRequest("/api/auth/signup", signupForm("firstlast@example.test")));
    expect(users.has("firstlast@example.test")).toBe(true);
  });

  test("an unconfirmed account does not block the mailbox, and a variant does not use up the mail budget", async () => {
    mutableEnv.BLOOMMD_MAIL_DAILY_LIMIT = "2";
    await signup(formRequest("/api/auth/signup", signupForm("open@example.test")));
    const variant = await signup(formRequest("/api/auth/signup", signupForm("open+2@example.test")));
    expect(decodedLocation(variant)).toContain("verification=sent");
    expect(users.has("open+2@example.test")).toBe(true);
    expect(mails).toHaveLength(2);

    // Budget is used up (2 of 2). A blocked variant of a confirmed mailbox must not need any.
    resetMailBudgetForTests();
    await registerAndConfirm("budget@example.test");
    const before = mails.length;
    const blocked = await signup(formRequest("/api/auth/signup", signupForm("budget+2@example.test")));
    expect(decodedLocation(blocked)).toContain("verification=sent");
    expect(mails).toHaveLength(before);
    const next = await signup(formRequest("/api/auth/signup", signupForm("another@example.test")));
    expect(decodedLocation(next)).toContain("verification=sent");
    expect(users.has("another@example.test")).toBe(true);
  });

  test("the signup limit per account counts the variants of one mailbox together", async () => {
    for (let attempt = 0; attempt < SIGNUP_RATE_LIMIT.perAccount; attempt += 1) {
      const response = await signup(formRequest("/api/auth/signup", signupForm(`rate+${attempt}@example.test`)));
      expect(decodedLocation(response)).toContain("verification=sent");
    }
    const blocked = await signup(formRequest("/api/auth/signup", signupForm("rate+extra@example.test")));
    expect(decodedLocation(blocked)).toContain("Zu viele Versuche");
    const other = await signup(formRequest("/api/auth/signup", signupForm("rate2@example.test")));
    expect(decodedLocation(other)).toContain("verification=sent");
  });

  test("a second account of the mailbox is not confirmed when its link is used after the first was confirmed", async () => {
    await signup(formRequest("/api/auth/signup", signupForm("pair@example.test")));
    await signup(formRequest("/api/auth/signup", signupForm("pair+2@example.test")));
    const firstToken = lastMail("verification", "pair@example.test")!.token;
    const secondToken = lastMail("verification", "pair+2@example.test")!.token;

    expect(decodedLocation(await confirmEmail(firstToken))).toContain("verified=1");
    const refused = await confirmEmail(secondToken);
    expect(refused.status).toBe(303);
    expect(decodedLocation(refused)).toContain(`${ORIGIN}/login?`);
    expect(new URL(refused.headers.get("location")!).searchParams.get("error")).toBe(DUPLICATE_TRIAL_ERROR);
    expect(decodedLocation(refused)).not.toContain("verified=1");
    expect(users.get("pair+2@example.test")?.emailVerifiedAt).toBeNull();
    expect(users.get("pair@example.test")?.emailVerifiedAt).not.toBeNull();

    const attempt = await login(formRequest("/api/auth/login", { email: "pair+2@example.test", password: PASSWORD, next: "/app" }));
    expect(attempt.headers.get("set-cookie")).toBeNull();
  });

  test("the refusal has English wording", () => {
    expect(localizeAuthError(DUPLICATE_TRIAL_ERROR, "de")).toBe(DUPLICATE_TRIAL_ERROR);
    expect(localizeAuthError(DUPLICATE_TRIAL_ERROR, "en")).not.toBe(DUPLICATE_TRIAL_ERROR);
  });
});

describe("refused signup keeps name and consent (#838)", () => {
  const draftOf = (response: Response) => {
    const value = /bloommd_signup_draft=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
    return parseSignupDraft(value === undefined ? undefined : decodeURIComponent(value));
  };

  test("a password without digits keeps both, never the password", async () => {
    const response = await signup(formRequest("/api/auth/signup", signupForm("draft@example.test", { name: "Alex Beispiel", password: "onlyletters" })));

    expect(response.status).toBe(303);
    expect(decodedLocation(response)).toContain("/signup?");
    expect(decodedLocation(response)).not.toContain("Alex");
    expect(draftOf(response)).toEqual({ name: "Alex Beispiel", consent: true });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/signup");
    expect(cookie).not.toContain("onlyletters");
  });

  test("consent that was not given stays unchecked", async () => {
    const response = await signup(formRequest("/api/auth/signup", { email: "draft2@example.test", password: PASSWORD, next: "/app", name: "Alex" }));

    expect(draftOf(response)).toEqual({ name: "Alex", consent: false });
  });

  test("an accepted signup drops the kept values on every path", async () => {
    const dropped = (response: Response) =>
      response.headers.getSetCookie().find((cookie) => cookie.startsWith("bloommd_signup_draft="));
    const expectDropped = (response: Response) => {
      expect(dropped(response)).toStartWith("bloommd_signup_draft=;");
      expect(dropped(response)).toContain("Path=/signup");
      expect(dropped(response)).toContain("Max-Age=0");
    };

    expectDropped(await signup(formRequest("/api/auth/signup", signupForm("done@example.test"))));

    await confirmEmail(lastMail("verification", "done@example.test")!.token);
    expectDropped(await signup(formRequest("/api/auth/signup", signupForm("done+2@example.test"))));

    mutableEnv.BLOOMMD_E2E_AUTH_BYPASS = "1";
    mutableEnv.BLOOMMD_E2E_TEST_MODE = "1";
    mutableEnv.BLOOMMD_LOCAL_DEPLOYMENT = "1";
    const bypass = await signup(formRequest("/api/auth/signup", signupForm("direct@example.test")));
    expectDropped(bypass);
    expect(bypass.headers.get("set-cookie")).toContain("bloommd_session=");
  });

  test("an unreadable cookie is an empty form", () => {
    expect(parseSignupDraft("{nope")).toEqual({ name: "", consent: false });
    expect(parseSignupDraft(undefined)).toEqual({ name: "", consent: false });
  });
});
