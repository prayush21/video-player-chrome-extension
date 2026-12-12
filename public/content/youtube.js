// youtube.com adapter. Saves the video id and details only: YouTube streams
// can't be played outside YouTube, so My List plays them through YouTube's
// embedded player.
(() => {
  if (window.__nlvpYouTubeInstalled) return;
  window.__nlvpYouTubeInstalled = true;

  const { textOf } = window.NLVP;

  const currentVideoId = () =>
    location.pathname === "/watch"
      ? new URLSearchParams(location.search).get("v")
      : null;

  const durationMs = () => {
    const player = document.querySelector("#movie_player");
    const video = player?.querySelector("video");
    // While an ad plays, the <video> holds the ad, not the real video.
    if (!video || player.classList.contains("ad-showing")) return null;
    return Number.isFinite(video.duration)
      ? Math.round(video.duration * 1000)
      : null;
  };

  // -------------------------------------------------------------------------
  // "Add to My List" in the three-dot menu of video tiles (home, search,
  // subscriptions, the watch page's sidebar), next to "Save to Watch later".
  // YouTube renders one shared popup for every tile, so the tile is remembered
  // when its menu button is clicked and the item is added when the popup shows.
  // The item copies the class names of YouTube's own menu items, so it follows
  // YouTube's light and dark themes and any restyle without CSS of ours.
  // -------------------------------------------------------------------------
  const MENU_ITEM_CLASS = "nlvp-yt-menu-item";
  const TILE_SELECTOR = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-playlist-video-renderer",
    "ytd-playlist-panel-video-renderer",
    "ytd-reel-item-renderer",
    "yt-lockup-view-model",
    "ytm-shorts-lockup-view-model",
  ].join(",");

  const videoIdFromHref = (href) => {
    try {
      const u = new URL(href, location.origin);
      const id =
        u.pathname === "/watch"
          ? u.searchParams.get("v")
          : u.pathname.startsWith("/shorts/")
            ? u.pathname.split("/")[2]
            : null;
      return id && /^[\w-]{11}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  };

  // What a tile says about its video, read when its menu button is clicked.
  const readTile = (tile) => {
    const link = [...tile.querySelectorAll("a[href]")].find((a) =>
      videoIdFromHref(a.getAttribute("href")),
    );
    const id = link && videoIdFromHref(link.getAttribute("href"));
    if (!id) return null;
    const titleEl = tile.querySelector(
      "#video-title, .yt-lockup-metadata-view-model__title, h3",
    );
    const title =
      (titleEl && (titleEl.getAttribute("title") || textOf(titleEl))) || null;
    const channel = textOf(
      tile.querySelector(
        "ytd-channel-name a, ytd-channel-name #text, .yt-content-metadata-view-model__metadata-text",
      ),
    );
    return { id, title, channel };
  };

  const itemFor = (video) => ({
    id: `yt:${video.id}`,
    youtubeId: video.id,
    sourceUrl: `https://www.youtube.com/watch?v=${video.id}`,
    title: video.title,
    author: video.channel,
    authorName: video.channel,
    poster: `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
    durationMs: null,
  });

  const openMenu = () =>
    [...document.querySelectorAll("ytd-popup-container tp-yt-iron-dropdown")]
      .filter((d) => d.style.display !== "none")
      .map((d) => d.querySelector('yt-list-view-model[role="menu"], tp-yt-paper-listbox'))
      .find(Boolean) || null;

  const closeMenu = () => {
    const opts = { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, composed: true };
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", opts));
  };

  // Our item, shaped like YouTube's list items: same nesting, and each node
  // takes the classes of the matching node in `reference` when there is one.
  const buildMenuItem = (video, reference) => {
    // State classes (hovered, focused) of the reference item are not copied.
    const classOf = (sel, fallback) =>
      (reference &&
        reference
          .querySelector(sel)
          ?.className.replace(/\bytListItemViewModel(Hovered|KeyboardFocused)\b/g, "")
          .trim()) ||
      fallback;
    const saved = window.NLVP.isSaved(`yt:${video.id}`);
    const label = saved ? "Remove from My List" : "Add to My List";

    const host = document.createElement("div");
    host.className = MENU_ITEM_CLASS;
    host.setAttribute("role", "presentation");
    host.dataset.nlvpVideo = video.id;
    const wrap = document.createElement("div");
    wrap.className = classOf(":scope > div", "nlvp-yt-menu-wrap");
    const main = document.createElement("div");
    main.className = classOf(".ytListItemViewModelMainContainer", "nlvp-yt-menu-main");
    const lead = document.createElement("div");
    lead.className = classOf(".ytListItemViewModelImageContainer", "nlvp-yt-menu-lead");
    const iconWrap = document.createElement("span");
    iconWrap.className = classOf(".ytIconWrapperHost", "nlvp-yt-menu-icon");
    iconWrap.appendChild(window.NLVP.icon(saved ? "saved" : "add"));
    lead.appendChild(iconWrap);
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.className = classOf("button", "nlvp-yt-menu-button");
    const textWrap = document.createElement("div");
    const titleWrap = document.createElement("div");
    titleWrap.className = classOf(".ytListItemViewModelTitleWrapper", "");
    const title = document.createElement("span");
    title.className = classOf(".ytListItemViewModelTitle", "nlvp-yt-menu-title");
    title.setAttribute("role", "text");
    title.textContent = label;
    titleWrap.appendChild(title);
    textWrap.appendChild(titleWrap);
    button.appendChild(textWrap);
    main.append(lead, button);
    wrap.appendChild(main);
    host.appendChild(wrap);

    // YouTube shades a hovered item from script (it adds this class to the
    // row on hover), not with :hover, so do the same. The shade is a theme
    // variable, so it is right in light and dark.
    const HOVERED = "ytListItemViewModelHovered";
    const shade = (on) => () => reference && wrap.classList.toggle(HOVERED, on);
    host.addEventListener("mouseenter", shade(true));
    host.addEventListener("mouseleave", shade(false));
    host.addEventListener("focusin", shade(true));
    host.addEventListener("focusout", shade(false));

    host.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      window.NLVP.toggleItem("youtube", itemFor(video));
    });
    return host;
  };

  const addToMenu = (menu, video) => {
    menu.querySelectorAll(`.${MENU_ITEM_CLASS}`).forEach((el) => el.remove());
    const items = [...menu.children].filter((el) =>
      /^(YT-LIST-ITEM-VIEW-MODEL|YTD-MENU-SERVICE-ITEM-RENDERER|YTD-MENU-NAVIGATION-ITEM-RENDERER)$/.test(el.tagName),
    );
    if (!items.length) return false;
    const reference = items.find((el) => el.tagName === "YT-LIST-ITEM-VIEW-MODEL") || null;
    const item = buildMenuItem(video, reference);
    if (!reference) item.classList.add("nlvp-yt-menu-item-standalone");
    // Right after "Save to Watch later" when it's there (it is the first item
    // that saves something), otherwise after the first two items.
    const watchLater = items.find((el) => /watch later/i.test(el.textContent || ""));
    const after = watchLater || items[Math.min(1, items.length - 1)];
    after.after(item);
    return true;
  };

  let pendingVideo = null;
  let pendingTimer = null;
  document.addEventListener(
    "click",
    (event) => {
      if (event.target.closest && event.target.closest(`.${MENU_ITEM_CLASS}`)) return;
      const path = event.composedPath();
      const button = path.find((el) => el.tagName === "BUTTON");
      const tile = button && path.find((el) => el.matches && el.matches(TILE_SELECTOR));
      clearInterval(pendingTimer);
      // A menu opened from anything else (the watch page's own "...", say)
      // must not keep an item that belongs to the last tile.
      document.querySelectorAll(`.${MENU_ITEM_CLASS}`).forEach((el) => el.remove());
      pendingVideo = tile ? readTile(tile) : null;
      if (!pendingVideo) return;
      // The popup opens a moment after the click, fills in after that, and
      // may re-render: for a few seconds, put the item back if it's missing.
      const video = pendingVideo;
      const startedAt = Date.now();
      pendingTimer = setInterval(() => {
        if (Date.now() - startedAt > 3000) return clearInterval(pendingTimer);
        const menu = openMenu();
        if (menu && !menu.querySelector(`.${MENU_ITEM_CLASS}[data-nlvp-video="${video.id}"]`)) {
          addToMenu(menu, video);
        }
      }, 50);
    },
    true,
  );

  window.NLVP.register({
    platform: "youtube",
    findPosts: () =>
      currentVideoId() ? [...document.querySelectorAll("ytd-watch-metadata")] : [],
    getIds: () => [currentVideoId() && `yt:${currentVideoId()}`],
    mount: (meta, btn) => {
      const bar = meta.querySelector("#top-level-buttons-computed");
      if (!bar) return false;
      bar.appendChild(btn);
      return true;
    },
    buildItem: (meta) => {
      const id = currentVideoId();
      if (!id) return null;
      const channel = textOf(meta.querySelector("ytd-channel-name a"));
      return {
        id: `yt:${id}`,
        youtubeId: id,
        sourceUrl: `https://www.youtube.com/watch?v=${id}`,
        title: textOf(meta.querySelector("h1")) || null,
        author: channel,
        authorName: channel,
        poster: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        durationMs: durationMs(),
      };
    },
  });
})();
