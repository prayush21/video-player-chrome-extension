import fs from "node:fs";
import path from "node:path";
import type { Page, Worker } from "@playwright/test";
import {
  DIST,
  expect,
  playerUrl,
  readWatchList,
  test,
  trackErrors,
} from "./extension";
import { routeYouTube } from "./sites";

// Chrome's native context menu can't be clicked from Playwright, so these call
// the same functions the menu's onClicked listener calls (they are globals in
// the service worker) with the info/tab objects Chrome would pass. What is
// real: the worker, chrome.storage, executeScript, the toast, the content
// script's button, and the player page. What is not: the native menu UI and
// activeTab (granted by a real menu click), so on non-YouTube pages the page
// scripting step is skipped by Chrome and the entry falls back to host + URL.

const YT_ID = "e2eFixture1"; // 11 chars, the id youtube-watch.html serves
const YOUTUBE_URL = `https://www.youtube.com/watch?v=${YT_ID}`;
const MEDIA_PAGE = "https://media.example.test/lesson";
const MEDIA_SRC = "https://media.example.test/clip.mp4";
const CLIP = path.join(DIST, "clips/demo-sintel-trailer.mp4");

// Context-level, so the player page (a different page) can fetch the clip too.
async function routeMedia(page: Page) {
  const context = page.context();
  await context.route(MEDIA_SRC, (route) =>
    route.fulfill({ contentType: "video/mp4", body: fs.readFileSync(CLIP) }),
  );
  await page.route(MEDIA_PAGE, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Lesson 1</title><video src="${MEDIA_SRC}" controls></video>`,
    }),
  );
}

const tabFor = (worker: Worker, pattern: string) =>
  worker.evaluate(async (p) => {
    const [tab] = await chrome.tabs.query({ url: p });
    return { id: tab.id, url: tab.url };
  }, pattern);

// Pages outside host_permissions are invisible to tabs.query({ url }); the
// page just opened is the active tab.
const activeTab = (worker: Worker, url: string) =>
  worker.evaluate(async (u) => {
    const [tab] = await chrome.tabs.query({ active: true });
    return { id: tab.id, url: u };
  }, url);

const click = (worker: Worker, info: Record<string, unknown>, tab: unknown) =>
  worker.evaluate(([i, t]) => (globalThis as any).handleAddMenuClick(i, t), [info, tab]);

test("the single menu item registers in Chrome without errors", async ({ serviceWorker }) => {
  const error = await serviceWorker.evaluate(
    () => new Promise((done) => (globalThis as any).registerContextMenus(done)),
  );
  expect(error).toBeNull();
  // Re-running (an update or reload does) must not collide with existing ids.
  expect(
    await serviceWorker.evaluate(() => new Promise((done) => (globalThis as any).registerContextMenus(done))),
  ).toBeNull();
});

test("adding a YouTube link updates the page's button, and the button still toggles it", async ({
  context,
  serviceWorker,
}) => {
  const page = await context.newPage();
  const errors = trackErrors(page);
  await routeYouTube(page);
  await page.goto(YOUTUBE_URL);
  const btn = page.locator(".nlvp-save-btn.nlvp-youtube");
  await expect(btn).toHaveText("My List");

  const tab = await tabFor(serviceWorker, "https://www.youtube.com/*");
  await click(
    serviceWorker,
    { menuItemId: "add-to-my-list", linkUrl: `https://www.youtube.com/watch?v=${YT_ID}&pp=x` },
    tab,
  );

  expect(await readWatchList(serviceWorker)).toHaveLength(1);
  expect((await readWatchList(serviceWorker))[0]).toMatchObject({
    id: `yt:${YT_ID}`,
    platform: "youtube",
    youtubeId: YT_ID,
  });
  // The page's own button follows storage, and a toast confirms the save.
  await expect(btn).toHaveText("In My List");
  await expect(page.locator("#nlvp-ctx-toast")).toContainText("Saved to My List");

  // Saving it again from the menu does not remove it.
  await click(
    serviceWorker,
    { menuItemId: "add-to-my-list", linkUrl: `https://youtu.be/${YT_ID}` },
    tab,
  );
  await expect(page.locator("#nlvp-ctx-toast")).toHaveText("Already in My List.");
  expect(await readWatchList(serviceWorker)).toHaveLength(1);

  // The button removes it, as before.
  await btn.click();
  await expect(btn).toHaveText("My List");
  expect(await readWatchList(serviceWorker)).toEqual([]);

  expect(errors).toEqual([]);
});

test("a saved web video and a saved YouTube link show up in My List and the web one plays", async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const media = await context.newPage();
  await routeMedia(media);
  await media.goto(MEDIA_PAGE);
  const mediaTab = await activeTab(serviceWorker, MEDIA_PAGE);
  await click(
    serviceWorker,
    { menuItemId: "add-to-my-list", srcUrl: MEDIA_SRC, pageUrl: MEDIA_PAGE, frameId: 0 },
    mediaTab,
  );
  await click(
    serviceWorker,
    { menuItemId: "add-to-my-list", linkUrl: `https://www.youtube.com/watch?v=${YT_ID}` },
    mediaTab,
  );

  const list = await readWatchList(serviceWorker);
  expect(list.map((i) => i.id)).toEqual([`yt:${YT_ID}`, `web:${MEDIA_SRC}`]);
  expect(list[1]).toMatchObject({
    platform: "web",
    mp4: MEDIA_SRC,
    sourceUrl: MEDIA_PAGE,
    author: "media.example.test",
  });

  // A blob: video is refused and leaves the list alone.
  await click(
    serviceWorker,
    { menuItemId: "add-to-my-list", srcUrl: "blob:https://media.example.test/x", pageUrl: MEDIA_PAGE },
    mediaTab,
  );
  expect(await readWatchList(serviceWorker)).toHaveLength(2);

  const page = await context.newPage();
  const errors = trackErrors(page);
  // Skip the intro roll so the <video> holds the saved file itself.
  await page.addInitScript(() =>
    localStorage.setItem("streamline_include_branding_clips", "false"),
  );
  await page.goto(playerUrl(extensionId));
  await page.getByRole("button", { name: /The Curator/ }).click();

  // Both platforms are listed, filterable, and labelled.
  await expect(page.locator(".wl-card")).toHaveCount(2);
  const webCard = page.locator(".wl-card").filter({ hasText: "media.example.test" });
  await expect(webCard.locator(".wl-card-badge")).toHaveText("Web");
  await expect(page.getByRole("button", { name: "Web", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "YouTube", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Web", exact: true }).click();
  await expect(page.locator(".wl-card")).toHaveCount(1);
  await page.getByRole("button", { name: "My List", exact: true }).click();
  await expect(page.locator(".wl-card")).toHaveCount(2);

  // Playing it uses the saved file URL, like any other saved video.
  const h264 = await page.evaluate(() =>
    document.createElement("video").canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"'),
  );
  await webCard.locator(".wl-card-media").click();
  const video = page.locator("video.player-video");
  await expect(video).toHaveAttribute("src", MEDIA_SRC);
  await expect(page.locator(".error-container")).toHaveCount(0);
  if (h264) {
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test("removing a web video from My List clears it from storage", async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const media = await context.newPage();
  await routeMedia(media);
  await media.goto(MEDIA_PAGE);
  await click(
    serviceWorker,
    { menuItemId: "add-to-my-list", srcUrl: MEDIA_SRC, pageUrl: MEDIA_PAGE, frameId: 0 },
    await activeTab(serviceWorker, MEDIA_PAGE),
  );
  const page = await context.newPage();
  await page.goto(playerUrl(extensionId));
  await page.getByRole("button", { name: /The Curator/ }).click();
  await page
    .locator(".wl-card")
    .getByRole("button", { name: "Remove from My List" })
    .click({ force: true });
  await expect.poll(() => readWatchList(serviceWorker)).toEqual([]);
});

test("the item's URL patterns can be narrowed and widened per tab without errors", async ({
  serviceWorker,
}) => {
  const outcome = await serviceWorker.evaluate(
    () =>
      new Promise<(string | null)[]>((done) => {
        const results: (string | null)[] = [];
        const g = globalThis as any;
        g.registerContextMenus(() => {
          const set = (targetUrlPatterns: string[]) =>
            new Promise<void>((next) =>
              chrome.contextMenus.update("add-to-my-list", { targetUrlPatterns }, () => {
                results.push(chrome.runtime.lastError?.message ?? null);
                next();
              }),
            );
          set(g.YOUTUBE_LINK_PATTERNS)
            .then(() => set(g.ANY_WEB_URL_PATTERNS))
            .then(() => done(results));
        });
      }),
  );
  expect(outcome).toEqual([null, null]);
});

test("exactly one menu item is registered, so Chrome has nothing to nest", async ({
  serviceWorker,
}) => {
  // The menu API can't list items, but asking to create a second item with the
  // same id fails exactly when one exists, and a different id succeeds.
  const [dup, other] = await serviceWorker.evaluate(
    () =>
      new Promise<(string | null)[]>((done) => {
        const g = globalThis as any;
        g.registerContextMenus(() => {
          const create = (id: string) =>
            new Promise<string | null>((next) =>
              chrome.contextMenus.create({ id, title: "probe", contexts: ["page"] }, () =>
                next(chrome.runtime.lastError?.message ?? null),
              ),
            );
          create("add-to-my-list").then((d) =>
            create("probe-only").then((o) => {
              chrome.contextMenus.remove("probe-only", () => done([d, o]));
            }),
          );
        });
      }),
  );
  expect(dup).toMatch(/duplicate id/i);
  expect(other).toBeNull();
  // Ids from older builds must be gone after registration.
  for (const old of ["play-with-streamline", "save-youtube-link", "save-video"]) {
    const err = await serviceWorker.evaluate(
      (id) =>
        new Promise<string | null>((next) =>
          chrome.contextMenus.remove(id, () => next(chrome.runtime.lastError?.message ?? null)),
        ),
      old,
    );
    expect(err, old).toMatch(/cannot find menu item/i);
  }
});

test("clicking the toolbar icon pauses the page's playing video and opens the player", async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const page = await context.newPage();
  await routeYouTube(page);
  // Registered after routeYouTube, so it wins for this one path.
  await page.route("https://www.youtube.com/e2e-clip.mp4", (route) =>
    route.fulfill({ contentType: "video/mp4", body: fs.readFileSync(CLIP) }),
  );
  await page.goto(YOUTUBE_URL);

  const h264 = await page.evaluate(() =>
    document.createElement("video").canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"'),
  );
  test.skip(h264 === "", "This Chromium build cannot decode H.264, so no video can be made to play.");

  // A video that is really playing on the page, like the one on a YouTube watch page.
  await page.evaluate(async () => {
    const v = document.querySelector("video")!;
    v.muted = true;
    v.src = "/e2e-clip.mp4";
    await v.play();
  });
  const paused = () => page.evaluate(() => document.querySelector("video")!.paused);
  await expect.poll(() => page.evaluate(() => document.querySelector("video")!.currentTime)).toBeGreaterThan(0.2);
  expect(await paused()).toBe(false);

  // What Chrome runs when the icon is clicked, with the tab Chrome would pass.
  const tab = await tabFor(serviceWorker, "https://www.youtube.com/*");
  const opened = context.waitForEvent("page");
  await serviceWorker.evaluate((t) => (globalThis as any).handleIconClick(t), tab);

  await expect.poll(paused).toBe(true);
  expect(new URL((await opened).url()).host).toBe(extensionId);
  // Nothing was saved by clicking the icon.
  expect(await readWatchList(serviceWorker)).toEqual([]);
});
