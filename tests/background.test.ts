// Loads public/background.js (the MV3 service worker) in a sandbox with a
// fake `chrome` API. A throw at load time would kill the whole extension, so
// this is the cheapest guard we have against shipping a broken worker.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

type Listener = (...args: any[]) => any;

function loadBackground(fetchImpl: (url: string) => Promise<unknown> = async () => ({
  ok: false,
  status: 404,
})) {
  const store: Record<string, unknown> = {};
  const listeners: Record<string, Listener[]> = {};
  const sessionRules: any[] = [];
  const menus: any[] = [];
  const scriptCalls: any[] = [];
  const tabsCreated: any[] = [];
  const menuUpdates: any[] = [];
  const tabsById: Record<number, any> = {};
  let activeTabId = 0;
  let scriptResult: unknown = [{ result: { title: "A page", poster: null, durationMs: null } }];
  const event = (name: string) => ({
    addListener: (fn: Listener) => (listeners[name] ||= []).push(fn),
  });

  const chrome = {
    runtime: {
      id: "abcdefghijklmnop",
      onInstalled: event("onInstalled"),
      onStartup: event("onStartup"),
      onMessage: event("onMessage"),
      getURL: (p: string) => `chrome-extension://test/${p}`,
      lastError: undefined,
    },
    action: { onClicked: event("action.onClicked") },
    contextMenus: {
      // Async, and strict about duplicate ids, like Chrome: a synchronous fake
      // could never show two registrations overlapping.
      removeAll: (cb: () => void) => {
        setTimeout(() => {
          menus.splice(0);
          cb();
        }, 0);
      },
      create: (props: any, cb?: () => void) => {
        setTimeout(() => {
          if (menus.some((m) => m.id === props.id)) {
            chrome.runtime.lastError = {
              message: `Cannot create item with duplicate id ${props.id}`,
            } as any;
          } else {
            menus.push(props);
          }
          cb?.();
          chrome.runtime.lastError = undefined;
        }, 0);
      },
      update: (id: string, props: any, cb?: () => void) => {
        menuUpdates.push({ id, ...props });
        cb?.();
      },
      onClicked: event("contextMenus.onClicked"),
    },
    scripting: {
      // Like Chrome: with a callback, a refusal arrives as lastError; without
      // one, the returned promise rejects.
      executeScript: (opts: any, cb?: (r: unknown) => void) => {
        scriptCalls.push(opts);
        if (cb) {
          if (scriptResult instanceof Error) {
            chrome.runtime.lastError = { message: scriptResult.message } as any;
            cb(undefined);
            chrome.runtime.lastError = undefined;
          } else {
            cb(scriptResult);
          }
          return undefined;
        }
        return scriptResult instanceof Error
          ? Promise.reject(scriptResult)
          : Promise.resolve(scriptResult);
      },
    },
    tabs: {
      create: (opts: any) => void tabsCreated.push(opts),
      get: (id: number, cb: (tab: any) => void) => cb(tabsById[id]),
      query: (_q: unknown, cb: (tabs: any[]) => void) => cb([tabsById[activeTabId]].filter(Boolean)),
      onActivated: event("tabs.onActivated"),
      onUpdated: event("tabs.onUpdated"),
    },
    windows: { onFocusChanged: event("windows.onFocusChanged") },
    declarativeNetRequest: {
      updateSessionRules: async ({ addRules }: { addRules: any[] }) => {
        sessionRules.splice(0, sessionRules.length, ...addRules);
      },
    },
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store[key] }),
        set: async (obj: Record<string, unknown>) => Object.assign(store, obj),
      },
    },
  };

  const context = vm.createContext({
    chrome,
    console,
    URL,
    fetch: fetchImpl,
  });
  vm.runInContext(readFileSync("public/background.js", "utf8"), context);

  const sendMessage = (message: unknown) =>
    new Promise((resolve) => {
      const keepOpen = listeners.onMessage[0](message, {}, resolve);
      expect(keepOpen).toBe(true);
    });

  const clickMenu = async (info: Record<string, unknown>, tab = { id: 7, url: "https://example.com/" }) => {
    listeners["contextMenus.onClicked"][0](info, tab);
    // The save runs async; wait for the toast, which is its last step.
    const before = scriptCalls.filter((c) => c.func?.name === "showPageToast").length;
    for (let i = 0; i < 50; i++) {
      if (scriptCalls.filter((c) => c.func?.name === "showPageToast").length > before) break;
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  const toasts = () =>
    scriptCalls.filter((c) => c.func?.name === "showPageToast").map((c) => c.args[0] as string);

  return {
    context,
    listeners,
    store,
    sessionRules,
    sendMessage,
    menus,
    scriptCalls,
    tabsCreated,
    menuUpdates,
    tabsById,
    setActiveTab: (id: number) => (activeTabId = id),
    clickMenu,
    toasts,
    setScriptResult: (r: unknown) => (scriptResult = r),
  };
}

describe("background.js", () => {
  let bg: ReturnType<typeof loadBackground>;
  beforeEach(() => {
    bg = loadBackground();
  });

  it("registers its listeners", () => {
    for (const name of [
      "onInstalled",
      "onMessage",
      "action.onClicked",
      "contextMenus.onClicked",
    ]) {
      expect(bg.listeners[name], name).toHaveLength(1);
    }
  });

  it("re-registers the menus at browser start as well as install", async () => {
    expect(bg.listeners.onStartup).toHaveLength(1);
    bg.menus.push({ id: "stale-item-from-an-older-build" });
    bg.listeners.onStartup[0]();
    await new Promise((r) => setTimeout(r, 30));
    expect(bg.menus.map((m) => m.id)).toEqual(["add-to-my-list"]);
  });

  it("identifies YouTube embeds from extension pages only", () => {
    expect(bg.sessionRules).toHaveLength(1);
    const [rule] = bg.sessionRules;
    expect(rule.condition.initiatorDomains).toEqual(["abcdefghijklmnop"]);
    expect(rule.condition.resourceTypes).toEqual(["sub_frame"]);
    expect(rule.action.requestHeaders[0]).toMatchObject({
      header: "referer",
      value: "https://abcdefghijklmnop.chromiumapp.org/",
    });
  });

  it("picks the highest-bitrate MP4", () => {
    const url = bg.context.pickBestMp4([
      { url: "a.m3u8", content_type: "application/x-mpegURL" },
      { url: "low.mp4", content_type: "video/mp4", bitrate: 100 },
      { url: "high.mp4", content_type: "video/mp4", bitrate: 900 },
    ]);
    expect(url).toBe("high.mp4");
  });

  it("recognises x.com and twitter.com URLs only", () => {
    expect(bg.context.isXUrl("https://x.com/a/status/1")).toBe(true);
    expect(bg.context.isXUrl("https://mobile.twitter.com/a")).toBe(true);
    expect(bg.context.isXUrl("https://notx.com/a")).toBe(false);
    expect(bg.context.isXUrl("not a url")).toBe(false);
  });

  it("toggles an item in and out of the watch list", async () => {
    const item = { id: "42", author: "a", mp4: "https://video.twimg.com/v.mp4" };

    expect(await bg.sendMessage({ type: "nlvp:toggle", item })).toEqual({
      saved: true,
    });
    const saved = bg.store.watchlist as any[];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: "42", watchedAt: null });

    expect(await bg.sendMessage({ type: "nlvp:toggle", item })).toEqual({
      saved: false,
    });
    expect(bg.store.watchlist).toEqual([]);
  });
});

describe("background.js resolvers", () => {
  it("treats YouTube items as playable without resolving", async () => {
    const fetched: string[] = [];
    const bg = loadBackground(async (url) => {
      fetched.push(url);
      return { ok: false, status: 500 };
    });
    // Title and channel given, so nothing is looked up for the details either.
    const item = { id: "yt:abc", platform: "youtube", youtubeId: "abc", title: "T", author: "A" };
    expect(bg.context.isPlayable(item)).toBe(true);
    await bg.sendMessage({ type: "nlvp:toggle", item });
    expect(fetched).toEqual([]);
  });

  it("reports X items it can't find a file for", async () => {
    const bg = loadBackground();
    const resolved = await bg.context.resolveItem({ id: "123" });
    expect(resolved.resolveError).toMatch(/Couldn't find/);
  });

  describe("right-click menus", () => {
    let bg: ReturnType<typeof loadBackground>;
    beforeEach(() => {
      bg = loadBackground();
    });
    const oembed = async () => ({
      ok: true,
      json: async () => ({ title: "Thumbnail Title", author_name: "Some Channel" }),
    });
    const YT = "dQw4w9WgXcQ";

    it("registers exactly one menu item, so Chrome never nests it", async () => {
      const error = await new Promise((resolve) => bg.context.registerContextMenus(resolve));
      expect(error).toBeNull();
      expect(bg.menus).toHaveLength(1);
      expect(bg.menus[0]).toMatchObject({
        id: "add-to-my-list",
        title: "Add to My List",
        contexts: ["link", "video"],
        targetUrlPatterns: ["http://*/*", "https://*/*"],
      });
    });

    it("overlapping registrations (install and startup together) don't collide", async () => {
      const errors = await Promise.all([
        new Promise((resolve) => bg.context.registerContextMenus(resolve)),
        new Promise((resolve) => bg.context.registerContextMenus(resolve)),
        new Promise((resolve) => bg.context.registerContextMenus(resolve)),
      ]);
      expect(errors).toEqual([null, null, null]);
      expect(bg.menus).toHaveLength(1);
    });

    it("re-registering, or registering over an older build's menus, leaves just that one", async () => {
      bg.menus.push({ id: "play-with-streamline" }, { id: "save-video" });
      await new Promise((resolve) => bg.context.registerContextMenus(resolve));
      await new Promise((resolve) => bg.context.registerContextMenus(resolve));
      expect(bg.menus.map((m) => m.id)).toEqual(["add-to-my-list"]);
    });

    it("reads YouTube ids from watch, shorts and youtu.be links only", () => {
      const id = bg.context.youtubeIdFromUrl;
      expect(id(`https://www.youtube.com/watch?v=${YT}&pp=abc`)).toBe(YT);
      expect(id(`https://m.youtube.com/watch?v=${YT}`)).toBe(YT);
      expect(id(`https://www.youtube.com/shorts/${YT}`)).toBe(YT);
      expect(id(`https://youtu.be/${YT}?t=5`)).toBe(YT);
      expect(id("https://www.youtube.com/@channel")).toBeNull();
      expect(id("https://www.youtube.com/playlist?list=PL123")).toBeNull();
      expect(id("https://www.youtube.com/watch?v=short")).toBeNull();
      expect(id("https://evil.example/watch?v=" + YT)).toBeNull();
      expect(id("https://notyoutube.com/watch?v=" + YT)).toBeNull();
      expect(id("not a url")).toBeNull();
    });

    it("saves a YouTube link in the same shape as the My List button", async () => {
      bg = loadBackground(oembed);
      await bg.clickMenu({
        menuItemId: "add-to-my-list",
        linkUrl: `https://www.youtube.com/watch?v=${YT}&pp=x`,
      });
      expect(bg.store.watchlist).toHaveLength(1);
      expect((bg.store.watchlist as any[])[0]).toMatchObject({
        id: `yt:${YT}`,
        platform: "youtube",
        youtubeId: YT,
        sourceUrl: `https://www.youtube.com/watch?v=${YT}`,
        title: "Thumbnail Title",
        author: "Some Channel",
        poster: `https://i.ytimg.com/vi/${YT}/hqdefault.jpg`,
        watchedAt: null,
      });
      expect(bg.toasts()).toEqual(["Saved to My List. Click the extension icon to watch."]);
    });

    it("never removes: saving a video that is already in My List says so", async () => {
      bg = loadBackground(oembed);
      const link = { menuItemId: "add-to-my-list", linkUrl: `https://youtu.be/${YT}` };
      await bg.clickMenu(link);
      await bg.clickMenu(link);
      expect(bg.store.watchlist).toHaveLength(1);
      expect(bg.toasts()[1]).toBe("Already in My List.");
    });

    it("saves a YouTube link even when oEmbed can't describe it", async () => {
      await bg.clickMenu({
        menuItemId: "add-to-my-list",
        linkUrl: `https://www.youtube.com/watch?v=${YT}`,
      });
      expect((bg.store.watchlist as any[])[0]).toMatchObject({
        id: `yt:${YT}`,
        title: null,
        author: "",
      });
    });

    it("refuses a link that isn't a YouTube video", async () => {
      await bg.clickMenu({
        menuItemId: "add-to-my-list",
        linkUrl: "https://www.youtube.com/@channel",
      });
      expect(bg.store.watchlist).toBeUndefined();
      expect(bg.toasts()).toEqual(["That link isn't a YouTube video."]);
    });

    it("saves a plain video as a 'web' entry that plays through mp4", async () => {
      bg.setScriptResult([
        { result: { title: "Lecture 4", poster: "https://cdn.test/p.jpg", durationMs: 90000 } },
      ]);
      await bg.clickMenu(
        {
          menuItemId: "add-to-my-list",
          srcUrl: "https://cdn.test/lecture4.mp4",
          pageUrl: "https://www.school.test/course",
          frameId: 0,
        },
        { id: 7, url: "https://www.school.test/course" },
      );
      expect((bg.store.watchlist as any[])[0]).toMatchObject({
        id: "web:https://cdn.test/lecture4.mp4",
        platform: "web",
        mp4: "https://cdn.test/lecture4.mp4",
        sourceUrl: "https://www.school.test/course",
        title: "Lecture 4",
        author: "school.test",
        poster: "https://cdn.test/p.jpg",
        durationMs: 90000,
      });
    });

    it("still saves a video when the page can't be scripted", async () => {
      bg.setScriptResult(new Error("Cannot access contents of the page"));
      await bg.clickMenu({
        menuItemId: "add-to-my-list",
        srcUrl: "https://cdn.test/a.mp4",
        pageUrl: "https://site.test/x",
      });
      expect((bg.store.watchlist as any[])[0]).toMatchObject({
        platform: "web",
        mp4: "https://cdn.test/a.mp4",
        title: null,
      });
    });

    it("does not save a blob: video, which could never play later", async () => {
      await bg.clickMenu({
        menuItemId: "add-to-my-list",
        srcUrl: "blob:https://site.test/1234",
        pageUrl: "https://site.test/watch",
      });
      expect(bg.store.watchlist).toBeUndefined();
      expect(bg.toasts()[0]).toMatch(/can't be saved/);
    });

    it("on a YouTube watch page, saves the video from the page URL", async () => {
      bg = loadBackground(oembed);
      await bg.clickMenu(
        {
          menuItemId: "add-to-my-list",
          srcUrl: "blob:https://www.youtube.com/abc",
          pageUrl: `https://www.youtube.com/watch?v=${YT}`,
        },
        { id: 7, url: `https://www.youtube.com/watch?v=${YT}` },
      );
      expect((bg.store.watchlist as any[])[0]).toMatchObject({ id: `yt:${YT}` });
    });

    it("on X, points to the My List button and saves nothing", async () => {
      await bg.clickMenu(
        {
          menuItemId: "add-to-my-list",
          srcUrl: "blob:https://x.com/abc",
          pageUrl: "https://x.com/u/status/1",
        },
        { id: 7, url: "https://x.com/u/status/1" },
      );
      expect(bg.store.watchlist).toBeUndefined();
      expect(bg.toasts()[0]).toMatch(/My List button/);
    });

    it("the toolbar icon on a YouTube video opens that video in the player, from the same second, and never saves it", async () => {
      bg.setScriptResult([{ result: { currentTime: 83.7, title: "A talk" } }]);
      bg.listeners["action.onClicked"][0]({ id: 3, url: `https://www.youtube.com/watch?v=${YT}&list=PL1` });
      await new Promise((r) => setTimeout(r, 10));
      const read = bg.scriptCalls.find((c) => c.func?.name === "pauseYouTubeAndReadPlayback");
      expect(read.target).toEqual({ tabId: 3 });
      expect(bg.tabsCreated).toHaveLength(1);
      const params = new URL(bg.tabsCreated[0].url).searchParams;
      expect(params.get("yt")).toBe(YT);
      expect(params.get("t")).toBe("83");
      expect(params.get("title")).toBe("A talk");
      expect(params.get("mode")).toBe("netflix");
      expect(bg.store.watchlist).toBeUndefined();
    });

    it("the toolbar icon on a YouTube Short opens it in the player too", async () => {
      bg.setScriptResult([{ result: { currentTime: 0, title: null } }]);
      bg.listeners["action.onClicked"][0]({ id: 3, url: `https://www.youtube.com/shorts/${YT}` });
      await new Promise((r) => setTimeout(r, 10));
      const params = new URL(bg.tabsCreated[0].url).searchParams;
      expect(params.get("yt")).toBe(YT);
      expect(params.get("t")).toBeNull();
    });

    it("the toolbar icon still opens the YouTube video when the page refuses scripting", async () => {
      bg.setScriptResult(new Error("Cannot access contents of the page"));
      bg.listeners["action.onClicked"][0]({ id: 3, url: `https://www.youtube.com/watch?v=${YT}` });
      await new Promise((r) => setTimeout(r, 10));
      expect(bg.tabsCreated).toHaveLength(1);
      expect(new URL(bg.tabsCreated[0].url).searchParams.get("yt")).toBe(YT);
    });

    it("the toolbar icon opens the player home on YouTube pages that aren't a video", () => {
      bg.setScriptResult([{ result: null }]);
      bg.listeners["action.onClicked"][0]({ id: 3, url: "https://www.youtube.com/" });
      const finds = bg.scriptCalls.filter((c) => c.func?.name === "findFirstVideoSource");
      expect(finds).toHaveLength(1);
      expect(bg.tabsCreated).toHaveLength(1);
      expect(new URL(bg.tabsCreated[0].url).searchParams.get("yt")).toBeNull();
      expect(bg.store.watchlist).toBeUndefined();
    });

    it("the toolbar icon pauses the tab's playing video, in every frame, before the player opens", () => {
      bg.listeners["action.onClicked"][0]({ id: 3, url: "https://example.com/video-page" });
      const pause = bg.scriptCalls.find((c) => c.func?.name === "pausePlayingVideos");
      expect(pause).toBeDefined();
      expect(pause.target).toEqual({ tabId: 3, allFrames: true });
      // Pausing is first, so the page is quiet by the time the player appears.
      expect(bg.scriptCalls[0].func.name).toBe("pausePlayingVideos");
    });

    it("on YouTube, the page's player is paused and its position read before anything else", () => {
      bg.listeners["action.onClicked"][0]({ id: 3, url: `https://www.youtube.com/watch?v=${YT}` });
      expect(bg.scriptCalls[0].func.name).toBe("pauseYouTubeAndReadPlayback");
      const all = bg.scriptCalls.find((c) => c.func?.name === "pausePlayingVideos");
      expect(all.target).toEqual({ tabId: 3, allFrames: true });
    });

    it("reading YouTube playback pauses the video, cleans the title and ignores ads", () => {
      const run = (adShowing: boolean) => {
        const calls: string[] = [];
        const video = { paused: false, ended: false, currentTime: 42.5, pause: () => calls.push("paused") };
        const player = { classList: { contains: () => adShowing }, querySelector: () => video };
        const doc = {
          title: "(3) A talk - YouTube",
          querySelector: (sel: string) => (sel === "#movie_player" ? player : null),
          querySelectorAll: () => [video],
        };
        const result = vm.runInNewContext(
          `(${bg.context.pauseYouTubeAndReadPlayback.toString()})()`,
          { document: doc, location: { pathname: "/watch" } },
        );
        return { result, calls };
      };
      const normal = run(false);
      expect(normal.calls).toEqual(["paused"]);
      expect(normal.result).toEqual({ currentTime: 42.5, title: "A talk" });
      expect(run(true).result.currentTime).toBe(0);
    });

    it("still opens the player when the page refuses scripting", async () => {
      bg.setScriptResult(new Error("Cannot access a chrome:// URL"));
      expect(() =>
        bg.listeners["action.onClicked"][0]({ id: 4, url: "chrome://extensions" }),
      ).not.toThrow();
      await new Promise((r) => setTimeout(r, 10));
      // The pause was refused and swallowed; the player still opens (home).
      expect(bg.tabsCreated).toHaveLength(1);
      expect(new URL(bg.tabsCreated[0].url).searchParams.get("src")).toBeNull();
    });

    it("pausing leaves a paused or finished video alone and pauses a playing one", () => {
      const calls: string[] = [];
      const video = (paused: boolean, ended: boolean) => ({
        paused,
        ended,
        pause: () => calls.push("paused"),
      });
      const doc = { querySelectorAll: () => [video(false, false), video(true, false), video(false, true)] };
      // Run the injected function where a `document` exists, as the page would.
      vm.runInNewContext(`(${bg.context.pausePlayingVideos.toString()})()`, { document: doc });
      expect(calls).toEqual(["paused"]);
    });

    const YT_ONLY = [
      "https://www.youtube.com/watch*",
      "https://m.youtube.com/watch*",
      "https://www.youtube.com/shorts/*",
      "https://youtu.be/*",
    ];
    const ANY = ["http://*/*", "https://*/*"];
    // The patterns the item ends up with after activating a tab.
    const patternsAfter = (id: number, url: string | undefined) => {
      bg.tabsById[id] = { id, active: true, url };
      bg.menuUpdates.splice(0);
      bg.listeners["tabs.onActivated"][0]({ tabId: id });
      return bg.menuUpdates.at(-1);
    };

    it("on YouTube the item is offered only on links to YouTube videos", () => {
      expect(patternsAfter(1, `https://www.youtube.com/watch?v=${YT}`)).toEqual({
        id: "add-to-my-list",
        targetUrlPatterns: YT_ONLY,
      });
      expect(patternsAfter(1, "https://youtu.be/" + YT)?.targetUrlPatterns).toEqual(YT_ONLY);
    });

    it("on X it is also limited to YouTube links", () => {
      expect(patternsAfter(3, "https://x.com/u/status/1")?.targetUrlPatterns).toEqual(YT_ONLY);
    });

    it("on other sites it is offered on any link or video", () => {
      patternsAfter(1, "https://www.youtube.com/");
      expect(patternsAfter(2, "https://site.test/")?.targetUrlPatterns).toEqual(ANY);
    });

    it("when the tab's address is unknown, it stays offered", () => {
      expect(patternsAfter(4, undefined)?.targetUrlPatterns).toEqual(ANY);
    });

    it("re-checks when the tab navigates or the window gains focus", () => {
      bg.menuUpdates.splice(0);
      bg.listeners["tabs.onUpdated"][0](5, { url: "https://www.youtube.com/" }, { id: 5, active: true, url: "https://www.youtube.com/" });
      expect(bg.menuUpdates.at(-1)?.targetUrlPatterns).toEqual(YT_ONLY);
      bg.menuUpdates.splice(0);
      bg.listeners["tabs.onUpdated"][0](6, { url: "https://site.test/" }, { id: 6, active: false, url: "https://site.test/" });
      expect(bg.menuUpdates).toEqual([]); // a background tab doesn't change the menu
      bg.tabsById[8] = { id: 8, active: true, url: "https://site.test/" };
      bg.setActiveTab(8);
      bg.listeners["windows.onFocusChanged"][0](1);
      expect(bg.menuUpdates.at(-1)?.targetUrlPatterns).toEqual(ANY);
    });

    it("applies the active tab's patterns as soon as the menu is registered", async () => {
      bg.tabsById[9] = { id: 9, active: true, url: `https://www.youtube.com/watch?v=${YT}` };
      bg.setActiveTab(9);
      await new Promise((resolve) => bg.context.registerContextMenus(resolve));
      expect(bg.menuUpdates.at(-1)).toEqual({ id: "add-to-my-list", targetUrlPatterns: YT_ONLY });
    });

    it("says so when a link that isn't a YouTube video gets through", async () => {
      await bg.clickMenu({ menuItemId: "add-to-my-list", linkUrl: "https://blog.test/post" });
      expect(bg.store.watchlist).toBeUndefined();
      expect(bg.toasts()).toEqual(["That link isn't a YouTube video."]);
    });

    it("warns when a saved video's link is pre-signed and will expire", async () => {
      const signed =
        "https://bucket.r2.cloudflarestorage.com/v/720p.mp4?X-Amz-Expires=7200&X-Amz-Signature=abc";
      await bg.clickMenu({ menuItemId: "add-to-my-list", srcUrl: signed, pageUrl: "https://site.test/p" });
      expect(bg.store.watchlist).toHaveLength(1);
      expect(bg.toasts()[0]).toMatch(/expires in about 2 hours/);
      expect(bg.context.signedUrlLifetime("https://cdn.test/a.mp4")).toBeNull();
      const inAnHour = Math.floor(Date.now() / 1000) + 3600;
      const life = bg.context.signedUrlLifetime(`https://cdn.test/a.mp4?Expires=${inAnHour}&Signature=x`);
      expect(life).toBeGreaterThan(3590);
      expect(life).toBeLessThanOrEqual(3600);
      expect(bg.context.signedUrlLifetime("https://cdn.test/a.mp4?Expires=1&Signature=x")).toBeNull();
    });

    it("saves the video around a YouTube thumbnail's hover preview from its link", async () => {
      bg = loadBackground(oembed);
      await bg.clickMenu({
        menuItemId: "add-to-my-list",
        srcUrl: "blob:https://www.youtube.com/preview",
        linkUrl: `https://www.youtube.com/watch?v=${YT}`,
        pageUrl: "https://www.youtube.com/",
      });
      expect((bg.store.watchlist as any[])[0]).toMatchObject({ id: `yt:${YT}` });
    });

    it("leaves the My List toggle working on a video added from the menu", async () => {
      bg = loadBackground(oembed);
      await bg.clickMenu({ menuItemId: "add-to-my-list", linkUrl: `https://youtu.be/${YT}` });
      const res: any = await bg.sendMessage({
        type: "nlvp:toggle",
        item: { id: `yt:${YT}`, platform: "youtube", youtubeId: YT, author: "" },
      });
      expect(res).toEqual({ saved: false });
      expect(bg.store.watchlist).toEqual([]);
    });

    it("fills in the title and channel of a video saved from YouTube's three-dot menu without them", async () => {
      bg = loadBackground(oembed);
      const res: any = await bg.sendMessage({
        type: "nlvp:toggle",
        item: { id: `yt:${YT}`, platform: "youtube", youtubeId: YT, title: null, author: "" },
      });
      expect(res).toEqual({ saved: true });
      await new Promise((r) => setTimeout(r, 10));
      expect((bg.store.watchlist as any[])[0]).toMatchObject({
        id: `yt:${YT}`,
        title: "Thumbnail Title",
        author: "Some Channel",
        authorName: "Some Channel",
      });
    });

    it("keeps the title and channel the menu already read", async () => {
      bg = loadBackground(oembed);
      await bg.sendMessage({
        type: "nlvp:toggle",
        item: { id: `yt:${YT}`, platform: "youtube", youtubeId: YT, title: "From the tile", author: "Tile Channel", authorName: "Tile Channel" },
      });
      await new Promise((r) => setTimeout(r, 10));
      expect((bg.store.watchlist as any[])[0]).toMatchObject({ title: "From the tile", author: "Tile Channel" });
    });
  });
});
