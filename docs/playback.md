# Playback and rendering

The public gallery combines HTML layout with Three.js rendering. Gallery videos
have direct links at `/?video=<slug>`; original MOV/MP4 files remain archival
masters rather than browser playback URLs.

## Video rooms

On desktop, select a video to open its room. On mobile, tap a thumbnail to
preview the video, then select **Enter room**. Closing the room returns focus
to the thumbnail if it remains mounted. Switching layouts can replace it.

The screen shows the poster until the first video frame arrives. Use the
**Pause** and **Play** icons to control playback. On mobile, you can also tap
the screen to pause or resume. The WebGL room has no timeline.

On desktops with pointer lock, the movement hint sits at the top left, aligned
with the credits. **Close** stays at the top right. Click anywhere in the scene,
including the video screen, to explore without changing playback. The hint,
credits, and controls fade out together as soon as the pointer locks. Use the
mouse to look and WASD or the arrow keys to move. Press Escape to release the
pointer and bring back the overlay. Press Escape again to close the room.

With the pointer free, the overlay fades after three seconds of inactivity during
playback. It stays visible while paused or while a control has keyboard focus.

With reduced motion or without WebGL, the room uses the browser's video
controls. Both views share one video element and one stream.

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
The room loads on demand. If several requests arrive during the download,
the latest selection wins.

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
preview. Autoplay denial does not trigger automatic retries. Opening a room
stops active playback. A visible thumbnail can still finish attaching its stream.

## Integration checks

Test the [navigation bridge](../src/app/preview-navigation-bridge.tsx) with its
parent portfolio. Preserve both the origin restrictions and the parent's frame
validation. Verify native HLS and scrolling on physical iOS devices separately.
The [historical rollout record](../cloudflare-assets/ROLLOUT.md) covers emulation.
