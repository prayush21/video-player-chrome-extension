// This function will be injected into the page to find a video source
function findFirstVideoSource() {
  // Skip blob: sources (X, YouTube, etc. stream through MediaSource); a blob URL
  // can't be opened from another page, so the player would just show an error.
  for (const video of document.querySelectorAll("video")) {
    const src = video.currentSrc || video.src;
    if (src && !src.startsWith("blob:")) {
      return new URL(src, document.baseURI).href;
    }
  }
  return null;
}

// One menu item, on purpose: Chrome puts an extension's items in a submenu as
// soon as it has registered more than one (hidden ones count), and a single
// item shows flat with the extension's icon. Playing a video is the toolbar
// icon's job.
const MENU_ADD = "add-to-my-list";

// Links that open a YouTube video.
const YOUTUBE_LINK_PATTERNS = [
  "https://www.youtube.com/watch*",
  "https://m.youtube.com/watch*",
  "https://www.youtube.com/shorts/*",
  "https://youtu.be/*",
];
const ANY_WEB_URL_PATTERNS = ["http://*/*", "https://*/*"];

const CONTEXT_MENUS = [
  {
    id: MENU_ADD,
    title: "Add to My List",
    contexts: ["link", "video"],
    targetUrlPatterns: ANY_WEB_URL_PATTERNS,
  },
];

// removeAll first: an update or reload re-runs this, and create() throws on an
// id that already exists. `done` gets the first error message, or null.
// Runs are queued one at a time: onInstalled and onStartup can both fire after
// a browser update, and two overlapping removeAll + create runs collide on the id.
let menuRegistration = Promise.resolve();
function registerContextMenus(done) {
  menuRegistration = menuRegistration.then(
    () =>
      new Promise((resolve) => {
        chrome.contextMenus.removeAll(() => {
          let error = null;
          let pending = CONTEXT_MENUS.length;
          for (const props of CONTEXT_MENUS) {
            chrome.contextMenus.create(props, () => {
              const message =
                chrome.runtime.lastError && chrome.runtime.lastError.message;
              if (message) {
                error = error || message;
                console.error("Context menu:", props.id, message);
              }
              if (--pending === 0) {
                syncActiveTabMenus();
                if (done) done(error);
                resolve();
              }
            });
          }
        });
      }),
  );
}

// Menus persist in the browser, so install/update re-creates them; onStartup
// does the same at every browser start, so a profile that kept menus from an
// older build can't keep showing them.
chrome.runtime.onInstalled.addListener(() => registerContextMenus());
chrome.runtime.onStartup.addListener(() => registerContextMenus());

// Helper function to open player in new tab
const openPlayerTab = (src, mode, fallbackUrl = "") => {
  const playerUrl = new URL(chrome.runtime.getURL("index.html"));
  if (src) {
    playerUrl.searchParams.set("src", src);
  }
  playerUrl.searchParams.set("mode", mode);
  if (fallbackUrl && !src && !isXUrl(fallbackUrl)) {
    playerUrl.searchParams.set("pageUrl", fallbackUrl);
  }
  chrome.tabs.create({ url: playerUrl.href });
};

// Opens the player straight into a YouTube video (?yt=), resuming where the
// page left off. Nothing is saved: My List stays the user's own choice.
const openYouTubeInPlayer = (videoId, playback) => {
  const playerUrl = new URL(chrome.runtime.getURL("index.html"));
  playerUrl.searchParams.set("mode", "netflix");
  playerUrl.searchParams.set("yt", videoId);
  const start = playback && Math.floor(playback.currentTime || 0);
  if (start > 0) playerUrl.searchParams.set("t", String(start));
  if (playback && playback.title) playerUrl.searchParams.set("title", playback.title);
  chrome.tabs.create({ url: playerUrl.href });
};

// Injected into the page: stops whatever video is playing there. Pausing, not
// closing or muting, so the page is exactly as the user left it.
function pausePlayingVideos() {
  for (const video of document.querySelectorAll("video")) {
    if (!video.paused && !video.ended) video.pause();
  }
}

// Injected into a YouTube tab: pauses its player and reads where it was, so
// the extension's player can pick up from the same second. Self-contained
// (executeScript serializes it). During an ad the <video> holds the ad, so the
// position is unknown and the player starts from the beginning.
function pauseYouTubeAndReadPlayback() {
  const shorts = location.pathname.startsWith("/shorts/");
  const player = document.querySelector(shorts ? "#shorts-player" : "#movie_player");
  const video = player && player.querySelector("video");
  for (const v of document.querySelectorAll("video")) {
    if (!v.paused && !v.ended) v.pause();
  }
  const adShowing = Boolean(player && player.classList.contains("ad-showing"));
  const title = (document.title || "")
    .replace(/^\(\d+\)\s*/, "")
    .replace(/\s*-\s*YouTube$/, "")
    .trim();
  return {
    currentTime:
      video && !adShowing && Number.isFinite(video.currentTime) ? video.currentTime : 0,
    title: title || null,
  };
}

// Handle clicks on the extension icon
function handleIconClick(tab) {
  // On a YouTube video page, play that video: pause it there and continue
  // from the same second in the player.
  const youtubeId = youtubeIdFromUrl((tab && tab.url) || "");
  if (youtubeId) {
    chrome.scripting
      .executeScript({ target: { tabId: tab.id }, func: pauseYouTubeAndReadPlayback })
      .then(
        (results) => results && results[0] && results[0].result,
        () => null,
      )
      .then((playback) => openYouTubeInPlayer(youtubeId, playback));
    // Embedded players in other frames (rare on youtube.com) are paused too.
    chrome.scripting
      .executeScript({ target: { tabId: tab.id, allFrames: true }, func: pausePlayingVideos })
      .catch(() => {});
    return;
  }

  // The player is about to open, so the page's own video must not keep playing
  // underneath it. The click grants access to this tab (activeTab). Restricted
  // pages refuse, and then there is nothing of ours to pause anyway.
  chrome.scripting
    .executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: pausePlayingVideos,
    })
    .catch(() => {});

  chrome.scripting.executeScript(
    {
      target: { tabId: tab.id },
      func: findFirstVideoSource,
    },
    (injectionResults) => {
      if (chrome.runtime.lastError) {
        console.error(chrome.runtime.lastError.message);
        openPlayerTab(null, "netflix", tab.url); // Fallback on error
        return;
      }
      const firstVideoSrc =
        injectionResults && injectionResults[0] && injectionResults[0].result;
      if (firstVideoSrc) {
        openPlayerTab(firstVideoSrc, "netflix");
      } else {
        openPlayerTab(null, "netflix", tab.url);
      }
    }
  );
}

chrome.action.onClicked.addListener(handleIconClick);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ADD) handleAddMenuClick(info, tab);
});

// ---------------------------------------------------------------------------
// YouTube embeds: YouTube requires embedding clients to identify themselves
// with an https Referer ("https://<app id>" for non-website clients) and shows
// "Error 153" without one. Extension pages send no usable Referer, so set it,
// only for embeds loaded by this extension's own pages.
// ---------------------------------------------------------------------------

const YOUTUBE_EMBED_RULE_ID = 1;

function registerYouTubeEmbedReferer() {
  if (!chrome.declarativeNetRequest) return;
  chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [YOUTUBE_EMBED_RULE_ID],
    addRules: [
      {
        id: YOUTUBE_EMBED_RULE_ID,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            {
              header: "referer",
              operation: "set",
              value: `https://${chrome.runtime.id}.chromiumapp.org/`,
            },
          ],
        },
        condition: {
          urlFilter: "||www.youtube.com/embed/",
          resourceTypes: ["sub_frame"],
          initiatorDomains: [chrome.runtime.id],
        },
      },
    ],
  });
}

// Session rules are cleared when the browser restarts; re-adding on every
// service worker start is cheap and covers install, update and restart.
registerYouTubeEmbedReferer();

// ---------------------------------------------------------------------------
// Watch List: videos saved from X and YouTube (see
// content/*.js). Stored in chrome.storage.local under "watchlist", newest first.
// ---------------------------------------------------------------------------

const WATCHLIST_KEY = "watchlist";

function isXUrl(url) {
  try {
    const host = new URL(url).hostname;
    return /(^|\.)(x|twitter)\.com$/.test(host);
  } catch {
    return false;
  }
}

async function getWatchList() {
  const result = await chrome.storage.local.get(WATCHLIST_KEY);
  // Tolerate damaged data instead of throwing; the popup upgrades entries
  // to the current shape (utils/storageMigration.ts).
  const list = result[WATCHLIST_KEY];
  if (!Array.isArray(list)) return [];
  return list.filter((i) => i && typeof i === "object" && i.id != null);
}

async function setWatchList(list) {
  await chrome.storage.local.set({ [WATCHLIST_KEY]: list });
}

function pickBestMp4(variants) {
  const mp4s = (variants || [])
    .map((v) => ({
      url: v.url || v.src,
      type: v.content_type || v.type || "",
      bitrate: v.bitrate || 0,
    }))
    .filter((v) => v.url && v.type.includes("mp4"));
  mp4s.sort((a, b) => b.bitrate - a.bitrate);
  return mp4s[0] ? mp4s[0].url : null;
}

// Same token scheme X's embed widget uses for the public syndication endpoint.
function syndicationToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

function videoFromTweetJson(tweet) {
  if (!tweet) return null;
  const media = (tweet.mediaDetails || []).find(
    (m) => m.video_info && m.video_info.variants,
  );
  if (!media) return null;
  const mp4 = pickBestMp4(media.video_info.variants);
  if (!mp4) return null;
  return {
    id: tweet.id_str,
    author: tweet.user && tweet.user.screen_name,
    authorName: tweet.user && tweet.user.name,
    text: tweet.text,
    mp4,
    poster: media.media_url_https,
    durationMs: media.video_info.duration_millis || null,
    aspectRatio: media.video_info.aspect_ratio || null,
  };
}

// Fallback for when the page script didn't see the API response for a post
// (e.g. saved before the timeline finished loading). Checks the post itself,
// then any quoted post.
async function resolveFromSyndication(id) {
  const url = `https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${syndicationToken(id)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`syndication ${res.status}`);
  const tweet = await res.json();
  return videoFromTweetJson(tweet) || videoFromTweetJson(tweet.quoted_tweet);
}

async function resolveX(item) {
  const ids = [item.id, ...(item.candidateIds || [])].filter(
    (id, i, arr) => id && arr.indexOf(id) === i,
  );
  for (const id of ids) {
    try {
      const found = await resolveFromSyndication(id);
      if (found) {
        return {
          mp4: found.mp4,
          poster: item.poster || found.poster,
          durationMs: item.durationMs || found.durationMs,
          aspectRatio: item.aspectRatio || found.aspectRatio,
          text: item.text || found.text,
        };
      }
    } catch (err) {
      console.warn("Watch List: could not resolve", id, err);
    }
  }
  return null;
}

// Per platform: fills in whatever is needed to play a saved item, or
// returns null if nothing playable was found.
const RESOLVERS = {
  x: resolveX,
};

function isPlayable(item) {
  return Boolean(item.mp4 || item.youtubeId);
}

async function resolveItem(item) {
  const resolver = RESOLVERS[item.platform || "x"];
  let found = null;
  if (resolver) {
    try {
      found = await resolver(item);
    } catch (err) {
      console.warn("Watch List: could not resolve", item.id, err);
    }
  }
  if (found) return { ...item, ...found, resolveError: null };
  return {
    ...item,
    resolveError: "Couldn't find a playable file for this post.",
  };
}

async function updateItem(id, patch) {
  const list = await getWatchList();
  const next = list.map((i) => (i.id === id ? { ...i, ...patch } : i));
  await setWatchList(next);
  return next.find((i) => i.id === id);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === "nlvp:toggle") {
      const item = message.item;
      const list = await getWatchList();
      const ids = new Set([item.id, ...(item.candidateIds || [])]);
      if (list.some((i) => ids.has(i.id))) {
        await setWatchList(list.filter((i) => !ids.has(i.id)));
        return { saved: false };
      }
      const entry = { ...item, savedAt: Date.now(), watchedAt: null };
      await setWatchList([entry, ...list]);
      // Resolve the video in the background if the page didn't hand it over.
      if (!isPlayable(entry)) {
        resolveItem(entry).then((resolved) => updateItem(entry.id, resolved));
      }
      // Saved from a YouTube menu whose tile didn't show a title or channel.
      if (entry.youtubeId && (!entry.title || !entry.author)) {
        fetchYouTubeDetails(entry.youtubeId).then(({ title, author }) =>
          updateItem(entry.id, {
            title: entry.title || title,
            author: entry.author || author,
            authorName: entry.authorName || author,
          }),
        );
      }
      return { saved: true };
    }

    if (message.type === "nlvp:resolve") {
      const list = await getWatchList();
      const item = list.find((i) => i.id === message.id);
      if (!item) return { item: null };
      const resolved = await resolveItem(item);
      return { item: await updateItem(item.id, resolved) };
    }

    return undefined;
  })().then(sendResponse, (err) => sendResponse({ error: String(err) }));
  return true; // keep the channel open for the async response
});

// ---------------------------------------------------------------------------
// The one right-click item, "Add to My List": on a link to a YouTube video
// (thumbnails, search results, links on any site) or on a plain <video>.
// Same list and entry shapes as the My List buttons (content/youtube.js), so
// the player needs no special case beyond the "web" platform.
// ---------------------------------------------------------------------------

function youtubeIdFromUrl(url) {
  try {
    const u = new URL(url);
    let id = null;
    if (u.hostname === "youtu.be") {
      id = u.pathname.split("/")[1];
    } else if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (u.pathname === "/watch") id = u.searchParams.get("v");
      else if (u.pathname.startsWith("/shorts/")) id = u.pathname.split("/")[2];
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// Title and channel for a video id, from YouTube's public oEmbed endpoint
// (covered by the youtube.com host permission). Null fields when it can't say,
// e.g. private or age-restricted videos; the entry is still saved.
async function fetchYouTubeDetails(id) {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${id}`,
      )}&format=json`,
    );
    if (!res.ok) return { title: null, author: "" };
    const data = await res.json();
    return {
      title: typeof data.title === "string" ? data.title : null,
      author: typeof data.author_name === "string" ? data.author_name : "",
    };
  } catch {
    return { title: null, author: "" };
  }
}

// Adds an entry unless the list already has it. Never removes: a right-click
// shouldn't be able to delete something you saved.
async function addToWatchList(item) {
  const list = await getWatchList();
  const ids = new Set([item.id, ...(item.candidateIds || [])]);
  if (list.some((i) => ids.has(i.id))) return { saved: false, duplicate: true };
  await setWatchList([{ ...item, savedAt: Date.now(), watchedAt: null }, ...list]);
  return { saved: true, duplicate: false };
}

async function saveYouTubeVideo(id) {
  const { title, author } = await fetchYouTubeDetails(id);
  return addToWatchList({
    id: `yt:${id}`,
    platform: "youtube",
    youtubeId: id,
    sourceUrl: `https://www.youtube.com/watch?v=${id}`,
    title,
    author,
    authorName: author,
    poster: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    durationMs: null,
  });
}

// Seconds a pre-signed video link stays valid (S3/R2 style X-Amz-Expires, or a
// CDN's Expires + Signature), or null when the link doesn't say.
function signedUrlLifetime(url) {
  try {
    const q = new URL(url).searchParams;
    const amz = Number(q.get("X-Amz-Expires"));
    if (amz > 0) return amz;
    const expires = Number(q.get("Expires") || q.get("expires") || q.get("exp"));
    if (expires > 1e9 && (q.get("Signature") || q.get("signature") || q.get("sig"))) {
      return Math.max(0, expires - Math.floor(Date.now() / 1000));
    }
  } catch {}
  return null;
}

// Runs inside the page (serialized by executeScript, so it must be
// self-contained). Reads what the user would call "this video's details".
function readVideoDetails(srcUrl) {
  const video =
    [...document.querySelectorAll("video")].find(
      (v) => (v.currentSrc || v.src) === srcUrl,
    ) || null;
  return {
    title: (document.title || "").trim() || null,
    poster: video && video.poster ? video.poster : null,
    durationMs:
      video && Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration * 1000)
        : null,
  };
}

// Runs inside the page: the confirmation, since a menu click has no UI of its own.
function showPageToast(message) {
  const id = "nlvp-ctx-toast";
  document.getElementById(id)?.remove();
  const el = document.createElement("div");
  el.id = id;
  el.textContent = message;
  el.style.cssText =
    "position:fixed;left:50%;bottom:32px;transform:translateX(-50%);" +
    "z-index:2147483647;padding:12px 18px;border-radius:6px;background:#141414;" +
    "color:#fff;border-left:4px solid #e50914;font:500 14px/1.3 -apple-system," +
    "BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;box-shadow:0 8px 24px " +
    "rgba(0,0,0,.5);pointer-events:none;";
  document.documentElement.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

async function toastTab(tabId, message) {
  if (tabId == null) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: showPageToast,
      args: [message],
    });
  } catch (err) {
    // chrome:// pages, the Web Store, PDF viewers: no way to show it, and the
    // save itself already happened.
    console.warn("My List: could not show a confirmation", err);
  }
}

async function saveVideoFromMenu(info, tab) {
  const pageUrl = info.pageUrl || (tab && tab.url) || "";
  const srcUrl = info.srcUrl || "";

  // On a YouTube watch page the <video> is a blob; the page itself is the source.
  const pageYouTubeId =
    youtubeIdFromUrl(info.linkUrl || "") || youtubeIdFromUrl(pageUrl);
  if (pageYouTubeId) return saveYouTubeVideo(pageYouTubeId);

  if (isXUrl(pageUrl)) {
    return { saved: false, message: "On X, use the My List button under the post." };
  }
  // blob:/data: sources only exist inside the page that made them; saving one
  // would leave an entry that can never play.
  if (!/^https?:\/\//i.test(srcUrl)) {
    return {
      saved: false,
      message:
        "This site streams its video in a way that can't be saved. Use the toolbar icon to play it now.",
    };
  }

  let details = { title: null, poster: null, durationMs: null };
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId || 0] },
      func: readVideoDetails,
      args: [srcUrl],
    });
    if (result && result.result) details = result.result;
  } catch {
    // Restricted frame: save with what the menu gave us.
  }

  let host = "";
  try {
    host = new URL(pageUrl || srcUrl).hostname.replace(/^www\./, "");
  } catch {}
  const saved = await addToWatchList({
    id: `web:${srcUrl}`,
    platform: "web",
    sourceUrl: pageUrl || srcUrl,
    mp4: srcUrl,
    title: details.title,
    author: host,
    authorName: host,
    poster: details.poster,
    durationMs: details.durationMs,
  });
  const lifetime = signedUrlLifetime(srcUrl);
  if (saved.saved && lifetime !== null) {
    const hours = Math.max(1, Math.round(lifetime / 3600));
    saved.note = `Saved, but this site's video link expires in about ${hours} hour${hours === 1 ? "" : "s"}. It may stop playing after that.`;
  }
  return saved;
}

async function handleAddMenuClick(info, tab) {
  let result;
  try {
    const linkYouTubeId = youtubeIdFromUrl(info.linkUrl || "");
    if (linkYouTubeId) {
      result = await saveYouTubeVideo(linkYouTubeId);
    } else if (info.srcUrl) {
      result = await saveVideoFromMenu(info, tab);
    } else {
      result = { saved: false, message: "That link isn't a YouTube video." };
    }
  } catch (err) {
    console.warn("My List: right-click save failed", err);
    result = { saved: false, message: "Couldn't save that. Try again." };
  }
  await toastTab(
    tab && tab.id,
    result.saved
      ? result.note || "Saved to My List. Click the extension icon to watch."
      : result.duplicate
        ? "Already in My List."
        : result.message,
  );
}

// The menu item is global, so what it matches follows the active tab. On
// YouTube and X it is offered only on links to YouTube videos: a <video> there
// is a blob: that can't be saved, and "Add to My List" on every other link
// would be noise. Everywhere else it is offered on any link or video.
function syncMenuForTab(tab) {
  const url = tab && tab.url;
  const narrow = Boolean(url) && (youtubeHost(url) || isXUrl(url));
  chrome.contextMenus.update(
    MENU_ADD,
    { targetUrlPatterns: narrow ? YOUTUBE_LINK_PATTERNS : ANY_WEB_URL_PATTERNS },
    () => void chrome.runtime.lastError, // not created yet during install
  );
}

function syncActiveTabMenus() {
  if (!chrome.tabs || !chrome.tabs.query) return;
  chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
    if (!chrome.runtime.lastError && tabs && tabs[0]) syncMenuForTab(tabs[0]);
  });
}

function youtubeHost(url) {
  try {
    return /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (!chrome.runtime.lastError) syncMenuForTab(tab);
  });
});
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab && tab.active && (changeInfo.url || changeInfo.status === "complete")) {
    syncMenuForTab(tab);
  }
});
if (chrome.windows) {
  chrome.windows.onFocusChanged.addListener(syncActiveTabMenus);
}
