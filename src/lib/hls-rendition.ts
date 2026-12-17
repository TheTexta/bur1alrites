// Native HLS has no HLS.js level cap. Resolve the lowest advertised rendition
// rather than inventing a versioned media path or letting Safari select 1080p.
export function lowestHlsRendition(manifest: string, manifestUrl: string) {
  const lines = manifest.split(/\r?\n/).map(line => line.trim());
  let lowest: { bandwidth: number; url: string } | null = null;
  for (let index = 0; index < lines.length - 1; index++) {
    if (!lines[index].startsWith("#EXT-X-STREAM-INF:")) continue;
    const bandwidth = Number(lines[index].match(/(?:[:,])BANDWIDTH=(\d+)(?:,|$)/)?.[1]);
    const path = lines[index + 1];
    if (!bandwidth || !path || path.startsWith("#")) continue;
    let url: URL;
    try {
      url = new URL(path, manifestUrl);
    } catch {
      continue;
    }
    if (url.origin !== new URL(manifestUrl).origin) continue;
    if (!lowest || bandwidth < lowest.bandwidth) lowest = { bandwidth, url: url.href };
  }
  return lowest?.url ?? manifestUrl;
}
