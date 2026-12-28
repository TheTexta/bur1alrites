"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer } from "@react-three/postprocessing";
import { EffectPass, type EffectComposer as EffectComposerImpl } from "postprocessing";
import * as THREE from "three";

import { attachHlsStream } from "@/lib/hls-stream";
import { RoomControls, togglePlayback } from "./room-controls";
import { createRoomSession, type RoomSession } from "./room-session";
import { OPEN_ROOM_EVENT, type RoomVideo } from "./video-room-events";

import {
  setVideoRoomOpen,
  useMobileView,
  usePointerPosition,
  useReducedMotion,
  useRenderingEnabled,
} from "./scene-utils";
import { useSceneFrameRecorder, useSceneQuality } from "./scene-quality";
import { MirrorFloor, RoomShell, ScreenPanel } from "./room";
import {
  FLOOR_Y,
  MOBILE_FOV_INCREASE,
  SCREEN_Z,
  getScreenLayout,
  type ScreenLayout,
} from "./scene-layout";

const FIT_MARGIN = 1.2;
const CAMERA_Z = 6;
const DESKTOP_EYE_Y = FLOOR_Y + 5;
const ROOM_FOV = 38;
const PARALLAX_STRENGTH = 2.4;
const PARALLAX_EASE = 0.06;
const FADE_MS = 500;
const RECENTER_EASE = 0.12;
const RECENTER_DONE_ANGLE = 0.002;

function RoomRig({
  layout,
  pointerParallax,
  sessionRef,
}: {
  layout: ScreenLayout;
  pointerParallax: boolean;
  sessionRef: React.RefObject<RoomSession | null>;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const size = useThree((state) => state.size);
  const domElement = useThree((state) => state.gl.domElement);
  const pointer = usePointerPosition(pointerParallax);
  const target = useMemo(() => new THREE.Vector3(), []);
  const lookAt = useMemo(() => new THREE.Vector3(), []);
  // Must be a camera: Object3D.lookAt aims +Z at the target, cameras look down -Z. Only used while recentering.
  const framer = useMemo(() => new THREE.Camera(), []);

  useEffect(() => {
    if (pointerParallax) return sessionRef.current?.bind(domElement, camera);
  }, [sessionRef, domElement, camera, pointerParallax]);

  const distance = useMemo(() => {
    const halfFov = (camera.fov * Math.PI) / 360;
    const canvasAspect = size.width / Math.max(size.height, 1);
    const byHeight = layout.height / 2 / Math.tan(halfFov);
    const byWidth = layout.width / 2 / (Math.tan(halfFov) * canvasAspect);
    return Math.max(byHeight, byWidth) * FIT_MARGIN;
  }, [camera.fov, size.width, size.height, layout.width, layout.height]);

  useFrame((_, delta) => {
    const session = sessionRef.current;
    if (!session) return;
    const { look: lookState } = session;
    // r3f's documented pattern: mutate three.js objects in useFrame instead of setState.
    if (session.walk(camera, delta)) return;

    target.set(
      -(pointerParallax ? pointer.x : 0) * PARALLAX_STRENGTH,
      pointerParallax ? DESKTOP_EYE_Y : layout.centerY,
      SCREEN_Z + distance,
    );
    lookAt.set(0, layout.centerY, SCREEN_Z);
    camera.position.lerp(target, PARALLAX_EASE);

    if (lookState.recentering) {
      framer.position.copy(camera.position);
      framer.lookAt(lookAt);
      camera.quaternion.slerp(framer.quaternion, RECENTER_EASE);
      if (camera.quaternion.angleTo(framer.quaternion) < RECENTER_DONE_ANGLE) {
        session.finishRecentering();
      }
    } else {
      camera.lookAt(lookAt);
    }
  });

  return null;
}

function RoomScene({
  sessionRef,
  video,
  mirrorResolutionScale,
  wideBloomLevels,
  lightSampleInterval,
  media,
  recordFrameSample,
  isMobile,
}: {
  sessionRef: React.RefObject<RoomSession | null>;
  video: RoomVideo;
  mirrorResolutionScale: number;
  wideBloomLevels: number | null;
  lightSampleInterval: number | null;
  media: HTMLVideoElement;
  recordFrameSample: (deltaMs: number, source: "video-room") => void;
  isMobile: boolean;
}) {
  const layout = useMemo(
    () => getScreenLayout(video.width / Math.max(video.height, 1)),
    [video.width, video.height],
  );
  const composerRef = useRef<EffectComposerImpl>(null);
  const ditheringAppliedRef = useRef(false);

  useFrame(() => {
    // The composer adds its EffectPass one render after mount (internal state update), so a
    // mount-time effect runs too early to find it - poll each frame until it exists, once.
    if (ditheringAppliedRef.current) return;
    for (const pass of composerRef.current?.passes ?? []) {
      if (pass instanceof EffectPass) {
        pass.dithering = true;
        ditheringAppliedRef.current = true;
      }
    }
  });

  useFrame((_, delta) => {
    recordFrameSample(delta * 1000, "video-room");
  });

  return (
    <>
      <RoomRig sessionRef={sessionRef} layout={layout} pointerParallax={!isMobile} />
      <MirrorFloor resolutionScale={mirrorResolutionScale} />
      <RoomShell />
      <ScreenPanel
        media={media}
        onScreenClick={isMobile ? () => togglePlayback(media) : undefined}
        layout={layout}
        lightSampleInterval={lightSampleInterval}
        telemetrySource="video-room"
      />
      {/* Two bloom passes: a tighter near-field glow plus a very faint, wide tail so the falloff to
          black is imperceptible instead of hitting mipmapBlur's finite mip-chain radius as a hard edge. */}
      <EffectComposer ref={composerRef} frameBufferType={THREE.HalfFloatType}>
        <Bloom mipmapBlur luminanceThreshold={1.0} luminanceSmoothing={0.5} intensity={0.4} levels={8} radius={0.75} />
        {wideBloomLevels !== null ? (
          <Bloom mipmapBlur luminanceThreshold={1.0} luminanceSmoothing={0.5} intensity={0.08} levels={wideBloomLevels} radius={1.0} />
        ) : null}
      </EffectComposer>
    </>
  );
}

export function VideoRoom({
  preferNativeHls,
  isMobile,
  initialVideo,
}: {
  preferNativeHls: boolean;
  isMobile: boolean;
  initialVideo: RoomVideo;
}) {
  const [video, setVideo] = useState<RoomVideo | null>(initialVideo);
  const [visible, setVisible] = useState(false);
  const [walking, setWalking] = useState(false);
  const enabled = useRenderingEnabled();
  const reducedMotion = useReducedMotion();
  const mobileView = useMobileView(isMobile);
  const quality = useSceneQuality();
  const recordFrameSample = useSceneFrameRecorder();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [media, setMedia] = useState<HTMLVideoElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRef = useRef<RoomSession | null>(null);
  if (sessionRef.current === null) sessionRef.current = createRoomSession(setVideoRoomOpen);
  const explore = useCallback(() => sessionRef.current?.explore(), []);
  const canExplore = enabled && !mobileView && typeof document.documentElement.requestPointerLock === "function";

  const close = useCallback(() => {
    setVisible(false);
    const finish = () => {
      dialogRef.current?.close();
      setVideo(null);
      closeTimeoutRef.current = null;
    };
    if (closeTimeoutRef.current) return;
    if (reducedMotion) finish();
    else closeTimeoutRef.current = setTimeout(finish, FADE_MS);
  }, [reducedMotion]);

  useEffect(() => sessionRef.current?.connect({ window, document }, active => {
    setWalking(active);
    if (!active) dialogRef.current?.focus({ preventScroll: true });
  }), []);

  useEffect(() => {
    if (!media || !video) return;
    const abort = new AbortController();
    const fail = () => {
      if (!abort.signal.aborted) setFailed(true);
    };
    void attachHlsStream(media, video.manifestUrl, {
      preferNative: preferNativeHls,
      startLevel: 0,
      signal: abort.signal,
      onFatalError: fail,
    }).then(() => {
      if (!abort.signal.aborted) void media.play().catch(() => {});
    }, fail);
    return () => abort.abort();
  }, [media, video, preferNativeHls, attempt]);

  useEffect(() => {
    if (mobileView || !enabled) sessionRef.current?.releaseControls();
  }, [mobileView, enabled]);

  useEffect(() => {
    const session = sessionRef.current;
    if (video) session?.open();
    return () => session?.close();
  }, [video]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
        closeTimeoutRef.current = null;
      }
      setVisible(false);
      setFailed(false);
      setVideo((event as CustomEvent<RoomVideo>).detail);
    };
    window.addEventListener(OPEN_ROOM_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ROOM_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!video) return;
    const id = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(id);
  }, [video]);

  useEffect(() => {
    const session = sessionRef.current;
    return () => {
      if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current);
      session?.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    if (!video) return;

    const dialog = dialogRef.current;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    const previousScrollY = window.scrollY;
    root.style.overflow = "hidden";
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });

    return () => {
      dialog?.close();
      root.style.overflow = previousOverflow;
      window.scrollTo(0, previousScrollY);
    };
  }, [video]);

  if (!video) return null;

  return (
    <dialog
      ref={dialogRef}
      onCancel={event => {
        event.preventDefault();
        if (!document.pointerLockElement) close();
      }}
      aria-label={video.label}
      style={{ transitionDuration: reducedMotion ? "0ms" : `${FADE_MS}ms` }}
      className={`video-room-viewport fixed inset-0 m-0 max-h-none max-w-none border-0 bg-black p-0 text-white outline-none transition-opacity ease-in-out backdrop:bg-transparent motion-reduce:transition-none ${visible || reducedMotion ? "opacity-100" : "opacity-0"}`}
    >
      <video
        ref={setMedia}
        poster={video.posterUrl}
        controls={!enabled}
        muted
        loop
        playsInline
        crossOrigin="anonymous"
        aria-hidden={enabled}
        aria-label={video.label}
        className={`absolute inset-0 h-full w-full object-contain ${enabled ? "pointer-events-none opacity-0" : ""}`}
      />
      {enabled && media ? (
        <Canvas
          onClick={canExplore ? explore : undefined}
          style={{ position: "absolute", inset: 0, cursor: walking ? "none" : "pointer" }}
          dpr={quality.dpr}
          // MSAA and precision are fixed at context creation; mobile gets the cheaper context.
          gl={{
            antialias: !mobileView,
            powerPreference: "high-performance",
            precision: mobileView ? "mediump" : "highp",
          }}
          camera={{
            position: [0, mobileView ? 0 : DESKTOP_EYE_Y, CAMERA_Z],
            fov: ROOM_FOV + (mobileView ? MOBILE_FOV_INCREASE : 0),
            near: 0.1,
            far: 200,
          }}
          aria-hidden="true"
        >
          <RoomScene
            sessionRef={sessionRef}
            video={video}
            mirrorResolutionScale={quality.mirrorResolutionScale}
            wideBloomLevels={quality.wideBloomLevels}
            lightSampleInterval={quality.lightSampleInterval}
            media={media}
            recordFrameSample={recordFrameSample}
            isMobile={mobileView}
          />
        </Canvas>
      ) : null}
      {media ? (
        <RoomControls
          key={video.manifestUrl}
          video={video}
          media={media}
          native={!enabled}
          walking={walking}
          explore={canExplore ? explore : undefined}
          close={close}
          retry={failed ? () => {
            setFailed(false);
            setAttempt(value => value + 1);
          } : undefined}
        />
      ) : null}
    </dialog>
  );
}
