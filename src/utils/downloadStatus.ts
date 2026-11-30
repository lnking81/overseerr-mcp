/**
 * Download progress for media requests, read from Seerr itself.
 *
 * Seerr polls the Radarr/Sonarr download queues (its "Download Sync" job, every
 * minute) and attaches the result to each media object as `downloadStatus`
 * (regular server) and `downloadStatus4k` (4K server). This module turns a
 * request plus that data into one plain status record, so a client can see
 * how far a request got without access to Radarr, Sonarr or the torrent client.
 */

/** One entry of Seerr's `media.downloadStatus` array (DownloadingItem). */
export interface SeerrDownloadingItem {
  externalId?: number;
  mediaType?: string;
  title?: string;
  status?: string;
  size?: number;
  sizeLeft?: number;
  timeLeft?: string;
  estimatedCompletionTime?: string | null;
  downloadId?: string;
  episode?: { seasonNumber?: number; episodeNumber?: number } | null;
}

export interface RequestWithDownloads {
  id: number;
  status: number;
  is4k?: boolean;
  type?: string;
  createdAt?: string;
  requestedBy?: { displayName?: string; email?: string };
  seasons?: Array<{ seasonNumber: number }>;
  media: {
    tmdbId: number;
    mediaType?: string;
    status: number;
    status4k?: number;
    downloadStatus?: SeerrDownloadingItem[];
    downloadStatus4k?: SeerrDownloadingItem[];
  };
}

export interface DownloadSummary {
  title?: string;
  status: string;
  progressPercent: number;
  sizeGB: number;
  leftGB: number;
  timeLeft?: string;
  eta?: string;
  season?: number;
  episode?: number;
}

export interface RequestStatusRecord {
  requestId: number;
  tmdbId: number;
  mediaType?: string;
  title?: string;
  year?: string;
  is4k: boolean;
  stage: string;
  stageNote: string;
  requestStatus: string;
  mediaStatus: string;
  seasons?: number[];
  requestedBy?: string;
  requestedAt?: string;
  downloads: DownloadSummary[];
}

/** Seerr MediaRequestStatus. */
export const REQUEST_STATUS: Record<number, string> = {
  1: 'PENDING_APPROVAL',
  2: 'APPROVED',
  3: 'DECLINED',
  4: 'FAILED',
  5: 'COMPLETED',
};

/** Seerr MediaStatus (6 is BLOCKLISTED in Seerr, DELETED in legacy Overseerr). */
const MEDIA_STATUS: Record<number, string> = {
  1: 'UNKNOWN',
  2: 'PENDING',
  3: 'PROCESSING',
  4: 'PARTIALLY_AVAILABLE',
  5: 'AVAILABLE',
  6: 'BLOCKLISTED',
  7: 'DELETED',
};

const GB = 1e9;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function summarizeDownload(item: SeerrDownloadingItem): DownloadSummary {
  const size = item.size ?? 0;
  const left = item.sizeLeft ?? 0;
  const progress = size > 0 ? ((size - left) / size) * 100 : 0;
  const out: DownloadSummary = {
    title: item.title,
    status: item.status ?? 'unknown',
    progressPercent: round1(Math.min(100, Math.max(0, progress))),
    sizeGB: round1(size / GB),
    leftGB: round1(left / GB),
  };
  if (item.timeLeft) out.timeLeft = item.timeLeft;
  if (item.estimatedCompletionTime) out.eta = item.estimatedCompletionTime;
  if (item.episode?.seasonNumber != null) out.season = item.episode.seasonNumber;
  if (item.episode?.episodeNumber != null) out.episode = item.episode.episodeNumber;
  return out;
}

/**
 * Decides one stage for a request:
 *   awaiting_approval | declined | failed | available | importing |
 *   downloading | queued | partially_available | searching | unknown
 */
export function classifyStage(
  requestStatus: number,
  mediaStatus: number,
  downloads: DownloadSummary[]
): { stage: string; stageNote: string } {
  if (requestStatus === 1) return { stage: 'awaiting_approval', stageNote: 'Request waits for an admin to approve it.' };
  if (requestStatus === 3) return { stage: 'declined', stageNote: 'Request was declined.' };
  if (requestStatus === 4) return { stage: 'failed', stageNote: 'Seerr could not hand the request to Radarr/Sonarr.' };
  if (mediaStatus === 5) return { stage: 'available', stageNote: 'In the library.' };

  if (downloads.length > 0) {
    if (downloads.every(d => d.progressPercent >= 100)) {
      return { stage: 'importing', stageNote: 'Download finished; waiting for Radarr/Sonarr to import it.' };
    }
    if (downloads.some(d => d.status === 'downloading')) {
      return { stage: 'downloading', stageNote: 'Downloading now.' };
    }
    return { stage: 'queued', stageNote: 'Release grabbed; waiting in the download client queue.' };
  }

  if (mediaStatus === 4) {
    return { stage: 'partially_available', stageNote: 'Part is in the library; nothing is downloading now.' };
  }
  if (mediaStatus === 2 || mediaStatus === 3) {
    return {
      stage: 'searching',
      stageNote:
        'Sent to Radarr/Sonarr, but nothing is in the download queue: no suitable release was found yet ' +
        '(or it is not released). Radarr/Sonarr keep watching for new releases.',
    };
  }
  return { stage: 'unknown', stageNote: `Media status ${MEDIA_STATUS[mediaStatus] ?? mediaStatus}.` };
}

export function buildRequestStatus(
  request: RequestWithDownloads,
  meta?: { title?: string; year?: string }
): RequestStatusRecord {
  const is4k = !!request.is4k;
  const media = request.media;
  const mediaStatus = is4k ? media.status4k ?? 1 : media.status;
  const raw = (is4k ? media.downloadStatus4k : media.downloadStatus) ?? [];
  const downloads = raw.map(summarizeDownload);
  const { stage, stageNote } = classifyStage(request.status, mediaStatus, downloads);

  const record: RequestStatusRecord = {
    requestId: request.id,
    tmdbId: media.tmdbId,
    mediaType: request.type ?? media.mediaType,
    is4k,
    stage,
    stageNote,
    requestStatus: REQUEST_STATUS[request.status] ?? 'UNKNOWN',
    mediaStatus: MEDIA_STATUS[mediaStatus] ?? 'UNKNOWN',
    downloads,
  };
  if (meta?.title) record.title = meta.title;
  if (meta?.year) record.year = meta.year;
  if (request.seasons && request.seasons.length > 0) {
    record.seasons = request.seasons.map(s => s.seasonNumber);
  }
  const by = request.requestedBy?.displayName || request.requestedBy?.email;
  if (by) record.requestedBy = by;
  if (request.createdAt) record.requestedAt = request.createdAt;
  return record;
}

/**
 * True when the get_request_status tool is switched on through
 * ENABLE_REQUEST_STATUS_TOOL. Off by default, so the upstream tool list stays unchanged.
 */
export function statusToolEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test((env.ENABLE_REQUEST_STATUS_TOOL ?? '').trim());
}
