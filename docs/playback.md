# Playback and rendering

The public gallery combines HTML layout with Three.js rendering. Gallery videos
have direct links at `/?video=<slug>`; original MOV/MP4 files remain archival
masters rather than browser playback URLs.

## Preview lifecycle

Gallery cards initially show resized posters. On desktop, in and just outside
the viewport, preview players preload a paused first frame. Mobile cards do not
attach HLS or fetch manifests/segments until tapped; entering the viewport,
scrolling and restoring a tab are not playback intent. HLS.js previews select the
lowest rendition with a four-second forward buffer.

The hero retains its intended autoplay/Three.js presentation. On mobile, HLS.js
is capped to the lowest rendition (normally 540p) with a four-second buffer; native
HLS resolves that rendition from the current master manifest rather than guessing
a versioned media path. Native buffer length is controlled by the browser.
Desktop heroes and full rooms retain adaptive 720p/1080p where available.
The full-room module loads only after an open event or an explicit `?video=` link;
its first requested video is retained while the module downloads.

Only the active preview plays and uploads video frames to the 3D scene.
Scrolling away releases streams/video resources. Posters remain visible until a
playback frame arrives. Mobile keeps the same release/recovery policy without
desktop's speculative preload.

Desktop gallery planes render within a 20% viewport buffer on every edge so camera
parallax does not expose missing panels; desktop video preloading also covers the
horizontal buffer. The desktop HTML fallback retains its preload policy too.

Failed previews are discarded. Active previews get at most two automatic
recovery attempts, after 0.5s and 1.5s; eight seconds without playback progress
triggers a fresh stream. Re-hovering or reconnecting can retry an unavailable
preview. Autoplay denial does not trigger automatic retries. Leaving the
viewport, hiding the tab or opening a full video room cancels pending preview
attachments and recovery work.

## Ownership boundaries

- [`viewport-video-pool.ts`](../src/lib/viewport-video-pool.ts) owns the
  one-active-preview lifecycle shared by the rendering paths.
- [`gallery-targets.ts`](../src/app/gallery-targets.ts) owns gallery-local slug
  registration and responsive handoffs. HTML callback refs supply scene layout
  and visibility targets without DOM discovery, including late grid commits.
- [`room-session.ts`](../src/app/room-session.ts) owns keys and look/walk pose
  across internal rig remounts. Owner teardown releases pointer lock and shared
  visibility.
- [`preview-navigation-bridge.tsx`](../src/app/preview-navigation-bridge.tsx)
  reports public destinations to an allowed parent portfolio origin. Preserve its
  origin restrictions and the parent application's frame validation together.

`npm test` discovers deterministic preview, room-session and gallery-target tests
using fake browser events/layout targets. Browser emulation is not physical
iOS/Safari verification; see the [historical rollout record](../cloudflare-assets/ROLLOUT.md).
