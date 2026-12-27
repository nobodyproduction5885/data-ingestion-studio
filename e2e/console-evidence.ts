/** Only Edge's own privileged download UI, never the local application origin. */
const EDGE_DOWNLOAD_HUB = /^edge:\/\/downloads-hub(?:\/|$)/;

export function isEdgeDownloadHubConsole(project: string, pageUrl: string, sourceUrl: string): boolean {
  return project === "edge" && (EDGE_DOWNLOAD_HUB.test(pageUrl) || EDGE_DOWNLOAD_HUB.test(sourceUrl));
}
