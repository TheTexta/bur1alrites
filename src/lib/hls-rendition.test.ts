import { describe, expect, it } from "vitest";
import { lowestHlsRendition } from "./hls-rendition";

const master = "https://media.invalid/streams/hero/master.m3u8";

describe("native mobile rendition selection", () => {
  it("compares bandwidth numerically, independent of master ordering", () => {
    expect(lowestHlsRendition([
      "#EXTM3U",
      "#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=2116000,BANDWIDTH=2900000,CODECS=\"avc1.640028\"",
      "v2/720p/index.m3u8",
      "#EXT-X-STREAM-INF:BANDWIDTH=1250000,RESOLUTION=960x540",
      "v2/540p/index.m3u8",
    ].join("\r\n"), master)).toBe("https://media.invalid/streams/hero/v2/540p/index.m3u8");
  });
  it("skips an unparseable variant URL and selects a later valid relative URL", () => {
    expect(lowestHlsRendition([
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=10",
      "https://[",
      "#EXT-X-STREAM-INF:BANDWIDTH=1250000",
      "v2/540p/index.m3u8",
    ].join("\n"), master)).toBe("https://media.invalid/streams/hero/v2/540p/index.m3u8");
  });
  it("falls back to the master when no variant URL is usable", () => {
    expect(lowestHlsRendition([
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=10",
      "https://[",
      "#EXT-X-STREAM-INF:BANDWIDTH=20",
      "https://other.invalid/a.m3u8",
    ].join("\n"), master)).toBe(master);
  });
  it("retains media playlists and ignores malformed or cross-origin variants", () => {
    expect(lowestHlsRendition("#EXTM3U\n#EXTINF:4,\nsegment.m4s", master)).toBe(master);
    expect(lowestHlsRendition("#EXT-X-STREAM-INF:BANDWIDTH=10\nhttps://other.invalid/a.m3u8", master)).toBe(master);
    expect(lowestHlsRendition("#EXT-X-STREAM-INF:BANDWIDTH=oops\nbroken.m3u8", master)).toBe(master);
  });
});
