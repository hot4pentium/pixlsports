import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  DevToolsConnection,
  monitorProcess,
  openPage,
  waitFor,
  waitForUrl,
  type BrowserPage,
} from './browser-test-diagnostics';

const appDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const chromiumPath = process.env.CHROMIUM_PATH || '/repl/tools/bin/chromium';
const ownerId = 'workspace-journey';
const inviteToken = 'browser-live-athlete';
const familyQrToken = 'browserFamilyAccessToken_0123456789abcdefghijklmnop';
const replacementFamilyQrToken = `${familyQrToken}_replacement`;

const expectedLiveTapCheers = {
  baseball: [
    ['thumbs-up', 'Thumbs Up'], ['way-to-go', 'Way to Go!'], ['big-play', 'Big Play'],
    ['hit', 'Big hit'], ['home-run', 'Home run'], ['strikeout', 'Strikeout'], ['great-catch', 'Great catch'], ['lets-go', "Let's go"],
  ],
  softball: [
    ['thumbs-up', 'Thumbs Up'], ['way-to-go', 'Way to Go!'], ['big-play', 'Big Play'],
    ['big-hit', 'Big hit'], ['home-run', 'Home run'], ['strikeout', 'Strikeout'], ['great-catch', 'Great catch'], ['lets-go', "Let's go"],
  ],
  basketball: [
    ['thumbs-up', 'Thumbs Up'], ['way-to-go', 'Way to Go!'], ['big-play', 'Big Play'],
    ['bucket', 'Bucket'], ['three', 'Three!'], ['and-one', 'And one'], ['big-stop', 'Big stop'], ['lets-go', "Let's go"],
  ],
  football: [
    ['thumbs-up', 'Thumbs Up'], ['way-to-go', 'Way to Go!'], ['big-play', 'Big Play'],
    ['touchdown', 'Touchdown'], ['big-catch', 'Big catch'], ['big-stop', 'Big stop'], ['sack', 'Sack'], ['lets-go', "Let's go"],
  ],
  soccer: [
    ['thumbs-up', 'Thumbs Up'], ['way-to-go', 'Way to Go!'], ['big-play', 'Big Play'],
    ['goal', 'Goal'], ['assist', 'Assist'], ['great-save', 'Great save'], ['big-stop', 'Big stop'], ['lets-go', "Let's go"],
  ],
  volleyball: [
    ['thumbs-up', 'Thumbs Up'], ['way-to-go', 'Way to Go!'], ['big-play', 'Big Play'],
    ['ace', 'Ace'], ['kill', 'Kill'], ['block', 'Block'], ['big-dig', 'Big dig'], ['lets-go', "Let's go"],
  ],
} as const;

type GameSnapshot = {
  id: string;
  sourceEventId?: string;
  liveTapsOnly?: boolean;
  sport: string;
  status: string;
  date: string;
  opponent: string;
  period: number;
  score: number;
  opponentScore: number;
  stats: Record<string, number>;
  trackYards: boolean;
  yardStats: Record<string, number>;
  events: unknown[];
};

type TrackerShare = {
  shareToken: string;
  sourceEventId?: string;
  liveTapsOnly?: boolean;
  liveTapsEnded?: boolean;
  revision: number;
  athleteName: string;
  teamName: string;
  game: GameSnapshot;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  canManage: boolean;
};

type FixtureState = {
  shares: TrackerShare[];
  activeShareToken: string | null;
  taps: Array<{ gameId: string; cheerKey: string }>;
};

type FixtureAccessLink = {
  id: string;
  inviteToken: string;
  accessToken: string;
  createdAt: string;
  revoked: boolean;
};

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type,x-test-user',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Content-Type': 'application/json',
  });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any> : {};
}

function makeFixtureServer() {
  const state: FixtureState = { shares: [], activeShareToken: null, taps: [] };
  const historySaves = { beforeSave: async () => {} };
  const accessLinks: FixtureAccessLink[] = [];
  let inviteSport: keyof typeof expectedLiveTapCheers = 'basketball';
  let invitePaused = false;
  let inviteMissing = false;
  const liveTapsSummary = (activeShare: TrackerShare | undefined) => ({
    active: Boolean(activeShare),
    gameId: activeShare?.game.id ?? null,
    cheers: expectedLiveTapCheers[inviteSport].map(([key, label]) => ({
      key,
      label,
      emoji: '👏',
      count: activeShare
        ? state.taps.filter((tap) => tap.gameId === activeShare.game.id && tap.cheerKey === key).length
        : 0,
    })),
    seasonCheers: expectedLiveTapCheers[inviteSport].map(([key, label]) => ({
      key,
      label,
      emoji: '👏',
      count: state.taps.filter((tap) => tap.cheerKey === key).length,
    })),
  });
  const server = createServer(async (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'content-type,x-test-user',
        'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      });
      response.end();
      return;
    }

    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      const path = decodeURIComponent(url.pathname);
      const method = request.method || 'GET';
      const isOwner = request.headers['x-test-user'] === ownerId;

      if (path === '/__fixture/state' && method === 'GET') {
        json(response, 200, state);
        return;
      }
      if (path === '/__fixture/access-links' && method === 'GET') {
        json(response, 200, accessLinks.filter((link) => !link.revoked).map(({ id, createdAt }) => ({ id, createdAt })));
        return;
      }
      if (path === '/__fixture/player-showcase' && method === 'POST') {
        invitePaused = url.searchParams.get('paused') === 'true';
        inviteMissing = url.searchParams.get('missing') === 'true';
        json(response, 200, { paused: invitePaused, missing: inviteMissing });
        return;
      }
      if (path === '/__fixture/sport' && method === 'POST') {
        const body = await readJson(request);
        if (!Object.prototype.hasOwnProperty.call(expectedLiveTapCheers, body.sport)) {
          json(response, 400, { error: 'Unsupported fixture sport' });
          return;
        }
        inviteSport = body.sport as keyof typeof expectedLiveTapCheers;
        json(response, 200, { sport: inviteSport });
        return;
      }
      if (path === '/api/account/access' && method === 'GET') {
        json(response, 200, {
          accessMode: 'full',
          role: 'fan',
          usage: { hypeCards: 1, scheduleEvents: 1, lineups: 0 },
          remaining: { hypeCards: 4, scheduleEvents: 24, lineups: 3 },
          limits: { hypeCards: 5, scheduleEvents: 25, lineups: 3 },
          paid: false,
          storage: { usedBytes: 0, limitBytes: 104857600 },
        });
        return;
      }
      if (path === '/api/supporter-photo' && method === 'GET') {
        response.writeHead(404, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'content-type,x-test-user',
          'Content-Type': 'application/json',
        });
        response.end(JSON.stringify({ error: 'No supporter photo' }));
        return;
      }
      if (path === '/api/projects' && method === 'GET') {
        json(response, 200, []);
        return;
      }
      if (path === '/api/projects' && method === 'POST') {
        const body = await readJson(request);
        await historySaves.beforeSave();
        json(response, 201, {
          id: 'browser-stat-tracker-project',
          name: body.name || 'Stat Tracker',
          project: body.project,
          revision: 1,
          updatedAt: new Date().toISOString(),
        });
        return;
      }
      if (path === '/api/stat-tracker-shares' && method === 'GET') {
        json(response, 200, isOwner ? state.shares : []);
        return;
      }
      if (path === '/api/stat-tracker-shares' && method === 'POST') {
        if (!isOwner) {
          json(response, 401, { error: 'Sign in required' });
          return;
        }
        const body = await readJson(request);
        const game = { ...body.game };
        const sourceEventId = game.sourceEventId;
        const liveTapsOnly = game.liveTapsOnly;
        delete game.sourceEventId;
        delete game.liveTapsOnly;
        const now = new Date().toISOString();
        const share: TrackerShare = {
          ...body,
          game,
          ...(typeof sourceEventId === 'string' ? { sourceEventId } : {}),
          ...(liveTapsOnly === true ? { liveTapsOnly: true } : {}),
          shareToken: `00000000-0000-4000-8000-${String(state.shares.length + 1).padStart(12, '0')}`,
          revision: 1,
          createdAt: now,
          updatedAt: now,
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          canManage: true,
        };
        state.shares.push(share);
        json(response, 201, share);
        return;
      }
      if (path.startsWith('/api/stat-tracker-shares/') && method === 'PATCH') {
        if (!isOwner) {
          json(response, 401, { error: 'Sign in required' });
          return;
        }
        const shareToken = path.slice('/api/stat-tracker-shares/'.length);
        const share = state.shares.find((candidate) => candidate.shareToken === shareToken);
        if (!share) {
          json(response, 404, { error: 'Share not found' });
          return;
        }
        const body = await readJson(request);
        const game = { ...body.game };
        const sourceEventId = game.sourceEventId;
        const liveTapsOnly = game.liveTapsOnly;
        const liveTapsEnded = share.liveTapsEnded;
        delete game.sourceEventId;
        delete game.liveTapsOnly;
        if (body.expectedRevision !== share.revision) {
          json(response, 409, { error: 'The share has changed', current: share });
          return;
        }
        Object.assign(share, {
          athleteName: body.athleteName,
          teamName: body.teamName,
          game,
          sourceEventId,
          liveTapsOnly,
          ...(liveTapsEnded ? { liveTapsEnded: true } : {}),
          revision: share.revision + 1,
          updatedAt: new Date().toISOString(),
        });
        if (share.game.status === 'final' && state.activeShareToken === shareToken) {
          state.activeShareToken = null;
        }
        json(response, 200, share);
        return;
      }
      if (path === '/api/athlete-invites' && method === 'GET') {
        json(response, 200, isOwner && !inviteMissing ? [{
          inviteToken,
          athleteName: 'Alexandria Montgomery-Williams',
          teamName: 'Northside Comets',
          sport: inviteSport,
          paused: invitePaused,
          liveTrackerShareToken: state.activeShareToken,
        }] : []);
        return;
      }
      const accessLinksMatch = path.match(/^\/api\/athlete-invites\/([^/]+)\/live-taps\/access-links(?:\/([^/]+))?$/);
      if (accessLinksMatch && method === 'GET') {
        json(response, 200, isOwner
          ? accessLinks.filter((link) => link.inviteToken === accessLinksMatch[1] && !link.revoked)
            .map(({ id, createdAt }) => ({ id, createdAt }))
          : []);
        return;
      }
      if (accessLinksMatch && method === 'POST') {
        if (!isOwner) {
          json(response, 401, { error: 'Sign in required' });
          return;
        }
        const created: FixtureAccessLink = {
          id: `00000000-0000-4000-8000-${String(accessLinks.length + 1).padStart(12, '0')}`,
          inviteToken: accessLinksMatch[1]!,
          accessToken: accessLinks.length ? replacementFamilyQrToken : familyQrToken,
          createdAt: new Date().toISOString(),
          revoked: false,
        };
        accessLinks.push(created);
        json(response, 201, { id: created.id, accessToken: created.accessToken, createdAt: created.createdAt });
        return;
      }
      if (accessLinksMatch && method === 'DELETE') {
        if (!isOwner) {
          json(response, 401, { error: 'Sign in required' });
          return;
        }
        const access = accessLinks.find((link) => link.id === accessLinksMatch[2] && link.inviteToken === accessLinksMatch[1]);
        if (!access) {
          json(response, 404, { error: 'Family QR access not found' });
          return;
        }
        access.revoked = true;
        response.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
        response.end();
        return;
      }
      const startMatch = path.match(/^\/api\/athlete-invites\/([^/]+)\/live$/);
      if (startMatch && method === 'POST') {
        if (!isOwner) {
          json(response, 401, { error: 'Sign in required' });
          return;
        }
        const body = await readJson(request);
        const share = state.shares.find((candidate) => candidate.shareToken === body.shareToken);
        if (!share || share.game.status !== 'live') {
          json(response, 404, { error: 'No live tracker share' });
          return;
        }
        state.activeShareToken = share.shareToken;
        json(response, 201, {
          shareToken: share.shareToken,
          gameId: share.game.id,
          expiresAt: share.expiresAt,
        });
        return;
      }
      if (startMatch && method === 'DELETE') {
        if (!isOwner) {
          json(response, 401, { error: 'Sign in required' });
          return;
        }
        const share = state.shares.find((candidate) => candidate.shareToken === state.activeShareToken);
        if (share?.liveTapsOnly) {
          share.liveTapsOnly = false;
          share.liveTapsEnded = true;
          share.revision += 1;
          share.updatedAt = new Date().toISOString();
        } else if (share) {
          state.shares = state.shares.filter((candidate) => candidate.shareToken !== share.shareToken);
        }
        state.activeShareToken = null;
        response.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
        response.end();
        return;
      }
      const fanMatch = path.match(/^\/api\/athlete-invites\/([^/]+)\/fan$/);
      if (fanMatch && method === 'GET') {
        const activeShare = state.shares.find((share) => share.shareToken === state.activeShareToken);
        const finalShare = state.shares.find((share) => share.game.status === 'final');
        const finalGame = finalShare?.game;
        const invite = {
          inviteToken,
          hypesEnabled: true,
          athleteName: 'Alexandria Montgomery-Williams',
          teamName: 'Northside Comets',
          seasonName: 'Fall 2026',
          seasonEndsAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          timezone: 'America/Los_Angeles',
          sport: inviteSport,
          photoUrl: null,
          hypeCard: null,
          videos: [],
          mediaItems: [],
          stats: finalGame && finalShare ? {
            athleteName: finalShare.athleteName,
            sport: 'basketball',
            gamesPlayed: 1,
            score: finalGame.score,
            record: {
              wins: Number(finalGame.score > finalGame.opponentScore),
              losses: Number(finalGame.score < finalGame.opponentScore),
              ties: Number(finalGame.score === finalGame.opponentScore),
              gamesPlayed: 1,
            },
            games: [{
              date: finalGame.date,
              opponent: finalGame.opponent,
              score: finalGame.score,
              opponentScore: finalGame.opponentScore,
              scoreRecorded: true,
              stats: finalGame.stats,
              athleteStats: { 'two-point': 1 },
            }],
            stats: finalGame.stats,
            updatedAt: finalShare.updatedAt,
          } : null,
          scheduleEvents: [],
          showEvents: false,
          events: [],
          replies: [],
          liveScoreboard: activeShare ? {
            score: activeShare.game.score,
            opponentScore: activeShare.game.opponentScore,
            opponent: activeShare.game.opponent,
            status: activeShare.game.status,
            period: activeShare.game.period,
            athleteName: activeShare.athleteName,
            teamName: activeShare.teamName,
          } : null,
          liveTaps: liveTapsSummary(activeShare),
          updatedAt: new Date().toISOString(),
        };
        json(response, 200, invite);
        return;
      }
      const tapMatch = path.match(/^\/api\/athlete-invites\/([^/]+)\/live-taps$/);
      if (tapMatch && method === 'POST') {
        const body = await readJson(request);
        const activeShare = state.shares.find((share) => share.shareToken === state.activeShareToken);
        const validAccessLink = accessLinks.some((link) => (
          link.inviteToken === tapMatch[1] && link.accessToken === body.accessToken && !link.revoked
        ));
        const legacyFixtureFamilyToken = accessLinks.length === 0 && body.accessToken === familyQrToken;
        if (!isOwner && !validAccessLink && !legacyFixtureFamilyToken) {
          json(response, 403, { error: 'Family QR access required' });
          return;
        }
        if (!activeShare) {
          json(response, 409, { error: 'Game Day Live is not active' });
          return;
        }
        if (!expectedLiveTapCheers[inviteSport].some(([key]) => key === body.cheerKey)) {
          json(response, 400, { error: 'Choose one of the available cheers for this sport.' });
          return;
        }
        state.taps.push({ gameId: activeShare.game.id, cheerKey: body.cheerKey });
        json(response, 201, liveTapsSummary(activeShare));
        return;
      }

      json(response, 404, { error: `Fixture route not found: ${method} ${path}` });
    } catch (error) {
      json(response, 500, { error: error instanceof Error ? error.message : 'Fixture request failed' });
    }
  });
  return { server, state, historySaves };
}

async function availablePort() {
  const server = createServer();
  const port = await new Promise<number>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') reject(new Error('Expected a TCP port'));
      else done(address.port);
    });
  });
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

test('both owner Start game actions publish updated HYPE Card score; family taps remain private and close at final', { concurrency: false }, async () => {
  const apiPort = await availablePort();
  const vitePort = await availablePort();
  const debugPort = await availablePort();
  const { server: apiServer, historySaves, state } = makeFixtureServer();
  let releaseHistorySave = () => {};
  await new Promise<void>((done, reject) => {
    apiServer.once('error', reject);
    apiServer.listen(apiPort, '127.0.0.1', () => done());
  });
  let vite: ChildProcess | undefined;
  let browser: ChildProcess | undefined;
  let connection: DevToolsConnection | undefined;
  let tempDirectory: string | undefined;
  const pages: BrowserPage[] = [];
  const browserContexts: string[] = [];
  let viteMonitor: ReturnType<typeof monitorProcess> | undefined;
  let browserMonitor: ReturnType<typeof monitorProcess> | undefined;

  try {
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const viteOrigin = `http://127.0.0.1:${vitePort}`;
    vite = spawn('pnpm', ['exec', 'vite', '--config', 'vite.account-lifecycle-browser.config.ts', '--host', '127.0.0.1'], {
      cwd: appDirectory,
      env: { ...process.env, PORT: String(vitePort), BASE_PATH: '/', REPL_ID: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    viteMonitor = monitorProcess(vite, 'Game Day Live Vite');
    await waitForUrl(`${viteOrigin}/athlete-live-start-browser-test.html`, 30_000, viteMonitor);

    tempDirectory = await mkdtemp(resolve(tmpdir(), 'pixl-athlete-live-start-'));
    browser = spawn(chromiumPath, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${tempDirectory}`, 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    browserMonitor = monitorProcess(browser, 'Chromium');
    await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`, 30_000, browserMonitor);
    const { webSocketDebuggerUrl } = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
      .then((response) => response.json() as Promise<{ webSocketDebuggerUrl: string }>);
    connection = await DevToolsConnection.connect(webSocketDebuggerUrl, browserMonitor.diagnostics);

    const appUrl = (page: 'tracker' | 'inline' | 'fan' | 'live-taps', options: {
      owner?: boolean;
      family?: boolean | string;
      sport?: keyof typeof expectedLiveTapCheers;
      eventId?: string;
      preserveTrackerStorage?: boolean;
    } = {}) => {
      const params = new URLSearchParams({ api: apiOrigin, page });
      if (options.owner) params.set('viewer', ownerId);
      if (options.sport) params.set('sport', options.sport);
      if (options.eventId) params.set('eventId', options.eventId);
      if (options.preserveTrackerStorage) params.set('preserveTrackerStorage', '1');
      const token = typeof options.family === 'string' ? options.family : familyQrToken;
      return `${viteOrigin}/athlete-live-start-browser-test.html?${params}${options.family ? `#live-taps=${token}` : ''}`;
    };
    const open = async (
      page: 'tracker' | 'inline' | 'fan' | 'live-taps',
      options: {
        owner?: boolean;
        family?: boolean | string;
        sport?: keyof typeof expectedLiveTapCheers;
        eventId?: string;
        preserveTrackerStorage?: boolean;
        browserContextId?: string;
        beforeDocumentScript?: string;
      } = {},
    ) => {
      const browserPage = await openPage(connection!, appUrl(page, options), {
        viewport: { width: 1365, height: 940 },
        ...(options.browserContextId ? { browserContextId: options.browserContextId } : {}),
        ...(options.beforeDocumentScript ? { beforeDocumentScript: options.beforeDocumentScript } : {}),
      });
      pages.push(browserPage);
      return browserPage.sessionId;
    };
    const createBrowserContext = async () => {
      const context = await connection!.send<{ browserContextId: string }>('Target.createBrowserContext', {});
      browserContexts.push(context.browserContextId);
      return context.browserContextId;
    };
    const fixtureState = () => fetch(`${apiOrigin}/__fixture/state`).then((response) => (
      response.json() as Promise<FixtureState>
    ));
    const click = (session: string, testId: string) => connection!.evaluate(
      `document.querySelector('[data-testid="${testId}"]')?.click()`,
      session,
    );
    const waitUi = (session: string, expression: string) => waitFor(
      connection!,
      session,
      expression,
      Boolean,
      20_000,
    );
    const close = async (session: string) => {
      const page = pages.find((candidate) => candidate.sessionId === session);
      if (page) {
        await connection!.send('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined);
      }
    };

    const tracker = await open('tracker', { owner: true });
    await waitUi(tracker, `Boolean(document.querySelector('[data-testid="button-use-upcoming-game"]'))`);
    assert.deepEqual(await fixtureState(), { shares: [], activeShareToken: null, taps: [] },
      'opening a scheduled game must not create a public Game Day Live session');
    await click(tracker, 'button-use-upcoming-game');
    await waitUi(tracker, `Boolean(document.querySelector('[data-testid="button-confirm-start-game"]'))`);
    await click(tracker, 'button-confirm-start-game');
    await waitUi(tracker, `Boolean(document.querySelector('[data-testid="live-tracker-scoreboard"]'))`);
    await waitUi(tracker, `document.querySelector('[role="status"]')?.textContent?.includes('Game Day Live is active')`);
    const publicCard = await open('fan');
    await waitUi(publicCard, `Boolean(document.querySelector('[data-testid="button-living-card-stats"]'))`);
    await waitUi(publicCard, `document.querySelector('[data-testid="button-living-card-stats"]')?.classList.contains('living-card-control-live') && document.querySelector('[data-testid="button-living-card-live-taps"]')?.classList.contains('living-card-control-live')`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="button-living-card-stats"]')?.getAttribute('aria-label')`,
      publicCard,
    ), 'Stats, Live scoreboard available');
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="button-living-card-live-taps"]')?.getAttribute('aria-label')`,
      publicCard,
    ), 'Live Taps, Game Day Live is active');
    await click(publicCard, 'button-living-card-stats');
    await waitUi(publicCard, `document.querySelector('[data-testid="fan-card-live-scoreboard"]')?.textContent?.includes('0–0')`);
    await click(tracker, 'live-stat-two-point');
    await waitUi(tracker, `document.querySelector('[data-testid="live-tracker-score-card-athlete"]')?.textContent?.includes('2')`);
    const fullGameState = await (async () => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const current = await fixtureState();
        if (current.activeShareToken && current.shares[0]?.game.score === 2
          && current.shares[0]?.game.stats['two-point'] === 1) return current;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      }
      return fixtureState();
    })();
    assert.equal(fullGameState.shares.length, 1);
    assert.equal(fullGameState.shares[0]?.game.stats['two-point'], 1);
    assert.equal(fullGameState.activeShareToken, fullGameState.shares[0]?.shareToken);
    await waitUi(publicCard, `document.querySelector('[data-testid="fan-card-live-scoreboard"]')?.textContent?.includes('2–0')`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="fan-card-live-scoreboard"]')?.textContent?.includes('View only')`,
      publicCard,
    ), true);
    await click(publicCard, 'button-living-card-live-taps');
    await waitUi(publicCard, `Boolean(document.querySelector('[data-testid="live-taps-family-link-required"]'))`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="button-live-tap-bucket"]')?.disabled`,
      publicCard,
    ), true, 'the public card must not enable family cheers');
    const publicTapAttempt = await fetch(`${apiOrigin}/api/athlete-invites/${inviteToken}/live-taps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cheerKey: 'bucket' }),
    });
    assert.equal(publicTapAttempt.status, 403, 'the public HYPE Card link cannot send a cheer');
    await close(publicCard);

    const familyCard = await open('fan', { family: true });
    await waitUi(familyCard, `Boolean(document.querySelector('[data-testid="button-living-card-live-taps"]'))`);
    await click(familyCard, 'button-living-card-live-taps');
    await waitUi(familyCard, `document.querySelector('[data-testid="button-live-tap-bucket"]')?.disabled === false`);
    await click(familyCard, 'button-live-tap-bucket');
    await waitUi(familyCard, `document.querySelector('[data-testid="text-live-tap-total"]')?.textContent === '1'`);
    assert.equal((await fixtureState()).taps.length, 1, 'a valid family QR link can send a cheer');

    const pendingHistorySave = new Promise<void>((resolve) => { releaseHistorySave = resolve; });
    historySaves.beforeSave = () => pendingHistorySave;
    await click(tracker, 'button-end-live-game');
    await waitUi(tracker, `Boolean(document.querySelector('[data-testid="button-confirm-end-live-game"]'))`);
    await click(tracker, 'button-confirm-end-live-game');
    const closedFullGame = await (async () => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const current = await fixtureState();
        if (current.activeShareToken === null && current.shares[0]?.game.status === 'final') return current;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      }
      return fixtureState();
    })();
    assert.equal(closedFullGame.activeShareToken, null, 'finalizing closes Game Day Live');
    assert.equal(closedFullGame.shares[0]?.game.status, 'final', 'recipients receive the final state while the separate cloud-history save is still pending');
    releaseHistorySave();
    historySaves.beforeSave = async () => {};
    assert.equal(closedFullGame.taps.length, 1, 'finalizing keeps earlier family taps');
    await close(familyCard);
    const finalCard = await open('fan');
    await waitUi(finalCard, `Boolean(document.querySelector('[data-testid="button-living-card-stats"]'))`);
    await waitUi(finalCard, `!document.querySelector('[data-testid="button-living-card-stats"]')?.classList.contains('living-card-control-live') && !document.querySelector('[data-testid="button-living-card-live-taps"]')?.classList.contains('living-card-control-live')`);
    await click(finalCard, 'button-living-card-stats');
    await waitUi(finalCard, `document.querySelector('[data-testid="fan-card-live-scoreboard"]') === null`);
    await waitUi(finalCard, `document.querySelector('[data-testid="living-card-selected-game"]')?.textContent?.includes('FINAL')`);
    const finalRecapText = await connection.evaluate<string>(
      'document.querySelector("[data-testid=\\"living-card-selected-game\\"]")?.textContent || ""',
      finalCard,
    );
    assert.match(finalRecapText, /FINAL/);
    assert.match(finalRecapText, /Combined team stats/);
    assert.match(finalRecapText, /individual stats/);
    await click(finalCard, 'button-living-card-live-taps');
    await waitUi(finalCard, `Boolean(document.querySelector('[data-testid="live-taps-not-active"]'))`);
    await close(finalCard);
    await close(tracker);

    const inline = await open('inline', { owner: true });
    await waitUi(inline, `Boolean(document.querySelector('[data-testid="inline-tracker-ready"]'))`);
    const beforeInlineStart = await fixtureState();
    assert.equal(beforeInlineStart.shares.length, 1);
    assert.equal(beforeInlineStart.activeShareToken, null);
    assert.equal(beforeInlineStart.taps.length, 1,
      'opening the inline scheduled tracker must not start another public session or remove earlier taps');
    await click(inline, 'button-inline-start-game');
    await waitUi(inline, `Boolean(document.querySelector('[data-testid="game-on-inline-scoreboard"]'))`);
    await waitUi(inline, `document.querySelector('[role="status"]')?.textContent?.includes('Game Day Live is active')`);
    const inlinePublicCard = await open('fan');
    await waitUi(inlinePublicCard, `Boolean(document.querySelector('[data-testid="button-living-card-stats"]'))`);
    await click(inlinePublicCard, 'button-living-card-stats');
    await waitUi(inlinePublicCard, `document.querySelector('[data-testid="fan-card-live-scoreboard"]')?.textContent?.includes('0–0')`);
    await click(inline, 'button-inline-score-athlete-increase');
    await click(inline, 'button-tap-stat-scheduled-inline-game-two-point-athlete');
    await waitUi(inline, `document.querySelector('[data-testid="game-on-inline-score-value-athlete"]')?.textContent === '3'`);
    const inlineState = await (async () => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const current = await fixtureState();
        const activeShare = current.shares.find((share) => share.shareToken === current.activeShareToken);
        if (activeShare?.game.score === 3 && activeShare.game.stats['two-point'] === 1) return current;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      }
      return fixtureState();
    })();
    assert.equal(inlineState.shares.length, 2);
    const activeInlineShare = inlineState.shares.find((share) => share.shareToken === inlineState.activeShareToken);
    assert.equal(activeInlineShare?.game.score, 3);
    assert.equal(activeInlineShare?.game.stats['two-point'], 1);
    await waitUi(inlinePublicCard, `document.querySelector('[data-testid="fan-card-live-scoreboard"]')?.textContent?.includes('3–0')`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="fan-card-live-scoreboard"]')?.textContent?.includes('View only')`,
      inlinePublicCard,
    ), true);
    await close(inlinePublicCard);

    const inlineFamilyCard = await open('fan', { family: true });
    await waitUi(inlineFamilyCard, `Boolean(document.querySelector('[data-testid="button-living-card-live-taps"]'))`);
    await click(inlineFamilyCard, 'button-living-card-live-taps');
    await waitUi(inlineFamilyCard, `document.querySelector('[data-testid="button-live-tap-bucket"]')?.disabled === false`);
    await click(inlineFamilyCard, 'button-live-tap-bucket');
    await waitUi(inlineFamilyCard, `document.querySelector('[data-testid="text-live-tap-total"]')?.textContent === '1'`);
    const inlineTapState = await fixtureState();
    assert.equal(inlineTapState.taps.length, 2);

    await click(inline, 'button-inline-end-game');
    await waitUi(inline, `Boolean(document.querySelector('[data-testid="button-inline-confirm-end-game"]'))`);
    await click(inline, 'button-inline-confirm-end-game');
    const closedInlineGame = await (async () => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const current = await fixtureState();
        const inlineShare = current.shares.find((share) => share.shareToken === activeInlineShare?.shareToken);
        if (current.activeShareToken === null && inlineShare?.game.status === 'final') return current;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      }
      return fixtureState();
    })();
    assert.equal(closedInlineGame.activeShareToken, null);
    assert.equal(closedInlineGame.taps.length, 2, 'finalizing the inline game preserves taps from both games');
    await close(inlineFamilyCard);
    const inlineFinalCard = await open('fan');
    await waitUi(inlineFinalCard, `Boolean(document.querySelector('[data-testid="button-living-card-stats"]'))`);
    await click(inlineFinalCard, 'button-living-card-stats');
    await waitUi(inlineFinalCard, `document.querySelector('[data-testid="fan-card-live-scoreboard"]') === null`);
    await click(inlineFinalCard, 'button-living-card-live-taps');
    await waitUi(inlineFinalCard, `Boolean(document.querySelector('[data-testid="live-taps-not-active"]'))`);
    await close(inlineFinalCard);

    const liveTapsOnly = await open('live-taps', { owner: true });
    await connection.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    }, liveTapsOnly);
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="button-start-live-taps-only"]'))`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="event-card-live-taps"]')?.querySelector('[data-testid^="button-tap-stat-"]') === null`,
      liveTapsOnly,
    ), true, 'the Live Taps-only card must not render stat-entry controls');
    await click(liveTapsOnly, 'button-start-live-taps-only');
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="status-live-taps-only"]')?.textContent?.includes('Game Day Live is on')`);
    let liveTapsOnlyState = await fixtureState();
    assert.equal(liveTapsOnlyState.shares.length, 3);
    const liveTapsOnlyShare = liveTapsOnlyState.shares.find((share) => share.shareToken === liveTapsOnlyState.activeShareToken);
    assert.ok(liveTapsOnlyShare, 'Live Taps-only creates and activates a Game Day Live share');
    assert.equal(liveTapsOnlyShare.game.score, 0);
    assert.equal(liveTapsOnlyShare.game.opponentScore, 0);
    assert.ok(Object.values(liveTapsOnlyShare.game.stats).every((value) => value === 0));
    assert.equal(liveTapsOnlyShare.game.events.length, 0);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="button-owner-live-tap-bucket"]')?.disabled === false`);
    await click(liveTapsOnly, 'button-owner-live-tap-bucket');
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="text-owner-live-tap-count-bucket"]')?.textContent === '1'`);
    liveTapsOnlyState = await fixtureState();
    assert.equal(liveTapsOnlyState.taps.length, 3, 'the owner can send a cheer directly without creating or scanning a QR');
    assert.equal(liveTapsOnlyState.taps.at(-1)?.gameId, liveTapsOnlyShare.game.id);
    assert.ok(Object.values(liveTapsOnlyShare.game.stats).every((value) => value === 0), 'an owner cheer does not write player stats');
    assert.equal(await connection.evaluate(
      `localStorage.getItem('leaguematrix-stat-tracker-active-game:workspace-journey')`,
      liveTapsOnly,
    ), null, 'Live Taps-only must not create a Stat Tracker game in local storage');
    await click(liveTapsOnly, 'button-create-event-card-live-tap-qr');
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="img-event-card-live-taps-qr"]')?.src.startsWith('data:image/png;base64,'))`);
    const originalQrDataUrl = await connection.evaluate<string>(
      `document.querySelector('[data-testid="img-event-card-live-taps-qr"]')?.src || ''`,
      liveTapsOnly,
    );
    const originalAccessLinks = await fetch(`${apiOrigin}/__fixture/access-links`)
      .then((response) => response.json() as Promise<Array<{ id: string; createdAt: string }>>);
    assert.equal(originalAccessLinks.length, 1, 'the Event Card creates private, revocable family QR access');
    const liveTapsStorage = await connection.evaluate<string>('JSON.stringify(Object.entries(localStorage))', liveTapsOnly);
    assert.doesNotMatch(liveTapsStorage, new RegExp(familyQrToken), 'raw family QR tokens are not persisted in local storage');

    await connection.evaluate(
      `for (const key of Object.keys(localStorage)) if (key.startsWith('leaguematrix-live-taps-only:')) localStorage.removeItem(key)`,
      liveTapsOnly,
    );
    await connection.send('Page.navigate', { url: 'about:blank' }, liveTapsOnly);
    await connection.send('Page.navigate', { url: appUrl('live-taps', { owner: true }) }, liveTapsOnly);
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="button-recover-live-taps"]'))`);
    await click(liveTapsOnly, 'button-recover-live-taps');
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="status-live-taps-only"]')?.textContent?.includes('Game Day Live is on')`);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="text-event-card-live-taps-active-qr-note"]')?.textContent?.includes('1 active family QR code remains valid when you leave this Event Card')`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="text-owner-live-tap-count-bucket"]')?.textContent === '1'`,
      liveTapsOnly,
    ), true, 'recovery keeps the cheer history attached to the active game');
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="img-event-card-live-taps-qr"]') === null`,
      liveTapsOnly,
    ), true, 'reopening does not restore or expose the one-time raw token');
    await click(liveTapsOnly, 'button-create-event-card-live-tap-qr');
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="img-event-card-live-taps-qr"]')?.src.startsWith('data:image/png;base64,') && document.querySelector('[data-testid="img-event-card-live-taps-qr"]')?.src !== ${JSON.stringify(originalQrDataUrl)})`);
    await waitUi(liveTapsOnly, `document.querySelectorAll('[data-testid^="button-revoke-event-card-live-tap-qr-"]').length === 2`);
    const replacementLinks = await fetch(`${apiOrigin}/__fixture/access-links`)
      .then((response) => response.json() as Promise<Array<{ id: string; createdAt: string }>>);
    assert.equal(replacementLinks.length, 2, 'creating a replacement leaves the earlier QR active');

    const ownerLiveTapsLayout = await connection.evaluate<{
      panelWidth: number;
      panelScrollWidth: number;
      cheerButtonHeight: number;
      ownerBoardVisible: boolean;
      familyQrVisible: boolean;
    }>(`(() => {
      const panel = document.querySelector('[data-testid="event-card-live-taps"]');
      const cheerButton = panel?.querySelector('[data-testid="button-owner-live-tap-bucket"]');
      const qr = panel?.querySelector('[data-testid="img-event-card-live-taps-qr"]');
      if (!(panel instanceof HTMLElement) || !(cheerButton instanceof HTMLElement) || !(qr instanceof HTMLImageElement)) {
        throw new Error('The owner cheer board or family QR is missing from the Event Card');
      }
      return {
        panelWidth: panel.clientWidth,
        panelScrollWidth: panel.scrollWidth,
        cheerButtonHeight: cheerButton.getBoundingClientRect().height,
        ownerBoardVisible: Boolean(cheerButton.getClientRects().length),
        familyQrVisible: Boolean(qr.getClientRects().length),
      };
    })()`, liveTapsOnly);
    assert.ok(ownerLiveTapsLayout.panelScrollWidth <= ownerLiveTapsLayout.panelWidth + 1, 'the quick-cheer controls and QR fit without horizontal scrolling on a phone');
    assert.ok(ownerLiveTapsLayout.cheerButtonHeight >= 44, 'owner cheer buttons meet the phone touch-target minimum');
    assert.equal(ownerLiveTapsLayout.ownerBoardVisible && ownerLiveTapsLayout.familyQrVisible, true, 'the owner can see both quick cheers and the family QR in the same Live Taps panel');
    const liveTapsFamilyCard = await open('fan', { family: true });
    await waitUi(liveTapsFamilyCard, `Boolean(document.querySelector('[data-testid="button-living-card-live-taps"]'))`);
    await click(liveTapsFamilyCard, 'button-living-card-live-taps');
    await waitUi(liveTapsFamilyCard, `document.querySelector('[data-testid="button-live-tap-bucket"]')?.disabled === false`);
    await click(liveTapsFamilyCard, 'button-live-tap-bucket');
    await waitUi(liveTapsFamilyCard, `document.querySelector('[data-testid="text-live-tap-total"]')?.textContent === '2'`);
    assert.equal((await fixtureState()).taps.length, 4, 'owner and family cheers are both saved to the same active game tally');
    await connection.send('Page.bringToFront', {}, liveTapsOnly);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="text-owner-live-tap-count-bucket"]')?.textContent === '2'`);
    await close(liveTapsFamilyCard);

    await fetch(`${apiOrigin}/__fixture/player-showcase?paused=true`, { method: 'POST' });
    await connection.evaluate('window.__refreshLiveTapsInviteList()', liveTapsOnly);
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="link-resume-live-taps-showcase"]'))`);
    assert.match(await connection.evaluate(
      `document.querySelector('[data-testid="link-resume-live-taps-showcase"]')?.textContent || ''`,
      liveTapsOnly,
    ), /Open Player Showcase to resume/, 'a paused Showcase gives the owner a direct recovery link');

    await fetch(`${apiOrigin}/__fixture/player-showcase?paused=false&missing=true`, { method: 'POST' });
    await connection.evaluate('window.__refreshLiveTapsInviteList()', liveTapsOnly);
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="link-recover-live-taps-showcase"]'))`);
    assert.match(await connection.evaluate(
      `document.querySelector('[data-testid="link-recover-live-taps-showcase"]')?.textContent || ''`,
      liveTapsOnly,
    ), /Open Player Showcase/, 'an unavailable Showcase has a direct recovery link');

    await fetch(`${apiOrigin}/__fixture/player-showcase?paused=false&missing=false`, { method: 'POST' });
    await connection.evaluate('window.__refreshLiveTapsInviteList()', liveTapsOnly);
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="button-revoke-event-card-live-tap-qr-00000000-0000-4000-8000-000000000001"]'))`);
    await click(liveTapsOnly, `button-revoke-event-card-live-tap-qr-${originalAccessLinks[0]!.id}`);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="notice-event-card-live-taps"]')?.textContent?.includes('revoked')`);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="text-event-card-live-taps-active-qr-note"]')?.textContent?.includes('1 active family QR code remains')`);
    const linksAfterRevocation = await fetch(`${apiOrigin}/__fixture/access-links`)
      .then((response) => response.json() as Promise<Array<{ id: string; createdAt: string }>>);
    assert.deepEqual(linksAfterRevocation.map(({ id }) => id), [replacementLinks[1]!.id],
      'revoking an older QR leaves the replacement active');

    const replacementFamilyCard = await open('fan', { family: replacementFamilyQrToken });
    await waitUi(replacementFamilyCard, `Boolean(document.querySelector('[data-testid="button-living-card-live-taps"]'))`);
    await click(replacementFamilyCard, 'button-living-card-live-taps');
    await waitUi(replacementFamilyCard, `document.querySelector('[data-testid="button-live-tap-bucket"]')?.disabled === false`);
    await click(replacementFamilyCard, 'button-live-tap-bucket');
    await waitUi(replacementFamilyCard, `document.querySelector('[data-testid="text-live-tap-total"]')?.textContent === '3'`);
    assert.equal((await fixtureState()).taps.length, 5, 'the replacement QR can still add cheers after the older QR is revoked');
    await close(replacementFamilyCard);
    await click(liveTapsOnly, `button-revoke-event-card-live-tap-qr-${replacementLinks[1]!.id}`);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="notice-event-card-live-taps"]')?.textContent?.includes('revoked')`);
    assert.equal((await fetch(`${apiOrigin}/__fixture/access-links`).then((response) => response.json() as Promise<unknown[]>)).length, 0,
      'each family QR can be revoked independently');
    await click(liveTapsOnly, 'button-end-live-taps-only');
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="dialog-confirm-end-live-taps"]'))`);
    await click(liveTapsOnly, 'button-cancel-end-live-taps');
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="dialog-confirm-end-live-taps"]') === null`);
    assert.equal((await fixtureState()).activeShareToken, liveTapsOnlyShare.shareToken,
      'canceling confirmation leaves Live Taps active');
    await click(liveTapsOnly, 'button-end-live-taps-only');
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="dialog-confirm-end-live-taps"]'))`);
    await click(liveTapsOnly, 'button-confirm-end-live-taps');
    await waitUi(liveTapsOnly, `Boolean(document.querySelector('[data-testid="live-taps-ended"]'))`);
    await waitUi(liveTapsOnly, `document.querySelector('[data-testid="event-card-live-taps-season-record"]')?.textContent?.includes('5')`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="button-start-live-taps-only"]') === null && Boolean(document.querySelector('[data-testid="link-event-card-stat-tracker"]'))`,
      liveTapsOnly,
    ), true, 'ending hides Live Taps for this Event Card and keeps Stat Tracker available');
    liveTapsOnlyState = await fixtureState();
    assert.equal(liveTapsOnlyState.activeShareToken, null, 'ending Live Taps-only closes the live family cheer session');
    const endedLiveTapsOnlyShare = liveTapsOnlyState.shares.find((share) => share.shareToken === liveTapsOnlyShare?.shareToken);
    assert.equal(endedLiveTapsOnlyShare?.game.status, 'live', 'ending Live Taps does not finalize the game');
    assert.equal(endedLiveTapsOnlyShare?.liveTapsEnded, true);
    assert.equal(endedLiveTapsOnlyShare?.liveTapsOnly, false);
    assert.equal(endedLiveTapsOnlyShare?.game.score, 0);
    assert.equal(endedLiveTapsOnlyShare?.game.events.length, 0);
    const handedOffGame = await connection.evaluate<{ id: string; status: string } | null>(
      `JSON.parse(localStorage.getItem('leaguematrix-stat-tracker-active-game:workspace-journey') || 'null')`,
      liveTapsOnly,
    );
    assert.equal(handedOffGame?.id, liveTapsOnlyShare.game.id,
      'ending Live Taps hands this same game to Stat Tracker');
    assert.equal(handedOffGame?.status, 'live', 'the game remains open for stats');
    await close(liveTapsOnly);

    const secondDeviceContext = await createBrowserContext();
    const secondDeviceCard = await open('live-taps', {
      owner: true,
      sport: 'basketball',
      browserContextId: secondDeviceContext,
    });
    await waitUi(secondDeviceCard, `Boolean(document.querySelector('[data-testid="live-taps-ended"]'))`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="button-start-live-taps-only"]') === null && Boolean(document.querySelector('[data-testid="link-event-card-stat-tracker"]'))`,
      secondDeviceCard,
    ), true, 'a second device keeps Live Taps hidden and the Stat Tracker link available');
    const secondDeviceTrackerHref = await connection.evaluate<string>(
      `document.querySelector('[data-testid="link-event-card-stat-tracker"]')?.getAttribute('href') || ''`,
      secondDeviceCard,
    );
    const secondDeviceTrackerUrl = new URL(secondDeviceTrackerHref, viteOrigin);
    assert.equal(secondDeviceTrackerUrl.searchParams.get('eventId'), 'scheduled-live-taps-game-basketball',
      'the Event Card sends the matching event identity to Stat Tracker');
    assert.equal(await connection.evaluate(
      `localStorage.getItem('leaguematrix-stat-tracker-active-game:workspace-journey')`,
      secondDeviceCard,
    ), null, 'the second device starts without a local active game');
    await click(secondDeviceCard, 'link-event-card-stat-tracker');
    await waitUi(secondDeviceCard, `document.querySelector('[data-testid="live-tracker-scoreboard"]')?.textContent?.includes('live')`);
    const restoredSecondDeviceGame = await connection.evaluate<{ id: string; status: string; sourceEventId?: string } | null>(
      `JSON.parse(localStorage.getItem('leaguematrix-stat-tracker-active-game:workspace-journey') || 'null')`,
      secondDeviceCard,
    );
    assert.equal(restoredSecondDeviceGame?.id, liveTapsOnlyShare.game.id,
      'the Event Card restores its matching live game on the second device');
    assert.equal(restoredSecondDeviceGame?.status, 'live');
    assert.equal(restoredSecondDeviceGame?.sourceEventId, 'scheduled-live-taps-game-basketball');
    assert.equal((await fixtureState()).activeShareToken, null,
      'restoring the game does not re-enable Game Day Live or Live Taps');
    await click(secondDeviceCard, 'live-stat-two-point');
    await waitUi(secondDeviceCard, `document.querySelector('[data-testid="live-tracker-score-card-athlete"]')?.textContent?.includes('2')`);
    const continuedOnSecondDevice = await (async () => {
      const start = Date.now();
      while (Date.now() - start < 20_000) {
        const current = await fixtureState();
        const share = current.shares.find((candidate) => candidate.shareToken === liveTapsOnlyShare.shareToken);
        if (share?.game.stats['two-point'] === 1) return { current, share };
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      }
      const current = await fixtureState();
      return {
        current,
        share: current.shares.find((candidate) => candidate.shareToken === liveTapsOnlyShare.shareToken),
      };
    })();
    assert.equal(continuedOnSecondDevice.share?.game.stats['two-point'], 1,
      'the restored game accepts and syncs Stat Tracker entries');
    assert.equal(continuedOnSecondDevice.share?.liveTapsEnded, true,
      'continuing stat tracking keeps Live Taps ended');
    assert.equal(continuedOnSecondDevice.current.activeShareToken, null,
      'stat tracking does not reactivate the ended public or cheer session');
    assert.equal(continuedOnSecondDevice.current.shares.length, 3,
      'restoring this game does not create a new Game Day Live session');
    await close(secondDeviceCard);

    const conflictContext = await createBrowserContext();
    const conflictingGame = {
      ...handedOffGame,
      id: 'different-device-active-game',
      status: 'paused',
      sourceEventId: 'different-scheduled-event',
      opponent: 'Different opponent',
    };
    const conflictSeedScript = `localStorage.setItem('leaguematrix-stat-tracker-active-game:workspace-journey', ${JSON.stringify(JSON.stringify(conflictingGame))});`;
    const conflictTracker = await open('tracker', {
      owner: true,
      eventId: 'scheduled-live-taps-game-basketball',
      preserveTrackerStorage: true,
      browserContextId: conflictContext,
      beforeDocumentScript: conflictSeedScript,
    });
    await waitUi(conflictTracker, `Boolean(document.querySelector('[data-testid="live-tracker-scoreboard"]'))`);
    const preservedOtherGame = await connection.evaluate<{ id: string; status: string; sourceEventId?: string; opponent: string } | null>(
      `JSON.parse(localStorage.getItem('leaguematrix-stat-tracker-active-game:workspace-journey') || 'null')`,
      conflictTracker,
    );
    assert.equal(preservedOtherGame?.id, 'different-device-active-game',
      'a different already-open Stat Tracker game is not overwritten');
    assert.equal(preservedOtherGame?.status, 'paused');
    assert.equal(preservedOtherGame?.sourceEventId, 'different-scheduled-event');
    assert.equal(preservedOtherGame?.opponent, 'Different opponent');
    assert.equal((await fixtureState()).activeShareToken, null,
      'protecting another open game does not enable Live Taps');
    await close(conflictTracker);

    const seasonRecordCard = await open('fan');
    await waitUi(seasonRecordCard, `Boolean(document.querySelector('[data-testid="button-living-card-live-taps"]'))`);
    await click(seasonRecordCard, 'button-living-card-live-taps');
    await waitUi(seasonRecordCard, `document.querySelector('[data-testid="text-live-tap-total"]')?.textContent === '5'`);
    assert.equal(await connection.evaluate(
      `document.querySelector('[data-testid="button-live-tap-bucket"]')?.disabled === true`,
      seasonRecordCard,
    ), true, 'the HYPE Card keeps the season record visible while cheers are inactive');
    await close(seasonRecordCard);

    for (const [sport, expectedCheers] of Object.entries(expectedLiveTapCheers) as Array<
      [keyof typeof expectedLiveTapCheers, typeof expectedLiveTapCheers[keyof typeof expectedLiveTapCheers]]
    >) {
      state.shares = state.shares.filter((share) => !share.liveTapsEnded);
      const selectedSport = await fetch(`${apiOrigin}/__fixture/sport`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sport }),
      });
      assert.equal(selectedSport.status, 200, `${sport} fixture is available`);
      const sportOwner = await open('live-taps', { owner: true, sport });
      await connection.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      }, sportOwner);
      await waitUi(sportOwner, `Boolean(document.querySelector('[data-testid="button-start-live-taps-only"]'))`);
      if (sport === 'soccer') {
        await click(sportOwner, 'button-soccer-period-halves');
        await waitUi(sportOwner, `document.querySelector('[data-testid="button-soccer-period-halves"]')?.getAttribute('aria-pressed') === 'true'`);
      }
      await click(sportOwner, 'button-start-live-taps-only');
      await waitUi(sportOwner, `document.querySelector('[data-testid="status-live-taps-only"]')?.textContent?.includes('Game Day Live is on')`);
      await waitUi(sportOwner, `Boolean(document.querySelector('[data-testid="owner-live-taps-controls"]'))`);

      const expectedUiCheers = expectedCheers.map(([key, label]) => [key, label, '0']);
      const initialUiCheers = await connection.evaluate<string[][]>(`(() => {
        const board = document.querySelector('[data-testid="owner-live-taps-controls"]');
        if (!board) throw new Error('The owner quick-cheer board did not load');
        return Array.from(board.querySelectorAll('button')).map((button) => [
          button.getAttribute('data-testid')?.replace('button-owner-live-tap-', '') ?? '',
          button.querySelector('.event-card-live-taps__cheer-label')?.textContent?.trim() ?? '',
          button.querySelector('.event-card-live-taps__cheer-count')?.textContent?.trim() ?? '',
        ]);
      })()`, sportOwner);
      assert.deepEqual(initialUiCheers, expectedUiCheers, `${sport} displays exactly its allowed cheers with zero counts`);

      const sportLayout = await connection.evaluate<{
        pageWidth: number;
        documentWidth: number;
        boardWidth: number;
        boardScrollWidth: number;
        buttons: Array<{ height: number; labelFontSize: number; label: string }>;
      }>(`(() => {
        const board = document.querySelector('[data-testid="owner-live-taps-controls"]');
        if (!(board instanceof HTMLElement)) throw new Error('The owner quick-cheer board is missing');
        return {
          pageWidth: window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          boardWidth: board.clientWidth,
          boardScrollWidth: board.scrollWidth,
          buttons: Array.from(board.querySelectorAll('button')).map((button) => {
            const label = button.querySelector('.event-card-live-taps__cheer-label');
            return {
              height: button.getBoundingClientRect().height,
              labelFontSize: label ? Number.parseFloat(getComputedStyle(label).fontSize) : 0,
              label: label?.textContent?.trim() ?? '',
            };
          }),
        };
      })()`, sportOwner);
      assert.ok(sportLayout.documentWidth <= sportLayout.pageWidth + 1, `${sport} controls do not cause horizontal page scrolling at phone width`);
      assert.ok(sportLayout.boardScrollWidth <= sportLayout.boardWidth + 1, `${sport} quick-cheer board fits its phone-width container`);
      assert.ok(sportLayout.buttons.every(({ height }) => height >= 44), `${sport} buttons meet the phone touch-target minimum`);
      assert.ok(sportLayout.buttons.every(({ labelFontSize }) => labelFontSize >= 11), `${sport} cheer labels remain readable at phone width`);

      const sportState = await fixtureState();
      const sportShare = sportState.shares.find((share) => share.shareToken === sportState.activeShareToken);
      assert.ok(sportShare, `${sport} starts a Live Taps session`);
      assert.equal(sportShare.game.sport, sport);
      for (const [cheerKey] of expectedCheers) {
        const testId = `button-owner-live-tap-${cheerKey}`;
        await click(sportOwner, testId);
        await waitUi(sportOwner, `document.querySelector('[data-testid="text-owner-live-tap-count-${cheerKey}"]')?.textContent === '1'`);
      }

      const completedSportState = await fixtureState();
      const completedSportShare = completedSportState.shares.find((share) => share.shareToken === sportShare.shareToken);
      assert.deepEqual(
        completedSportState.taps.filter((tap) => tap.gameId === sportShare.game.id).map((tap) => tap.cheerKey),
        expectedCheers.map(([key]) => key),
        `${sport} owner buttons send only the displayed allowed cheer keys`,
      );
      assert.ok(
        completedSportShare && Object.values(completedSportShare.game.stats).every((value) => value === 0)
          && completedSportShare.game.score === 0
          && completedSportShare.game.opponentScore === 0
          && completedSportShare.game.events.length === 0,
        `${sport} owner cheers do not alter player stats, scores, or game events`,
      );
      await click(sportOwner, 'button-end-live-taps-only');
      await waitUi(sportOwner, `Boolean(document.querySelector('[data-testid="dialog-confirm-end-live-taps"]'))`);
      await click(sportOwner, 'button-confirm-end-live-taps');
      await waitUi(sportOwner, `Boolean(document.querySelector('[data-testid="live-taps-ended"]'))`);
      await close(sportOwner);
    }
  } finally {
    releaseHistorySave();
    if (connection) {
      for (const page of pages) {
        await connection.send('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined);
      }
      for (const browserContextId of browserContexts) {
        await connection.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
      }
      connection.close();
    }
    if (browser && browserMonitor) {
      if (!browserMonitor.hasExited()) browser.kill('SIGTERM');
      await browserMonitor.waitForExit();
    }
    if (vite && viteMonitor) {
      if (!viteMonitor.hasExited()) vite.kill('SIGTERM');
      await viteMonitor.waitForExit();
    }
    await new Promise<void>((done) => apiServer.close(() => done()));
    if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});