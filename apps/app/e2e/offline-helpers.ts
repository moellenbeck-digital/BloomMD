import { chromium, expect as baseExpect, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page, type TestInfo, type WebSocketRoute } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { latestLink } from "./fixtures/mail-outbox";

// Shared helpers of the offline conflict E2E specs: @t261 (`offline-collaboration.spec.ts`) and @t346
// (`offline-t346.spec.ts`). Extracted unchanged from the @t261 spec so that both run on the same code.
// `routeWebSocket` below only forwards frames to the real sync server or closes the connection (lost network);
// it never fakes or rewrites sync content. Reset procedure: docs/offline-konflikt.md.

export const expect = baseExpect.configure({ timeout: 15_000 });

export const PASSWORD = "Testpass12345";
export const LOCAL_PROJECT = "chromium-offline";
export const localWorkspace = resolve(process.cwd(), "../../.qa/playwright-offline-workspace");
export const snapshotRoot = resolve(localWorkspace, ".snapshots");

export interface Run {
  local: boolean;
  origin: string;
  email: string;
  tag: string;
  /** Root title of the edited file, unique per run. */
  rootTitle: string;
  alphaFile: string;
  compareFile: string;
  /** Session of the test account, used for API calls that must not depend on a client being offline. */
  api: BrowserContext;
  /** Browser contexts of the two clients, closed by `finish`. */
  contexts: BrowserContext[];
}

export interface Client {
  label: "A" | "B";
  page: Page;
  /** Cuts the connection to the sync server (and HTTP) like a lost network. */
  goOffline(): Promise<void>;
  /**
   * Only the sync server is unreachable; the page itself can still load (used to reload "offline").
   * It does not close a connection that is already open. For a client that must never have reached the
   * sync server, open it with `openClient(..., { syncBlocked: true })` instead.
   */
  blockSyncOnly(): Promise<void>;
  /** Number of sync connections this client has established to the sync server so far. */
  syncConnections(): number;
  /**
   * Holds back everything the sync server sends this client (the page sees an open connection, but no answer),
   * until `releaseServerFrames`. Only for a client opened with `openClient(..., { holdServerFrames: true })` (#1060).
   */
  holdServerFrames(): void;
  /** Delivers the frames held back so far, in order, and passes later ones through again. */
  releaseServerFrames(): void;
  /** Number of server frames of the current connection that are held back right now. */
  heldServerFrames(): number;
  goOnline(): Promise<void>;
  /** Like `goOnline`, but does not wait for "Synced": for a case in which the server refuses the device (#1560). */
  allowSync(): Promise<void>;
  /**
   * Interrupts the established connection once; the provider reconnects by itself. With a close code the
   * provider treats as final (e.g. 4004) it gives up instead and shows "Reconnect".
   */
  dropConnection(code?: number): Promise<void>;
  /** Goes back online, waits until the provider has reached the sync server, then cuts the connection again (and keeps it cut). */
  reconnectThenCut(): Promise<void>;
  close(): Promise<void>;
}

export function alphaMarkdown(run: Pick<Run, "tag" | "rootTitle">): string {
  return [
    "---",
    `title: ${run.rootTitle}`,
    `id: offline-alpha-${run.tag}`,
    "layout:",
    "  direction: LR",
    "---",
    "",
    `# ${run.rootTitle} <!-- bloommd:id=off-root -->`,
    "",
    "Ausgangsdatei für #261: zwei Clients bearbeiten sie getrennt offline.",
    "",
    "## Alpha <!-- bloommd:id=off-alpha -->",
    "",
    "## Beta <!-- bloommd:id=off-beta -->",
    "",
    "## Gamma <!-- bloommd:id=off-gamma -->",
    "",
  ].join("\n");
}

export function compareMarkdown(tag: string): string {
  return [
    "---",
    `title: Offline Vergleich ${tag}`,
    `id: offline-vergleich-${tag}`,
    "layout:",
    "  direction: LR",
    "---",
    "",
    `# Offline Vergleich ${tag} <!-- bloommd:id=cmp-root -->`,
    "",
    "Unveränderte Vergleichsdatei: bleibt während des gesamten Tests unverändert.",
    "",
    "## Alpha <!-- bloommd:id=cmp-alpha -->",
    "",
    "## Beta <!-- bloommd:id=cmp-beta -->",
    "",
  ].join("\n");
}

export const apiUrl = (filename: string, suffix = "") => `/api/mindmaps/${encodeURIComponent(filename)}${suffix}`;

export async function createFile(run: Run, filename: string, markdown: string) {
  const response = await run.api.request.post("/api/mindmaps", { headers: { Origin: run.origin }, data: { filename, markdown } });
  expect(response.status(), `create ${filename}: ${await response.text()}`).toBe(201);
}

/** Signs up the test account in a first client context and creates the starting files through the app API. */
export async function startRun(
  browser: Browser,
  testInfo: TestInfo,
  options: { viewport?: Viewport; /** Starting file instead of `alphaMarkdown` (#1567: nodes with a text). */ alphaMarkdown?: (run: Run) => string } = {},
): Promise<{ run: Run; a: Client; b: Client }> {
  testInfo.setTimeout(240_000);
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const run = {
    // Own configs of later tickets (e.g. "chromium-offline-t346") run against the same local servers.
    local: testInfo.project.name === LOCAL_PROJECT || testInfo.project.name.startsWith(`${LOCAL_PROJECT}-`),
    origin: "",
    email: `offline-${tag}@bloommd.local`,
    tag,
    rootTitle: `Offline Alpha ${tag}`,
    alphaFile: `offline-alpha-${tag}.md`,
    compareFile: `offline-vergleich-${tag}.md`,
    contexts: [],
  } as unknown as Run;

  const a = await openClient(browser, run, "A", options.viewport);
  await createFile(run, run.alphaFile, options.alphaMarkdown?.(run) ?? alphaMarkdown(run));
  await createFile(run, run.compareFile, compareMarkdown(tag));
  await openDocument(a.page, run);
  const b = await openClient(browser, run, "B", options.viewport);
  await openDocument(b.page, run);
  // A second client can make the dev server reload the first one (hot-reload sync message after a build
  // on a cold server). Wait until A shows the document again and is synced before a test cuts its network.
  await openDocument(a.page, run);
  return { run, a, b };
}

export interface Viewport { width: number; height: number }

export interface OpenClientOptions {
  /** The sync server is unreachable from the first request on: the client never reaches it (first sync, #551). */
  syncBlocked?: boolean;
  /** The client can hold back the answers of the sync server (`holdServerFrames`, #1060). Without it frames pass unchanged. */
  holdServerFrames?: boolean;
}

export async function openClient(browser: Browser, run: Run, label: "A" | "B", viewport: Viewport = { width: 1600, height: 900 }, options: OpenClientOptions = {}): Promise<Client> {
  // The sync status is only shown from the 2xl breakpoint (1536px), so the width must stay at 1536 or more.
  let context: BrowserContext;
  // The first client signs the account up; a client that opens later (after a restore) uses the account.
  const signup = label === "A" && !run.api;
  if (signup) {
    context = await browser.newContext({ viewport });
  } else {
    // Same account, own browser storage (own offline queue).
    context = await browser.newContext({ viewport, storageState: await run.api.storageState() });
  }
  run.contexts.push(context);
  const page = await context.newPage();
  const state = {
    blocked: options.syncBlocked ?? false,
    route: null as WebSocketRoute | null,
    connections: 0,
    hold: false,
    held: [] as Array<{ route: WebSocketRoute; message: string | Buffer }>,
  };
  await page.routeWebSocket(/\/ws\//, (route) => {
    if (state.blocked) {
      void route.close({ code: 1000, reason: "offline" });
      return;
    }
    state.route = route;
    state.connections += 1;
    const server = route.connectToServer();
    if (options.holdServerFrames) {
      // Only server -> page is taken over; the other directions keep Playwright's default forwarding.
      state.held.length = 0;
      server.onMessage((message) => {
        if (state.hold) state.held.push({ route, message });
        else route.send(message);
      });
    }
    // With an `onClose` handler Playwright no longer forwards the closing, so it is passed on to the server here
    // (#492); else the sync server would keep the client. A WebSocket only accepts 1000 or 3000-4999 as own code.
    route.onClose((code, reason) => {
      if (state.route === route) state.route = null;
      const allowed = code === 1000 || (code !== undefined && code >= 3000 && code <= 4999);
      void server.close({ code: allowed ? code : 1000, reason });
    });
  });
  await page.addInitScript((deviceLabel) => {
    window.localStorage.setItem("bloommd-theme", "light");
    window.localStorage.setItem("bloommd_onboarding_seen", "1");
    window.localStorage.setItem("bloommd-device-label", deviceLabel);
  }, `Gerät ${label}`);

  if (signup) {
    // Sign-up and mail confirmation are rate limited per client address too (20 per hour). Each new account counts
    // for its own address, so that a suite with more than 20 cases is not refused (honoured outside production).
    const address = clientAddress();
    await page.route(/\/api\/auth\/(signup|verify-email)/, (route) => route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": address } }));
    await page.goto(`/signup?next=%2Fapp%3Flang%3Den&lang=en`);
    await page.getByLabel("Name").fill("Offline Test");
    await page.getByLabel("Email").fill(run.email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByTestId("signup-consent").check();
    // Real auth refuses a form sent faster than a person could (human form signal, at least 800 ms after it opened).
    await page.waitForTimeout(1_500);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL((url) => url.pathname === "/app" || url.pathname === "/login", { timeout: 30_000 });
    // Real auth (local cloud run, #492): the account is confirmed through the mail outbox, then logged in.
    if (new URL(page.url()).pathname === "/login") await confirmAndLogin(page, run.email);
    await expect(page).toHaveURL((url) => url.pathname === "/app");
    await expect(page.getByTestId("mindmap-canvas")).toBeVisible({ timeout: 90_000 });
    run.origin = new URL(page.url()).origin;
    // API session of the same account; it never goes offline.
    run.api = await browser.newContext({ storageState: await context.storageState() });
  } else {
    await page.goto(`/app?lang=en`);
    await expect(page.getByTestId("mindmap-canvas")).toBeVisible({ timeout: 90_000 });
  }

  const reconnectIfFailed = async () => {
    const retry = page.getByRole("button", { name: "Reconnect" });
    if (await retry.isVisible().catch(() => false)) await retry.click();
  };
  return {
    label,
    page,
    async goOffline() {
      state.blocked = true;
      await context.setOffline(true);
      await state.route?.close({ code: 1000, reason: "offline" });
      await expect(page.getByTestId("sync-status")).not.toContainText("Synced");
    },
    async blockSyncOnly() {
      state.blocked = true;
      await context.setOffline(false);
    },
    syncConnections: () => state.connections,
    holdServerFrames() {
      if (!options.holdServerFrames) throw new Error("Client was not opened with { holdServerFrames: true }.");
      state.hold = true;
    },
    releaseServerFrames() {
      state.hold = false;
      for (const { route, message } of state.held.splice(0)) route.send(message);
    },
    heldServerFrames: () => state.held.length,
    async allowSync() {
      state.blocked = false;
      await context.setOffline(false);
    },
    async goOnline() {
      state.blocked = false;
      await context.setOffline(false);
      await expect
        .poll(async () => {
          await reconnectIfFailed();
          return page.getByTestId("sync-status").innerText();
        }, { timeout: 60_000 })
        .toContain("Synced");
    },
    async reconnectThenCut() {
      state.blocked = false;
      await context.setOffline(false);
      await expect
        .poll(async () => {
          await reconnectIfFailed();
          return state.route !== null;
        }, { timeout: 60_000 })
        .toBe(true);
      state.blocked = true;
      await state.route?.close({ code: 1000, reason: "cut during reconnect" });
      await expect(page.getByTestId("sync-status")).not.toContainText("Synced");
    },
    async dropConnection(code = 1000) {
      if (!state.route) throw new Error("No active sync WebSocket route found.");
      await state.route.close({ code, reason: "test interruption" });
    },
    close: () => context.close(),
  };
}

/** A second tab of a client's browser profile: the same storage, so the same offline queue (#1580). */
export interface Tab {
  page: Page;
  /** Cuts the sync connection of this tab. The network of the profile is cut with `Client.goOffline`. */
  goOffline(): Promise<void>;
  /** The tab may reach the sync server again (it reconnects by itself once the profile is online). */
  allowSync(): void;
  /** Closes the page the way a person closes the tab. */
  close(): Promise<void>;
}

/**
 * Opens the run's file in another tab of `client`'s browser profile. Like `openClient`, only frames are passed on
 * or the connection is closed; nothing is faked.
 */
export async function openTab(client: Client, run: Run): Promise<Tab> {
  const page = await client.page.context().newPage();
  const state = { blocked: false, route: null as WebSocketRoute | null };
  await page.routeWebSocket(/\/ws\//, (route) => {
    if (state.blocked) {
      void route.close({ code: 1000, reason: "offline" });
      return;
    }
    state.route = route;
    const server = route.connectToServer();
    route.onClose((code, reason) => {
      if (state.route === route) state.route = null;
      const allowed = code === 1000 || (code !== undefined && code >= 3000 && code <= 4999);
      void server.close({ code: allowed ? code : 1000, reason });
    });
  });
  await page.goto(`/app?lang=en`);
  await expect(page.getByTestId("mindmap-canvas")).toBeVisible({ timeout: 90_000 });
  await openDocument(page, run);
  return {
    page,
    async goOffline() {
      state.blocked = true;
      await state.route?.close({ code: 1000, reason: "offline" });
      await expect(page.getByTestId("sync-status")).not.toContainText("Synced");
    },
    allowSync() {
      state.blocked = false;
    },
    close: () => page.close(),
  };
}

function clientAddress() {
  return `10.48.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
}

/** Opens the confirmation link of the signup mail (outbox file of the E2E test mode) and logs the account in. */
async function confirmAndLogin(page: Page, email: string) {
  await expect.poll(() => latestLink(email, "/api/auth/verify-email"), { message: `confirmation mail to ${email}`, timeout: 15_000 }).not.toBeNull();
  await page.goto((await latestLink(email, "/api/auth/verify-email"))!);
  const origin = new URL(page.url()).origin;
  // Sign-in is rate limited per client address (10 per 15 minutes) and every case signs in from localhost, so a
  // suite with more cases would be refused. Each sign-in counts for its own address (honoured outside production).
  const client = clientAddress();
  const response = await page.request.post("/api/auth/login", { headers: { Origin: origin, "x-forwarded-for": client }, form: { email, password: PASSWORD, next: "/app" }, maxRedirects: 0 });
  expect(response.status(), "login").toBe(303);
  expect(decodeURIComponent(response.headers().location ?? ""), "login redirect").not.toContain("error");
  await page.goto("/app?lang=en");
}

/**
 * Opens the run's file through the file browser unless it is already shown (a reload may reopen it).
 * Without `requireSync` (reload while the sync server is unreachable) it does not wait for "Synced".
 */
export async function openDocument(page: Page, run: Run, options: { requireSync: boolean; titles?: string[] } = { requireSync: true }) {
  // After a reload the app restores the open tab itself; opening the file again would replace the restored
  // (offline) state with the server version. Only open it when the tab does not come back.
  const restored = await node(page, run.rootTitle).waitFor({ state: "visible", timeout: 10_000 }).then(() => true, () => false);
  if (!restored) {
    await page.getByTitle(/Open file browser|Datei-Browser/).click();
    await page.getByTestId("file-browser-search").fill(run.rootTitle);
    await page.locator(`[data-testid="file-drawer-open-file"][data-filename="${run.alphaFile}"]`).click();
    await expect(node(page, run.rootTitle)).toBeVisible();
    if (await page.getByTestId("file-drawer").isVisible().catch(() => false)) await page.keyboard.press("Escape");
  }
  if (!options.requireSync) return;
  for (const title of options.titles ?? ["Alpha", "Beta", "Gamma"]) await expect(node(page, title)).toBeVisible();
  const status = page.getByTestId("sync-status");
  await expect(status, `sync status: ${await status.innerText().catch(() => "n/a")}`).toContainText(/Synced|Synchronisiert/, { timeout: 30_000 }); // `?lang=de` shows the German label
}

export function node(page: Page, title: string): Locator {
  return page.locator(`[data-node-label="${title}"]`).first();
}

export function conflictCopy(page: Page, title: string, device: string): Locator {
  return page.locator(`[data-node-label^="Konflikt: ${title} (${device}, "]`);
}

export async function rename(page: Page, from: string, to: string) {
  const target = node(page, from);
  await target.click();
  await target.press("r");
  const input = page.getByTestId("node-rename-input");
  await expect(input).toBeVisible();
  await input.fill(to);
  await input.press("Enter");
  await expect(node(page, to)).toBeVisible();
}

export async function addChild(page: Page, parent: string, title: string) {
  await node(page, parent).click();
  await page.getByTestId("node-action-add-child").click();
  const created = page.locator('[data-node-label="New node"], [data-node-label="Neuer Node"]').first();
  await expect(created).toBeVisible();
  const input = created.locator("input");
  await expect(input).toBeFocused();
  await input.fill(title);
  await input.press("Enter");
  await expect(node(page, title)).toBeVisible();
}

/** The local edits reached the device's own storage; only then does a reload keep them. */
export async function expectQueued(page: Page) {
  await expect(page.getByTestId("sync-offline-pending")).toBeVisible();
}

export async function labels(page: Page): Promise<string[]> {
  return page.locator("[data-node-label]").evaluateAll((elements) => [...new Set(elements.map((element) => element.getAttribute("data-node-label") ?? ""))].sort());
}

export interface ServerDocument {
  frontmatter: unknown;
  nodes: Record<string, { title: string; level: number; children: string[]; content?: string }>;
  rootId: string;
  storage?: { version?: number };
}

/** What the app stores for the file, read through the app API (not from a disk). */
export async function readServerDocument(run: Run, filename: string): Promise<ServerDocument> {
  const response = await run.api.request.get(apiUrl(filename), { headers: { Origin: run.origin } });
  expect(response.ok(), `read ${filename}: ${response.status()}`).toBe(true);
  return (await response.json()) as ServerDocument;
}

/** Heading lines without id comments: level and order of the headings are the tree. */
export const markdownOutline = (markdown: string) => markdown.split("\n").filter((line) => /^#{1,6} /.test(line)).map((line) => line.replace(/\s*<!--.*$/, "").trimEnd());

/**
 * The outline (`markdownOutline`) of what the app stores for the file: depth-first from the root, one heading per
 * node reached through the child lists, level and order as stored. A node that no list from the root reaches is
 * missing from it, as it would be missing from the saved file. A circle in the child lists is an error.
 */
export function documentOutline(doc: Pick<ServerDocument, "nodes" | "rootId">): string[] {
  const lines: string[] = [];
  const visit = (id: string, path: string[]) => {
    const entry = doc.nodes[id];
    if (!entry) throw new Error(`node ${id} is listed as a child but missing (${path.join(" > ")})`);
    if (path.includes(id)) throw new Error(`circle in the stored file: ${[...path, id].join(" > ")}`);
    lines.push(`${"#".repeat(entry.level)} ${entry.title}`.trimEnd());
    for (const child of entry.children) visit(child, [...path, id]);
  };
  visit(doc.rootId, []);
  return lines;
}

/**
 * The saved file as an outline (level and order of the headings). Locally (`run.local`) the file is read from the
 * workspace on disk; against a running system it lies on the server, so it is read through the app API (#1081).
 */
export async function savedOutline(run: Run, filename = run.alphaFile): Promise<string[]> {
  if (run.local) return markdownOutline(await readFile(resolve(localWorkspace, filename), "utf8"));
  return documentOutline(await readServerDocument(run, filename));
}

/** All node titles of the stored file (with duplicates), sorted. */
export async function serverTitles(run: Run, filename = run.alphaFile): Promise<string[]> {
  const doc = await readServerDocument(run, filename);
  return Object.values(doc.nodes).map((entry) => entry.title).sort();
}

export const unique = (values: string[]) => [...new Set(values)].sort();
export const countOf = (titles: string[], predicate: (title: string) => boolean) => titles.filter(predicate).length;

/** Fingerprint of the comparison file: content and version as the app reports them. */
export async function fingerprint(run: Run, filename: string): Promise<string> {
  const doc = await readServerDocument(run, filename);
  return JSON.stringify({ frontmatter: doc.frontmatter, nodes: doc.nodes, rootId: doc.rootId, version: doc.storage?.version ?? null });
}

/** Markdown export through the UI (menu entry "Markdown"); returns the downloaded text. */
export async function exportMarkdown(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await page.getByTestId("toolbar-export").click();
  await page.getByTestId("export-markdown").click();
  return readFile((await (await download).path())!, "utf8");
}

export const exportedHeadings = (markdown: string) => [...markdown.matchAll(/^#{1,6} (.+?)(?: <!--.*)?$/gm)].map((match) => match[1]!).sort();

// --- local mode: pre-merge snapshots of the sync server -------------------------------------------

export interface Snapshot { meta: { filename: string; device: string; conflictNodeIds: string[] }; server: string; client: string }

export async function readLocalSnapshots(run: Run): Promise<Snapshot[]> {
  const rooms = await readdir(snapshotRoot).catch(() => []);
  const result: Snapshot[] = [];
  for (const room of rooms) {
    for (const id of (await readdir(resolve(snapshotRoot, room))).sort()) {
      const dir = resolve(snapshotRoot, room, id);
      const meta = JSON.parse(await readFile(resolve(dir, "meta.json"), "utf8")) as Snapshot["meta"];
      if (!meta.filename.includes(run.tag)) continue;
      result.push({ meta, server: await readFile(resolve(dir, "server.md"), "utf8"), client: await readFile(resolve(dir, "client.md"), "utf8") });
    }
  }
  return result;
}

// --- restore through the version history API ---------------------------------------------------------

export interface HistoryResponse { source: "local" | "cloud"; canRestore: boolean; revisions: Array<{ id: string; replacedAt: string }> }

/** The version history of a file as the app reports it (the list the UI shows), newest first. */
export async function readHistory(run: Run, filename: string): Promise<HistoryResponse> {
  const response = await run.api.request.get(apiUrl(filename, "/history"), { headers: { Origin: run.origin } });
  expect(response.ok(), `history ${filename}: ${response.status()}`).toBe(true);
  return (await response.json()) as HistoryResponse;
}

/** Restores one version of the history through the app API; retries while the room is still occupied. */
export async function restoreVersion(run: Run, filename: string, revisionId: string): Promise<string[]> {
  let last = "";
  await expect
    .poll(async () => {
      const response = await run.api.request.post(apiUrl(filename, "/history"), { headers: { Origin: run.origin }, data: { revisionId } });
      const now = `${response.status()} ${(await response.text()).slice(0, 200)}`;
      if (now !== last) console.log(`restore ${revisionId}: ${now}`);
      last = now;
      return response.status();
    }, { timeout: 60_000, intervals: [1_000, 2_000, 3_000] })
    .toBe(200);
  return serverTitles(run, filename);
}

/**
 * Restoring a note of a folder writes its file. A sync room that is still alive would keep (and later
 * persist) the old state, so the clients are closed first and the room is given time to go away:
 * locally the health endpoint of the sync server tells, on a running system its idle time
 * (`SYNC_DESTROY_DELAY`, 30 s by default) is waited out.
 */
export async function waitForEmptyRoom(run: Run) {
  if (!run.local) {
    await new Promise((done) => setTimeout(done, Number(process.env.PLAYWRIGHT_SYNC_ROOM_IDLE_MS ?? 35_000)));
    return;
  }
  const syncPort = process.env.PLAYWRIGHT_OFFLINE_SYNC_PORT ?? "4612";
  await expect
    .poll(async () => ((await (await fetch(`http://localhost:${syncPort}/health`)).json()) as { rooms: number }).rooms, { timeout: 30_000, intervals: [500, 1_000] })
    .toBe(0);
}

/**
 * Restarts the local sync server process (#493): SIGTERM, wait for the exit, start a new process,
 * wait until it is healthy (`e2e/sync-restart-server.ts`). Only the local mode has a server to restart.
 */
export async function restartSyncServer(): Promise<{ restarts: number; exitCode: number | null; pid: number }> {
  const controlPort = process.env.PLAYWRIGHT_OFFLINE_SYNC_CONTROL_PORT ?? "4622";
  const response = await fetch(`http://127.0.0.1:${controlPort}/restart`, { method: "POST" });
  const body = (await response.json()) as { restarts: number; exitCode: number | null; pid: number; error?: string };
  expect(response.ok, `sync server restart: ${body.error ?? response.status}`).toBe(true);
  return body;
}

/**
 * After a restart of the sync server (#493): waits until the client is connected to the new process
 * and its offline queue has reached it. "Synced" alone is not enough: a connection can open and drop
 * again while the new process starts, and the provider then sits in its reconnect backoff (up to
 * 30 s per attempt). Done when the client shows "Synced" without the "Saved locally" marker and the
 * server counts it in a room; a failed connection is retried with "Reconnect".
 */
export async function expectReconnected(client: Client) {
  const syncPort = process.env.PLAYWRIGHT_OFFLINE_SYNC_PORT ?? "4612";
  const retry = client.page.getByRole("button", { name: "Reconnect" });
  await expect
    .poll(async () => {
      if (await retry.isVisible().catch(() => false)) await retry.click();
      const status = await client.page.getByTestId("sync-status").innerText().catch(() => "");
      const pending = await client.page.getByTestId("sync-offline-pending").count();
      const health = await fetch(`http://localhost:${syncPort}/health`)
        .then((response) => response.json() as Promise<{ clients: number }>)
        .catch(() => ({ clients: 0 }));
      return { synced: status.includes("Synced"), pending, serverClients: health.clients > 0 };
    }, { message: `client ${client.label} reconnected to the restarted sync server`, timeout: 90_000, intervals: [250, 500, 1_000] })
    .toEqual({ synced: true, pending: 0, serverClients: true });
}

/**
 * Restores every stored version of the file one after the other (version history API) and returns the
 * node titles each of them yields. Needs the room to be empty, so the clients are closed first.
 *
 * The list is read once. In the cloud it is walked from the oldest to the newest entry (#562): a restore
 * is a save, it stores the version it replaces and, with a full history (`NOTE_HISTORY_LIMIT`, 20), pushes
 * the oldest entry out. Newest first, the entries at the end of the list would be gone before their turn
 * (404 "Version not found."); oldest first, a restore only ever removes the entry that was just restored.
 * A folder keeps its order (newest first): the spec relies on which state the last restore replaced.
 */
export async function restoreAllVersions(run: Run, filename: string): Promise<string[][]> {
  const { revisions, canRestore, source } = await readHistory(run, filename);
  expect(canRestore).toBe(true);
  expect(revisions.length).toBeGreaterThanOrEqual(2);
  // Evidence for #562: how many history entries exist before the first restore (limit 20, source cloud/folder).
  console.log(`history entries before restore: ${revisions.length} (source ${source}, ${filename})`);
  const results: string[][] = [];
  for (const revision of source === "cloud" ? [...revisions].reverse() : revisions) results.push(await restoreVersion(run, filename, revision.id));
  return results;
}

// --- restore through the version history dialog -----------------------------------------------------

/** Restores the n-th entry of the open version-history dialog (newest first); retries while the sync room is still occupied. */
export async function restoreViaDialog(page: Page, index: number): Promise<void> {
  const success = page.getByTestId("note-history-success");
  const failure = page.getByTestId("note-history-error");
  await expect
    .poll(
      async () => {
        await page.getByTestId("note-history-restore").nth(index).click();
        await page.getByTestId("note-history-confirm-restore").click();
        await expect(success.or(failure)).toBeVisible();
        return success.isVisible();
      },
      { timeout: 60_000, intervals: [1_500, 2_500, 3_500] },
    )
    .toBe(true);
}

// --- cleanup --------------------------------------------------------------------------------------

export async function deleteFile(run: Run, filename: string) {
  // A room that still has clients refuses the change, so retry for a moment.
  await expect
    .poll(async () => {
      const response = await run.api.request.delete(apiUrl(filename), { headers: { Origin: run.origin } });
      return response.ok() || response.status() === 404;
    }, { timeout: 30_000, intervals: [1_000, 2_000] })
    .toBe(true);
}

/**
 * Runs one full start (signup, two clients, offline and back) against the fresh dev server before the first test.
 * `next dev` compiles a route on first use, and every build sends the open pages a hot-reload message; a page
 * whose build is stale then reloads itself (the same effect that WIKI_ROUTE_WARMUP_PATHS describes). On a cold
 * server this hit the first @t261 case in the middle of a step (#1010). The setup requests the server routes first;
 * that alone does not prevent it, because the client chunks only compile when a browser asks for them.
 */
export async function warmUpDevServer(baseURL: string): Promise<void> {
  const browser = await chromium.launch();
  // Contexts made outside the test runner do not inherit `use.baseURL`.
  const withBase = { newContext: (options: BrowserContextOptions = {}) => browser.newContext({ baseURL, ...options }) } as unknown as Browser;
  const testInfo = { setTimeout: () => undefined, annotations: [], project: { name: LOCAL_PROJECT } } as unknown as TestInfo;
  let run: Run | undefined;
  try {
    const started = await startRun(withBase, testInfo);
    run = started.run;
    await started.a.goOffline();
    await started.a.goOnline();
    await started.a.page.reload();
    await started.b.page.reload();
    for (const client of [started.a, started.b]) await openDocument(client.page, run);
  } finally {
    await finish(run, testInfo);
    await browser.close();
  }
}

/** Removes the run's files and, where the system allows it, the test account. */
export async function finish(run: Run | undefined, testInfo: TestInfo) {
  if (!run) return;
  for (const context of run.contexts) await context.close().catch(() => undefined);
  if (!run.api) return;
  try {
    for (const filename of [run.alphaFile, run.compareFile]) await deleteFile(run, filename);
    const response = await run.api.request.post("/api/account/delete", {
      headers: { Origin: run.origin },
      form: { confirmation: run.email, password: PASSWORD },
      maxRedirects: 0,
    });
    const location = response.headers().location ?? "";
    if (response.status() !== 303 || location.includes("accountError")) {
      testInfo.annotations.push({ type: "cleanup", description: `Test account ${run.email} was not deleted (status ${response.status()}); files are removed.` });
    }
  } catch (error) {
    testInfo.annotations.push({ type: "cleanup", description: `Cleanup of ${run.email} incomplete: ${error instanceof Error ? error.message : String(error)}` });
  } finally {
    await run.api.close().catch(() => undefined);
  }
}

