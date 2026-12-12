# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.6.0] - 2026-12-12

### Added
- "Add to My List" in YouTube's three-dot menu on video tiles (home page, search, subscriptions and the sidebar on watch pages), right under "Save to Watch later". It reads "Remove from My List" for a video that is already saved, and matches YouTube's own menu items in light and dark theme.
- Right-click a link to a YouTube video, such as a thumbnail, and choose "Add to My List". You no longer have to open the video first. It is the only item the extension adds to the menu, so Chrome shows it directly instead of in a submenu.
- Right-click a video on any site and choose "Add to My List". It appears in My List as a "Web" video and plays like the others.

### Changed
- Clicking the toolbar icon now pauses the video playing on the page, so it doesn't keep playing underneath the player.
- On a YouTube video or Short, clicking the toolbar icon opens that video in the player, from the second you were at, instead of the My List home screen. It isn't added to My List.
- The My List button's tooltip now says "Add to My List", the same wording as everywhere else.

### Removed
- The "Play with Streamline Player" right-click item. Click the toolbar icon to play a video on the page.

### Fixed
- The My List button is readable again on YouTube and X when the site is in light theme.

## [1.5.0] - 2026-10-29

Includes everything from 1.4.0, which was never released to users.

### Added
- My List: every X post with a video gets a "My List" button, and saved videos appear in a Netflix-style list in the player page and play back to back.
- Save YouTube videos to My List and play them with the same Netflix-style controls.
- Add videos from your own computer to My List.
- Subtitle support.
- Profiles that are moods, each built for a different intention: The Binger plays everything in Up Next back to back, Just One plays a single video with no intro, The Curator browses and tidies My List, and Someone Else plays a file from this computer.
- A "how to save" guide in My List and a bundled demo clip.

### Changed
- Redesigned UI to the latest Netflix-like UI.

## [1.3.0]

### Added
- Video preview on the seek bar.
- Editable, nicely formatted video titles in the info overlay.
- Pre-roll and post-roll branding clips, with controls to pick the intro theme or hide them.

[Unreleased]: https://github.com/prayush21/video-player-chrome-extension/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/prayush21/video-player-chrome-extension/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/prayush21/video-player-chrome-extension/compare/v1.3.0...v1.5.0
