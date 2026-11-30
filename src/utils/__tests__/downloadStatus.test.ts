import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRequestStatus,
  classifyStage,
  statusToolEnabled,
  summarizeDownload,
  RequestWithDownloads,
} from '../downloadStatus.js';

function movieRequest(over: Partial<RequestWithDownloads> = {}, media: Partial<RequestWithDownloads['media']> = {}): RequestWithDownloads {
  return {
    id: 52,
    status: 2,
    type: 'movie',
    createdAt: '2026-11-30T06:56:31.000Z',
    requestedBy: { displayName: 'lnking' },
    ...over,
    media: { tmdbId: 861, status: 3, downloadStatus: [], downloadStatus4k: [], ...media },
  };
}

test('summarizeDownload: percent, sizes and eta', () => {
  const d = summarizeDownload({
    title: 'Total Recall.mkv',
    status: 'downloading',
    size: 8890505848,
    sizeLeft: 7636916855,
    timeLeft: '00:35:39',
    estimatedCompletionTime: '2026-11-30T07:38:39.000Z',
  });
  assert.equal(d.progressPercent, 14.1);
  assert.equal(d.sizeGB, 8.9);
  assert.equal(d.leftGB, 7.6);
  assert.equal(d.timeLeft, '00:35:39');
  assert.equal(d.eta, '2026-11-30T07:38:39.000Z');
});

test('summarizeDownload: zero size gives 0%, episode is kept', () => {
  const d = summarizeDownload({ status: 'queued', size: 0, sizeLeft: 0, episode: { seasonNumber: 2, episodeNumber: 7 } });
  assert.equal(d.progressPercent, 0);
  assert.equal(d.season, 2);
  assert.equal(d.episode, 7);
});

test('classifyStage: request states win over media state', () => {
  assert.equal(classifyStage(1, 2, []).stage, 'awaiting_approval');
  assert.equal(classifyStage(3, 1, []).stage, 'declined');
  assert.equal(classifyStage(4, 3, []).stage, 'failed');
});

test('classifyStage: available, searching, partially available', () => {
  assert.equal(classifyStage(5, 5, []).stage, 'available');
  assert.equal(classifyStage(2, 3, []).stage, 'searching');
  assert.equal(classifyStage(2, 4, []).stage, 'partially_available');
});

test('classifyStage: queued, downloading, importing', () => {
  const queued = summarizeDownload({ status: 'queued', size: 10, sizeLeft: 10 });
  const active = summarizeDownload({ status: 'downloading', size: 10, sizeLeft: 5 });
  const done = summarizeDownload({ status: 'completed', size: 10, sizeLeft: 0 });
  assert.equal(classifyStage(2, 3, [queued]).stage, 'queued');
  assert.equal(classifyStage(2, 3, [queued, active]).stage, 'downloading');
  assert.equal(classifyStage(2, 3, [done]).stage, 'importing');
  assert.equal(classifyStage(2, 4, [active]).stage, 'downloading');
});

test('buildRequestStatus: regular request reads downloadStatus', () => {
  const r = buildRequestStatus(
    movieRequest({}, { downloadStatus: [{ status: 'downloading', size: 100, sizeLeft: 25 }] }),
    { title: 'Total Recall', year: '1990' }
  );
  assert.equal(r.requestId, 52);
  assert.equal(r.title, 'Total Recall');
  assert.equal(r.year, '1990');
  assert.equal(r.stage, 'downloading');
  assert.equal(r.requestStatus, 'APPROVED');
  assert.equal(r.mediaStatus, 'PROCESSING');
  assert.equal(r.downloads[0].progressPercent, 75);
  assert.equal(r.requestedBy, 'lnking');
});

test('buildRequestStatus: 4K request reads status4k and downloadStatus4k', () => {
  const r = buildRequestStatus(
    movieRequest({ is4k: true }, {
      status: 5,
      status4k: 3,
      downloadStatus: [],
      downloadStatus4k: [{ status: 'queued', size: 10, sizeLeft: 10 }],
    })
  );
  assert.equal(r.is4k, true);
  assert.equal(r.mediaStatus, 'PROCESSING');
  assert.equal(r.stage, 'queued');
});

test('buildRequestStatus: missing downloadStatus means searching', () => {
  const req = movieRequest();
  delete req.media.downloadStatus;
  assert.equal(buildRequestStatus(req).stage, 'searching');
});

test('statusToolEnabled: off unless explicitly enabled', () => {
  assert.equal(statusToolEnabled({}), false);
  assert.equal(statusToolEnabled({ ENABLE_REQUEST_STATUS_TOOL: 'false' }), false);
  assert.equal(statusToolEnabled({ ENABLE_REQUEST_STATUS_TOOL: 'true' }), true);
  assert.equal(statusToolEnabled({ ENABLE_REQUEST_STATUS_TOOL: ' 1 ' }), true);
});
