import { headers } from "next/headers";

import {
  buildMediaPublicUrl,
  buildImagePublicUrl,
} from "@/lib/media/config";
import {
  buildPortfolioStoragePath,
  buildPortfolioStreamManifestPath,
  buildPortfolioVideoPosterPath,
} from "@/lib/portfolio/config";
import { detectMobileDevice, detectRenderMode } from "@/lib/browser-render-mode";

import { ContactLinks } from "./contact-links";
import { HeroScene } from "./hero-scene";
import type { GallerySceneItem } from "./gallery-three";
import { GalleryGrid } from "./gallery-grid";
import { GalleryTargetProvider } from "./gallery-target-provider";
import { PageRestoreBoundary } from "./page-restore-boundary";
import { PreviewNavigationBridge } from "./preview-navigation-bridge";
import { VideoRoomLoader } from "./video-room-loader";
import { SceneQualityProvider } from "./scene-quality";
import { getInitialSceneQualityLevel } from "./scene-quality-controller";
import { listPublicGalleryItems } from "@/lib/gallery";

export default async function StorageTestPage() {
  const [requestHeaders, galleryItems] = await Promise.all([
    headers(),
    listPublicGalleryItems().catch(() => []),
  ]);
  const renderMode = detectRenderMode(requestHeaders.get("user-agent"));
  const isMobile = detectMobileDevice(
    requestHeaders.get("user-agent"),
    requestHeaders.get("sec-ch-ua-mobile"),
  );
  const initialSceneQuality = getInitialSceneQualityLevel(isMobile);
  const heroManifestUrl = buildMediaPublicUrl(
    buildPortfolioStreamManifestPath("hero"),
  );
  const sceneMedia: GallerySceneItem[] = galleryItems.map((item) => {
    const path = buildPortfolioStoragePath(item.slug, item.extension);
    const isVideo = item.extension === "mov" || item.extension === "mp4";

    return {
      slug: item.slug,
      previewUrl: isVideo
        ? buildImagePublicUrl(
            buildPortfolioVideoPosterPath(item.slug),
            { width: 960, quality: 75 },
          )
        : buildImagePublicUrl(path, { width: 960, quality: 75 }),
      manifestUrl: isVideo
        ? buildMediaPublicUrl(
            buildPortfolioStreamManifestPath(item.slug),
          )
        : null,
      width: item.width,
      height: item.height,
      title: item.title,
      client: item.client,
      type: item.type,
      year: item.year,
    };
  });

  return (
    <SceneQualityProvider initialLevel={initialSceneQuality}>
      <GalleryTargetProvider>
      <PreviewNavigationBridge />
      <PageRestoreBoundary>
        <section
          aria-label="Portfolio reel"
          className="relative z-10 h-svh w-full overflow-hidden isolate"
        />

        <HeroScene
          manifestUrl={heroManifestUrl}
          galleryItems={sceneMedia}
          preferNativeHls={renderMode === "webkit-safe"}
          isMobile={isMobile}
        />

        {/* The hero is one viewport tall, so the grid enters as soon as the viewer starts scrolling. */}
        <section
          aria-labelledby="portfolio-heading"
          className="pb-[25svh] min-[768px]:pb-0"
        >
          <h2 id="portfolio-heading" className="sr-only">
            Selected work
          </h2>
          <GalleryGrid items={sceneMedia} renderMode={renderMode} isMobile={isMobile} />
        </section>

        <section
          id="contact"
          aria-labelledby="contact-heading"
          className="relative z-10 min-h-dvh w-full min-[768px]:min-h-svh"
        >
          <h2 id="contact-heading" className="sr-only">
            Contact bur1alrites
          </h2>
          <ContactLinks />
        </section>

        <VideoRoomLoader
          preferNativeHls={renderMode === "webkit-safe"}
          isMobile={isMobile}
          items={sceneMedia}
        />
      </PageRestoreBoundary>
      </GalleryTargetProvider>
    </SceneQualityProvider>
  );
}
