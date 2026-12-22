import { GalleryEditor } from "./gallery-editor";

export default function AdminDashboardPage() {
  return <GalleryEditor sharedMediaEnabled={process.env.DEXTERY_MEDIA_ENABLED === "true"} />;
}
