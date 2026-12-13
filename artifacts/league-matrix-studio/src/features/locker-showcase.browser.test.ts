import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { monitorProcess, waitForUrl } from './browser-test-diagnostics';
import { showcaseResponsiveFixture, showcaseGeometryScenarios } from './showcase-responsive-fixture';
import { checkResponsiveRoute, checkShowcaseEdgeGeometry, checkShowcaseEnlargedText, responsiveRoutes } from './showcase-responsive-checks';

const appDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const base = '/locker-check';

async function availablePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
  return address.port;
}

class Browser {
  private nextId = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private readonly browserIssues: string[] = [];
  private constructor(private socket: WebSocket) {
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data));
      if (message.method && ['Runtime.exceptionThrown','Runtime.consoleAPICalled','Log.entryAdded','Network.loadingFailed'].includes(message.method)) {
        this.browserIssues.push(`${message.method}: ${JSON.stringify(message.params)}`);
        if (this.browserIssues.length > 12) this.browserIssues.shift();
      }
      const item = this.pending.get(message.id);
      if (!item) return;
      this.pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const item of this.pending.values()) item.reject(new Error('Browser closed'));
      this.pending.clear();
    });
  }
  static async connect(url: string) {
    const socket = new WebSocket(url);
    await new Promise<void>((done, reject) => {
      socket.addEventListener('open', () => done(), { once: true });
      socket.addEventListener('error', () => reject(new Error('Could not connect to Chromium')), { once: true });
    });
    return new Browser(socket);
  }
  async send(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.nextId;
    return new Promise<any>((resolveValue, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out: ${method}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timeout); resolveValue(value); },
        reject: (error) => { clearTimeout(timeout); reject(error); },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression: string) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async wait(expression: string) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await this.evaluate(`Boolean(${expression})`)) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    const diagnostic = await this.evaluate(`({href:location.href,readyState:document.readyState,body:document.body?.innerText||'',root:document.querySelector('#root')?.innerHTML.slice(0,500)||'',resources:performance.getEntriesByType('resource').map(entry=>entry.name).slice(-8)})`).catch(() => null);
    throw new Error(`UI did not settle: ${expression}; browser state: ${JSON.stringify(diagnostic)}; browser issues: ${this.browserIssues.join(' | ') || 'none'}`);
  }
  close() { this.socket.close(); }
}

function harness() {
  return `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Router} from 'wouter';
import {SharedLockerPage} from './src/features/shared-locker';
import {AthleteLocker} from './src/features/athlete-locker';
import {PlayerShowcaseContent,PlayerShowcasePage} from './src/features/player-showcase';
import {AthleteShowcaseHome} from './src/features/player-showcase';
import {PublicPlayerShowcasePage} from './src/features/public-player-showcase';
import {SportGearBuilderPage} from './src/features/sport-gear-builder';
import {sportGearItems} from './src/features/sport-gear-collection';
import {FanCardAppearanceManager} from './src/features/fan-card-appearance-manager';
import {AthleteEditorInvitationPanel} from './src/features/athlete-invite';
import {SupporterHypeCardPreview} from './src/features/supporter-hype-card-preview';
import './src/index.css';
const loadout = {shinGuards:'basic',shinGuardColor:'#2878F5',jerseyStyle:'classic',jerseyColor:'#2878F5',shortsStyle:'classic',shortsColor:'#173758',socksStyle:'classic',socksColor:'#F6F5EA',cleatsStyle:'classic',cleatsColor:'#173758',sweatband:'none',background:'field'};
const card = {inviteToken:'fixture-athlete',athleteName:'Jordan Lee',teamName:'River FC',seasonName:'Fall Season',sport:'soccer',showHypeCard:true,showStats:true,showEvents:true,paused:false,hypesEnabled:true,photoUrl:null,cardAppearance:{jerseyNumber:'17'},timezone:'America/New_York',replies:[],videos:[],mediaItems:[],liveTaps:{active:false,gameId:null,cheers:[],seasonCheers:[]},stats:{record:{wins:3,losses:1,ties:0},gamesPlayed:4,score:14,stats:{goals:7},games:[]},favoriteMoment:'Legacy saved moment',events:[{shareToken:'fixture-event',eventId:'game-1',title:'River FC vs Hawks',type:'game',date:'2026-10-24',time:'10:00',location:'Field 2',opponent:'Hawks',status:'upcoming'}]};
const savedOwnerInvites=JSON.parse(localStorage.getItem('locker-fixture-owner-invites')||'null');
const state = {mode:new URLSearchParams(location.search).get('mode')||'shared',showEvents:true,fail:false,failSave:false,noMatchingCard:false,athleteRestricted:false,accountId:'fixture-account',denyCopy:false,sport:new URLSearchParams(location.search).get('sport')||'soccer',cardSport:null,profileSeason:null,cardStatus:'ready',gearStatus:'ready',paused:false,showHypeCard:true,favoriteMoment:'Legacy saved moment',patch:{},unlocked:[],inviteStatus:'not_invited',inviteEmail:null,ownerInvites:savedOwnerInvites||[{...card,inviteToken:'unrelated-first',athleteName:'Casey Park',teamName:'Other Team',sport:'basketball',seasonName:'Spring Season'},{...card}]};
const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
const root = createRoot(document.getElementById('root'));
window.__requests = []; window.__copied = ''; window.__appearanceSaves = []; window.__invitationPayloads = []; window.__momentSaves = []; window.__ownerSettingsSaves = [];
window.__fixtureUser = null; window.__ownerInviteResponses = 0;
window.__getOwnerInvite = () => state.ownerInvites.find(invite=>invite.inviteToken==='fixture-athlete');
window.__alertPreferences = {liveAlerts:false,eventAlerts:false,preEventAlerts:false,active:true};
window.__followCreates = []; window.__followUpdates = []; window.__followDeletes = 0;
window.__permissionResult = 'granted';
Object.defineProperty(window,'Notification',{configurable:true,value:{permission:'default',requestPermission:async()=>window.__permissionResult}});
Object.defineProperty(window,'PushManager',{configurable:true,value:function(){}});
Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register:async()=>({active:{},pushManager:{getSubscription:async()=>({toJSON:()=>({endpoint:'https://push.example.com/showcase-test',keys:{p256dh:'fixture-key',auth:'fixture-auth'}})})}})}});
window.__gearSaves = [];
function sportState() {
 const stored=JSON.parse(sessionStorage.getItem('gear-fixture:'+state.accountId+':'+state.sport)||'null');
 const stageGear=(state.mode==='showcase'||state.mode==='public-showcase')?[sportGearItems(state.sport)[0].id]:[];
  return {athleteId:state.noMatchingCard?null:'11111111-1111-4111-8111-111111111111',athleteName:card.athleteName,sport:state.sport,canSave:true,loadout:stored?.loadout??{jerseyColor:'#2878F5',equippedGear:stageGear},items:sportGearItems(state.sport).map((item,index)=>({...item,earned:index===0||index===2,requirement:'Complete five tracked games'})),progress:{activeWeeks:1,eventCardsCreated:1,trackerGamesCompleted:0,hypeCardShared:false}};
}
const originalFetch = window.fetch.bind(window);
window.fetch = async (input,init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (url.includes('/api/')) {
    window.__requests.push(url);
    if(url.endsWith('/api/notifications/config'))return new Response(JSON.stringify({available:true,publicKey:'AQID'}),{status:200,headers:{'Content-Type':'application/json'}});
    if(url.includes('/follows')){
      if(init?.method==='DELETE'){window.__followDeletes++;return new Response(null,{status:204});}
      if(init?.method==='POST'||init?.method==='PATCH'){
        const body=JSON.parse(init.body);Object.assign(window.__alertPreferences,body);
        if(init.method==='POST')window.__followCreates.push(body);
        else window.__followUpdates.push(body);
      }
      return new Response(JSON.stringify({...window.__alertPreferences,displayName:null,followToken:'fixture-follow-token'}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    if(url.includes('/api/athlete-invites/')&&url.includes('/editor-access')){
      if(init?.method==='POST'){
        const body=JSON.parse(init.body);window.__invitationPayloads.push(body);
        if(state.inviteError)return new Response(JSON.stringify({error:state.inviteError}),{status:state.inviteErrorStatus||409,headers:{'Content-Type':'application/json'}});
        state.inviteStatus='pending';state.inviteEmail=body.emailAddress;
        return new Response(JSON.stringify({emailAddress:state.inviteEmail,projectId:null,status:state.inviteStatus,updatedAt:new Date().toISOString()}),{status:201,headers:{'Content-Type':'application/json'}});
      }
      return new Response(JSON.stringify({emailAddress:state.inviteEmail,projectId:null,status:state.inviteStatus,updatedAt:state.inviteEmail?new Date().toISOString():null}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    if(url.includes('/api/athlete-editor/card/appearance')&&init?.method==='PATCH'){
      const body=JSON.parse(init.body);window.__appearanceSaves.push(body);
      return new Response(JSON.stringify({cardAppearance:body}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    if(url.endsWith('/api/athlete-editor/access/accept')&&init?.method==='POST'){
      if(state.rejectAcceptance)return new Response(JSON.stringify({error:'Invitation revoked'}),{status:403,headers:{'Content-Type':'application/json'}});
      state.editorAccessStatus='active';return new Response(null,{status:204});
    }
    if(url.endsWith('/api/athlete-editor/access'))return new Response(JSON.stringify({inviteToken:card.inviteToken,athleteName:card.athleteName,teamName:card.teamName,seasonName:card.seasonName,sport:card.sport,jerseyNumber:'17',position:'',projectId:null,favoriteMoment:state.favoriteMoment,status:state.editorAccessStatus||'active',existingAccount:state.existingAccount||false}),{status:200,headers:{'Content-Type':'application/json'}});
    if(url.includes('/api/athlete-editor/card/favorite-moment')&&init?.method==='PATCH'){
      const body=JSON.parse(init.body);window.__momentSaves.push(body);state.favoriteMoment=body.favoriteMoment.trim()||null;
      return new Response(JSON.stringify({favoriteMoment:state.favoriteMoment}),{status:200,headers:{'Content-Type':'application/json'}});
    }
     const settingsPathParts=new URL(url,location.origin).pathname.split('/').filter(Boolean);
     if(init?.method==='PATCH'&&settingsPathParts.at(-2)==='athlete-invites'){
       const inviteToken=decodeURIComponent(settingsPathParts.at(-1)||'');
       const body=JSON.parse(init.body);
       if(window.__failOwnerSettingsSave)return new Response(JSON.stringify({error:'Settings unavailable'}),{status:503,headers:{'Content-Type':'application/json'}});
       const current=state.ownerInvites.find(invite=>invite.inviteToken===inviteToken);
       const updated={...current,...body};
       state.ownerInvites=state.ownerInvites.map(invite=>invite.inviteToken===inviteToken?updated:invite);
       localStorage.setItem('locker-fixture-owner-invites',JSON.stringify(state.ownerInvites));
       window.__ownerSettingsSaves.push({inviteToken,data:body});
       if(window.__holdOwnerSettingsSave) await new Promise(resolve=>{window.__releaseOwnerSettingsSave=resolve;});
       return new Response(JSON.stringify(updated),{status:200,headers:{'Content-Type':'application/json'}});
     }
     if(url.endsWith('/api/athlete-invites')){window.__ownerInviteResponses++;const invites=state.mode!=='public-showcase'||window.__fixtureUser?.id==='fixture-account'?state.ownerInvites:[];return new Response(JSON.stringify(invites),{status:200,headers:{'Content-Type':'application/json'}});}
    if(url.endsWith('/api/projects'))return new Response(JSON.stringify([]),{status:200,headers:{'Content-Type':'application/json'}});
    if(url.includes('/athlete-gear/sports')){
      if(init?.method==='PUT'){
        const body=JSON.parse(init.body);window.__gearSaves.push(body);
        if(state.failSave)return new Response(JSON.stringify({error:'Offline'}),{status:500,headers:{'Content-Type':'application/json'}});
        sessionStorage.setItem('gear-fixture:'+state.accountId+':'+state.sport,JSON.stringify(body));
      }
      return new Response(JSON.stringify(state.fail?{error:'Unavailable'}:sportState()),{status:state.fail?500:200,headers:{'Content-Type':'application/json'}});
    }
    if(url.includes('/jersey-showcase/gear')){
      const sg=sportState();
      return new Response(JSON.stringify(state.fail?{error:'Unavailable'}:{sport:sg.sport,loadout:sg.loadout,earnedGear:sg.items.filter(x=>x.earned).map(x=>x.id)}),{status:state.fail?404:200,headers:{'Content-Type':'application/json'}});
    }
    const requestPathParts=new URL(url,location.origin).pathname.split('/').filter(Boolean);
    const requestedInviteToken=requestPathParts.at(-1)==='fan'?decodeURIComponent(requestPathParts.at(-2)??''):'';
    const requestedCard=state.ownerInvites.find(invite=>invite.inviteToken===requestedInviteToken)??card;
    const responseSport=state.mode==='owner-showcase'?state.cardSport??requestedCard.sport??state.sport:state.cardSport??state.sport;
    return new Response(JSON.stringify(state.fail ? {error:'Unavailable'} : {...card,...requestedCard,showEvents:state.showEvents,sport:responseSport,favoriteMoment:state.favoriteMoment}),{status:state.fail ? 404 : 200,headers:{'Content-Type':'application/json'}});
  }
  return originalFetch(input,init);
};
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{if(state.denyCopy)throw new Error('Denied');window.__copied=value;}}});
function render() {
  const ownerCard = state.mode==='hype-preview-empty' ? undefined : {...card,paused:state.paused,showHypeCard:state.showHypeCard};
  const gear = state.gearStatus==='ready' ? {athleteName:card.athleteName,loadout:{...loadout,...state.patch},unlockedGear:state.unlocked,progress:{activeWeeks:1,eventCardsCreated:1,trackerGamesCompleted:0,hypeCardShared:false}} : null;
  const profile = {athleteName:card.athleteName,teamName:card.teamName,seasonName:state.profileSeason??card.seasonName,jerseyNumber:'17',sport:state.sport,displayName:'Parent',position:'',relationship:'parent',accessMode:'full'};
   const props = {card:ownerCard,cardHref:'/fan/'+card.inviteToken,cardStatus:state.cardStatus,gear,gearStatus:state.gearStatus};
   const linkedCard = {...card,inviteToken:card.inviteToken,hypesEnabled:true,timezone:null,seasonEndsAt:'',photoUrl:null,cutoutUrl:null,hypeCard:null,videos:[],mediaItems:[],stats:null,scheduleEvents:[],replies:[],liveScoreboard:null,liveTaps:{active:false,gameId:null,cheers:[],seasonCheers:[]},updatedAt:''};
  root.render(<QueryClientProvider client={client}><Router base="${base}">
        {state.mode==='athlete-home' ? <AthleteShowcaseHome/> : state.mode==='appearance-editor' ? <FanCardAppearanceManager invite={{...card,photoUrl:null,cardAppearance:{design:'velocity',borderColor:'#123456',accentColor:'#ABCDEF',accentLinked:false,athleteX:0.1,athleteY:0.05,athleteScale:1,jerseyNumber:'17',position:'Striker'}}} profile={{athleteName:card.athleteName,jerseyNumber:'17',position:'Striker'}} athleteEditor/> : state.mode==='invitation-panel' ? <AthleteEditorInvitationPanel inviteToken="fixture-athlete-editor-invitation-token"/> : state.mode==='sport-editor' ? <SportGearBuilderPage key={state.accountId+state.sport+state.athleteRestricted} accountId={state.accountId} sport={state.sport} athleteName={card.athleteName} jerseyNumber="17" athleteRestricted={state.athleteRestricted}/> : state.mode==='shared' ? <SharedLockerPage params={{inviteToken:card.inviteToken}}/> : state.mode==='public-showcase' ? <PublicPlayerShowcasePage params={{inviteToken:card.inviteToken}}/> : state.mode==='showcase' ? <PlayerShowcaseContent profile={profile} linkedCard={linkedCard} cardStatus={state.showHypeCard&&!state.paused?state.cardStatus:'not-shared'} cardEditHref={'/player/'+card.inviteToken+'/manage#design'} cardPublicHref={'/fan/'+card.inviteToken}/> : state.mode==='owner-showcase' ? <PlayerShowcasePage profile={profile} userId={state.accountId}/> : state.mode==='hype-preview'||state.mode==='hype-preview-empty' ? <div><SupporterHypeCardPreview placement="mobile" card={ownerCard} targetAthleteName={card.athleteName} targetTeamName={card.teamName} href={'/fan/'+card.inviteToken} loading={false} failed={false} onRetry={()=>{}}/><SupporterHypeCardPreview placement="desktop" card={ownerCard} targetAthleteName={card.athleteName} targetTeamName={card.teamName} href={'/fan/'+card.inviteToken} loading={false} failed={false} onRetry={()=>{}}/></div> : <AthleteLocker placement="mobile" athleteName={card.athleteName} teamName={card.teamName} jerseyNumber="17" sport={state.sport} {...props}/>}
  </Router></QueryClientProvider>);
}
window.__update = async patch => {Object.assign(state,patch);render();await client.invalidateQueries();};
render();
`;
}

test('PIXL account-loading splash keeps the full logo visible across screen sizes', { timeout: 120_000 }, async (t) => {
  const suffix = `account-loading-responsive-${process.pid}`;
  const sourcePath = resolve(appDirectory, `${suffix}.tsx`);
  const htmlPath = resolve(appDirectory, `${suffix}.html`);
  const configPath = resolve(appDirectory, `${suffix}.config.ts`);
  const profile = await mkdtemp(resolve(tmpdir(), 'pixl-account-loading-'));
  const port = await availablePort();
  const debugPort = await availablePort();
  const viewports = [
    { label: 'narrow phone', width: 320, height: 568 },
    { label: 'standard phone', width: 390, height: 844 },
    { label: 'tablet', width: 768, height: 1024 },
    { label: 'desktop', width: 1440, height: 900 },
  ];
  let vite: ChildProcess | undefined;
  let chromium: ChildProcess | undefined;
  let browser: Browser | undefined;

  const checkSplash = async (label: string, width: number, height: number, scenario: string) => {
    const geometry = await browser!.evaluate(`(() => {
      const screen = document.querySelector('.account-loading-screen');
      const content = document.querySelector('.account-loading-content');
      const brand = document.querySelector('.account-loading-brand');
      const logo = document.querySelector('.account-loading-logo');
      const retry = document.querySelector('.account-loading-retry');
      const rect = element => {
        const value = element.getBoundingClientRect();
        return {left:value.left,top:value.top,right:value.right,bottom:value.bottom,width:value.width,height:value.height};
      };
      const contentRect = rect(content);
      const visibleChildrenFit = [...content.querySelectorAll('*')].every(element => {
        if (getComputedStyle(element).display === 'none') return true;
        const value = rect(element);
        return value.left >= contentRect.left - 1 && value.right <= contentRect.right + 1
          && value.top >= contentRect.top - 1 && value.bottom <= contentRect.bottom + 1;
      });
      return {
        viewport:{width:innerWidth,height:innerHeight},
        screen:rect(screen),content:contentRect,brand:rect(brand),logo:rect(logo),
        logoLoaded:logo.complete && logo.naturalWidth > 0,
        logoNaturalWidth:logo.naturalWidth,
        logoObjectFit:getComputedStyle(logo).objectFit,
        hasRetry:Boolean(retry),
        status:document.querySelector('[data-testid="dashboard-boot-status"]')?.textContent?.trim(),
        visibleChildrenFit,
        documentWidth:document.documentElement.scrollWidth,
        bodyWidth:document.body.scrollWidth,
      };
    })()`);

    assert.equal(geometry.viewport.width, width, `${label}: browser viewport width`);
    assert.equal(geometry.viewport.height, height, `${label}: browser viewport height`);
    assert.ok(geometry.logoLoaded, `${label}: the PIXL SPORTS logo image loaded`);
    assert.equal(geometry.logoNaturalWidth, 1347, `${label}: the full source logo is used`);
    assert.equal(geometry.logoObjectFit, 'contain', `${label}: the logo is not cropped`);
    assert.ok(geometry.logo.width >= 160, `${label}: the full logo remains large enough to read (${geometry.logo.width}px wide)`);
    assert.ok(geometry.logo.left >= geometry.brand.left && geometry.logo.right <= geometry.brand.right, `${label}: logo stays inside its brand frame`);
    assert.ok(geometry.content.left >= 0 && geometry.content.right <= width, `${label}: content does not clip horizontally`);
    assert.ok(geometry.content.top >= 0 && geometry.content.bottom <= height, `${label}: content does not clip vertically`);
    assert.ok(geometry.visibleChildrenFit, `${label}: splash content stays inside its panel`);
    assert.ok(geometry.documentWidth <= width && geometry.bodyWidth <= width, `${label}: page does not overflow horizontally`);
    assert.match(geometry.status, scenario === 'normal' ? /Checking your account access/ : scenario === 'slow' ? /Still checking your account/ : /Could not check your account access/);
    assert.equal(geometry.hasRetry, scenario !== 'normal', `${label}: retry action matches the ${scenario} state`);
  };

  try {
    await writeFile(sourcePath, `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AccountLoadingScreen} from './src/features/account-loading-screen';
import './src/index.css';
const root=createRoot(document.getElementById('root'));
window.__retryCount=0;
window.__showError=error=>root.render(<AccountLoadingScreen error={error} onRetry={()=>window.__retryCount++}/>);
window.__showError(false);
`);
    await writeFile(htmlPath, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./${suffix}.tsx"></script></body></html>`);
    await writeFile(configPath, `import {mergeConfig} from 'vite';import original from './vite.config';export default mergeConfig(original,{});`);
    vite = spawn('pnpm', ['exec', 'vite', '--config', configPath, '--host', '127.0.0.1'], {
      cwd: appDirectory,
      env: { ...process.env, PORT: String(port), BASE_PATH: '/' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const viteMonitor = monitorProcess(vite, 'Account loading fixture Vite');
    await waitForUrl(`http://127.0.0.1:${port}/`, 25_000, viteMonitor);
    chromium = spawn(process.env.CHROMIUM_PATH || 'chromium', [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chromeMonitor = monitorProcess(chromium, 'Account loading fixture Chromium');
    await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`, 15_000, chromeMonitor);
    const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    browser = await Browser.connect(tabs.find((tab) => tab.type === 'page')!.webSocketDebuggerUrl);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Log.enable');
    await browser.send('Network.enable');

    const url = `http://127.0.0.1:${port}/${suffix}.html`;
    for (const viewport of viewports) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: viewport.width < 600,
      });
      await browser.send('Page.navigate', { url });
      await browser.wait(`document.querySelector('.account-loading-logo')?.complete && document.querySelector('.account-loading-logo')?.naturalWidth > 0`);
      await t.test(`${viewport.label}: normal loading`, () => checkSplash(viewport.label, viewport.width, viewport.height, 'normal'));
    }

    await browser.wait(`document.querySelector('[data-testid="dashboard-boot-status"]')?.textContent.includes('Still checking')`);
    for (const viewport of viewports) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: viewport.width < 600,
      });
      await t.test(`${viewport.label}: slow loading`, () => checkSplash(viewport.label, viewport.width, viewport.height, 'slow'));
    }

    await browser.evaluate('window.__showError(true)');
    for (const viewport of viewports) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: viewport.width < 600,
      });
      await t.test(`${viewport.label}: error with retry`, () => checkSplash(viewport.label, viewport.width, viewport.height, 'error'));
    }
    await browser.evaluate(`document.querySelector('.account-loading-retry').click()`);
    assert.equal(await browser.evaluate('window.__retryCount'), 1, 'the retry action remains usable in the error state');
  } finally {
    browser?.close();
    await stop(chromium);
    await stop(vite);
    await Promise.all([sourcePath, htmlPath, configPath].map((path) => rm(path, { force: true })));
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

async function stop(process: ChildProcess | undefined) {
  if (!process || process.exitCode !== null) return;
  process.kill('SIGTERM');
  await new Promise<void>((done) => {
    const timer = setTimeout(() => { process.kill('SIGKILL'); done(); }, 3_000);
    process.once('exit', () => { clearTimeout(timer); done(); });
  });
}

test('Showcase responsive geometry stays compact across owner/public route import orders', { timeout: 360_000 }, async (t) => {
  const suffix = `showcase-responsive-${process.pid}`;
  const sourcePath = resolve(appDirectory, `${suffix}.tsx`);
  const htmlPath = resolve(appDirectory, `${suffix}.html`);
  const configPath = resolve(appDirectory, `${suffix}.config.ts`);
  const profile = await mkdtemp(resolve(tmpdir(), 'pixl-showcase-responsive-'));
  const port = await availablePort();
  const debugPort = await availablePort();
  let vite: ChildProcess | undefined;
  let chromium: ChildProcess | undefined;
  let browser: Browser | undefined;
  try {
    await writeFile(sourcePath, showcaseResponsiveFixture(base));
    await writeFile(htmlPath, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./${suffix}.tsx"></script></body></html>`);
    await writeFile(configPath, `import {mergeConfig} from 'vite';import original from './vite.config';export default mergeConfig(original,{plugins:[{name:'fixture-owner-identity',enforce:'pre',resolveId(id){if(id==='@clerk/react')return '\\0fixture-owner-identity';},load(id){if(id==='\\0fixture-owner-identity')return 'export function useUser(){return {user:window.__fixtureUser,isLoaded:true,isSignedIn:true}} export function useClerk(){return {signOut:async()=>{}}}';}}]});`);
    vite = spawn('pnpm', ['exec', 'vite', '--config', configPath, '--host', '127.0.0.1'], {
      cwd: appDirectory,
      env: { ...process.env, PORT: String(port), BASE_PATH: `${base}/`, VITE_CLERK_PUBLISHABLE_KEY: process.env.VITE_CLERK_PUBLISHABLE_KEY || 'pk_test_c2hvd2Nhc2UuZXhhbXBsZS5jb20k' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const viteMonitor = monitorProcess(vite, 'Responsive Showcase Vite');
    await waitForUrl(`http://127.0.0.1:${port}${base}/`, 25_000, viteMonitor);
    chromium = spawn(process.env.CHROMIUM_PATH || 'chromium', [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chromeMonitor = monitorProcess(chromium, 'Responsive Showcase Chromium');
    await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`, 15_000, chromeMonitor);
    const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    browser = await Browser.connect(tabs.find((tab) => tab.type === 'page')!.webSocketDebuggerUrl);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Log.enable');
    await browser.send('Network.enable');
    // A new document per order/width resets CSS insertion order. SPA navigation
    // within it retains earlier route styles, exposing cascade regressions.
    const orders = [responsiveRoutes, [...responsiveRoutes].reverse()];
    for (const width of [390, 430, 1024, 1280, 1600]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      for (const scenario of showcaseGeometryScenarios) {
        const focusedScenario = ['delayed-owner-invites', 'delayed-fan-card', 'retry-owner', 'retry-public'].includes(scenario);
        if (focusedScenario && width !== 390 && width !== 1280) continue;
        const scenarioOrders = focusedScenario ? [orders[0]] : orders;
        for (const [orderIndex, order] of scenarioOrders.entries()) {
          const routes = scenario === 'linked' || scenario === 'long-labels' ? order
            : scenario === 'retry-public' ? order.filter(route => route.startsWith('/showcase/'))
            : order.filter(route => route.startsWith('/studio/') || (
              ['unavailable', 'delayed-fan-card', 'retry-public'].includes(scenario) && route.startsWith('/showcase/')
            ));
          await browser.send('Page.navigate', { url: `http://127.0.0.1:${port}${base}/${suffix}.html?scenario=${scenario}&route=${encodeURIComponent(routes[0])}` });
          await browser.wait(`typeof window.__navigate==='function'`);
          for (const [routeIndex, route] of routes.entries()) {
            await t.test(`${width}px ${scenario} order ${orderIndex + 1}: ${route}`, async () => {
              if (routeIndex) await browser!.evaluate(`window.__navigate(${JSON.stringify(base + route)})`);
              if (scenario === 'linked') await checkResponsiveRoute(browser!, route, width);
              else await checkShowcaseEdgeGeometry(browser!, route, width, scenario);
            });
          }
        }
      }
    }

  } finally {
    browser?.close();
    await stop(chromium);
    await stop(vite);
    await Promise.all([sourcePath, htmlPath, configPath].map((path) => rm(path, { force: true })));
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Showcase responsive geometry remains usable at 200% text', { timeout: 120_000 }, async (t) => {
  const suffix = `showcase-enlarged-text-${process.pid}`;
  const sourcePath = resolve(appDirectory, `${suffix}.tsx`);
  const htmlPath = resolve(appDirectory, `${suffix}.html`);
  const configPath = resolve(appDirectory, `${suffix}.config.ts`);
  const profile = await mkdtemp(resolve(tmpdir(), 'pixl-showcase-enlarged-text-'));
  const port = await availablePort();
  const debugPort = await availablePort();
  let vite: ChildProcess | undefined;
  let chromium: ChildProcess | undefined;
  let browser: Browser | undefined;
  const cases = [
    { scenario: 'long-labels', route: '/studio/player-showcase' },
    { scenario: 'ambiguous', route: '/studio/player-showcase' },
    { scenario: 'retry-public', route: '/showcase/responsive-athlete' },
  ] as const;

  try {
    await writeFile(sourcePath, showcaseResponsiveFixture(base));
    await writeFile(htmlPath, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./${suffix}.tsx"></script></body></html>`);
    await writeFile(configPath, `import {mergeConfig} from 'vite';import original from './vite.config';export default mergeConfig(original,{plugins:[{name:'fixture-owner-identity',enforce:'pre',resolveId(id){if(id==='@clerk/react')return '\\0fixture-owner-identity';},load(id){if(id==='\\0fixture-owner-identity')return 'export function useUser(){return {user:window.__fixtureUser,isLoaded:true,isSignedIn:true}} export function useClerk(){return {signOut:async()=>{}}}';}}]});`);
    vite = spawn('pnpm', ['exec', 'vite', '--config', configPath, '--host', '127.0.0.1'], {
      cwd: appDirectory,
      env: { ...process.env, PORT: String(port), BASE_PATH: `${base}/`, VITE_CLERK_PUBLISHABLE_KEY: process.env.VITE_CLERK_PUBLISHABLE_KEY || 'pk_test_c2hvd2Nhc2UuZXhhbXBsZS5jb20k' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const viteMonitor = monitorProcess(vite, 'Enlarged-text Showcase Vite');
    await waitForUrl(`http://127.0.0.1:${port}${base}/`, 25_000, viteMonitor);
    chromium = spawn(process.env.CHROMIUM_PATH || 'chromium', [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chromeMonitor = monitorProcess(chromium, 'Enlarged-text Showcase Chromium');
    await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`, 15_000, chromeMonitor);
    const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    browser = await Browser.connect(tabs.find((tab) => tab.type === 'page')!.webSocketDebuggerUrl);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Log.enable');
    await browser.send('Network.enable');

    for (const width of [390, 1280]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      for (const { scenario, route } of cases) {
        await browser.send('Page.navigate', {
          url: `http://127.0.0.1:${port}${base}/${suffix}.html?scenario=${scenario}&route=${encodeURIComponent(route)}`,
        });
        await browser.wait(`typeof window.__navigate==='function'`);
        await t.test(`${width}px 200% text ${scenario}: ${route}`, async () => {
          await checkShowcaseEnlargedText(browser!, route, width, scenario);
        });
      }
    }
  } finally {
    browser?.close();
    await stop(chromium);
    await stop(vite);
    await Promise.all([sourcePath, htmlPath, configPath].map((path) => rm(path, { force: true })));
    // Chromium can briefly finish profile writes after its process exits.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Showcase keeps the HYPE Card central without a Favorite Moment field', { timeout: 120_000 }, async () => {
  const suffix = `showcase-card-only-${process.pid}`;
  const sourcePath = resolve(appDirectory, `${suffix}.tsx`);
  const htmlPath = resolve(appDirectory, `${suffix}.html`);
  const configPath = resolve(appDirectory, `${suffix}.config.ts`);
  const profile = await mkdtemp(resolve(tmpdir(), 'pixl-showcase-chromium-'));
  const port = await availablePort();
  const debugPort = await availablePort();
  let vite: ChildProcess | undefined;
  let chromium: ChildProcess | undefined;
  let browser: Browser | undefined;
  try {
    await writeFile(sourcePath, harness());
    await writeFile(htmlPath, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./${suffix}.tsx"></script></body></html>`);
    await writeFile(configPath, `import {mergeConfig} from 'vite';import original from './vite.config';export default mergeConfig(original,{plugins:[{name:'fixture-public-identity',enforce:'pre',resolveId(id){if(id==='@clerk/react')return '\\0fixture-public-identity';},load(id){if(id==='\\0fixture-public-identity')return 'export function useUser(){const user=window.__fixtureUser??null;return {user,isLoaded:true,isSignedIn:Boolean(user)}} export function useClerk(){return {signOut:async()=>{}}}';}},{name:'fixture-gear-art',configureServer(server){server.middlewares.use('/api/athlete-gear/art',(_request,response)=>{response.statusCode=200;response.setHeader('Content-Type','image/png');response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==','base64'));});}}]});`);
    vite = spawn('pnpm', ['exec', 'vite', '--config', configPath, '--host', '127.0.0.1'], {
      cwd: appDirectory, env: { ...process.env, PORT: String(port), BASE_PATH: `${base}/` }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const viteMonitor = monitorProcess(vite, 'Showcase fixture Vite');
    await waitForUrl(`http://127.0.0.1:${port}${base}/`, 25_000, viteMonitor);
    chromium = spawn(process.env.CHROMIUM_PATH || 'chromium', [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chromeMonitor = monitorProcess(chromium, 'Showcase fixture Chromium');
    await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`, 15_000, chromeMonitor);
    const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    browser = await Browser.connect(tabs.find((tab) => tab.type === 'page')!.webSocketDebuggerUrl);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Log.enable');
    await browser.send('Network.enable');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await browser.send('Page.navigate', { url: `http://127.0.0.1:${port}${base}/${suffix}.html?mode=athlete-home` });
    try {
      await browser.wait(`document.querySelector('[data-testid="athlete-showcase-home"]')`);
    } catch (error) {
      const fixtureResponse = await fetch(`http://127.0.0.1:${port}${base}/${suffix}.tsx`).catch(() => null);
      const fixtureError = fixtureResponse ? await fixtureResponse.text() : 'fixture response unavailable';
      throw new Error(`${error instanceof Error ? error.message : String(error)}; Vite fixture response: ${fixtureError.slice(0, 4000)}; ${viteMonitor.diagnostics()}`);
    }
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-favorite-moment-editor"]')`), null);
    await browser.evaluate(`window.__update({editorAccessStatus:'pending',existingAccount:true})`);
    await browser.wait(`document.querySelector('[data-testid="card-editor-acceptance"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-favorite-moment-editor"]')`), null, 'an existing account cannot edit before accepting');
    await browser.evaluate(`window.__update({rejectAcceptance:true})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-accept-card-invitation"]').click()`);
    await browser.wait(`document.querySelector('[role="alert"]')?.textContent.includes('could not be accepted')`);
    await browser.evaluate(`window.__update({rejectAcceptance:false})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-accept-card-invitation"]').click()`);
    await browser.wait(`document.querySelector('a[href="${base}/card-editor/design"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-favorite-moment-editor"]')`), null);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('a[href="${base}/card-editor/design"]'))`), 'accepted accounts open the scoped design route rather than their owner Showcase');
    assert.ok(await browser.evaluate(`document.body.textContent.includes('Back to my account')`));

    await browser.evaluate(`window.__update({mode:'public-showcase'})`);
    await browser.evaluate(`Array.from(document.querySelectorAll('button')).find(button => /events/i.test(button.getAttribute('aria-label') ?? button.textContent ?? ''))?.click()`);
    await browser.wait(`document.querySelector('[data-testid="living-card-flip-container"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="living-card-favorite-moment"]')`), null);
    assert.equal(await browser.evaluate(`document.body.textContent.includes('Legacy saved moment')`), false, 'previously saved text is not displayed');
    assert.equal(await browser.evaluate(`window.__momentSaves.length`), 0, 'removing the field does not delete or rewrite saved values');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="section-public-showcase-gear"]')`), null);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="figure-public-showcase-jersey"]')`), null);
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="card-living-event-"]').length`), 1, 'Event Cards remain inside the interactive HYPE Card');
    assert.ok(await browser.evaluate(`document.documentElement.scrollWidth<=innerWidth`), 'the public card fits a phone viewport');

    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.ok(await browser.evaluate(`document.documentElement.scrollWidth<=innerWidth`), 'the public card fits a desktop viewport');
    await browser.evaluate(`window.__update({mode:'owner-showcase'})`);
    await browser.wait(`document.querySelector('[data-testid="owner-item-share-hype-card"]')`);
    await browser.wait(`document.querySelector('[data-testid="owner-item-hype-card-media"]')`);
    const mediaPlacement = await browser.evaluate(`(() => {
      const details = document.querySelector('[data-testid="owner-item-athlete-details"]');
      const media = document.querySelector('[data-testid="owner-item-hype-card-media"]');
      const cheers = document.querySelector('[data-testid="owner-item-fan-cheers"]');
      return {
        followsDetails: Boolean(details && media && details.compareDocumentPosition(media) & Node.DOCUMENT_POSITION_FOLLOWING),
        precedesCheers: Boolean(media && cheers && media.compareDocumentPosition(cheers) & Node.DOCUMENT_POSITION_FOLLOWING),
        copy: media?.innerText ?? '',
      };
    })()`);
    assert.equal(mediaPlacement.followsDetails, true, 'Media follows Edit Athlete Details');
    assert.equal(mediaPlacement.precedesCheers, true, 'Media appears before Fan Cheers');
    assert.match(mediaPlacement.copy, /0 \/ 3 gallery photos/);
    assert.match(mediaPlacement.copy, /One video clip is available with a paid plan/);
    const settingsShortcut = await browser.evaluate(`(() => {
      const link = document.querySelector('[data-testid="link-showcase-hype-card-settings"]');
      const rect = link?.getBoundingClientRect();
      return {
        href: link?.getAttribute('href') ?? '',
        label: link?.textContent?.trim() ?? '',
        visible: Boolean(rect && rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight),
      };
    })()`);
    assert.equal(settingsShortcut.href, '#hype-card-settings', 'the Showcase has a direct HYPE Card settings shortcut');
    assert.match(settingsShortcut.label, /HYPE Card settings/);
    assert.equal(settingsShortcut.visible, true, 'the settings shortcut is visible beside the top card heading');
    await browser.evaluate(`document.querySelector('[data-testid="link-showcase-hype-card-settings"]').click()`);
    await browser.wait(`location.hash === '#hype-card-settings'
      && document.querySelector('[data-testid="owner-item-hype-card-settings"]')?.getBoundingClientRect().top < innerHeight`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-editor-invitation"]')`), null, 'new athlete invitations are not offered');
    await browser.wait(`document.querySelector('[data-testid="owner-hype-card-surface"] [data-testid="button-living-card-front"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="owner-hype-card-surface"] [data-testid="owner-card-private-explanation"]')`), null,
      'the published owner card uses the interactive iPhone-style card surface');
    for (const side of ['videos', 'stats', 'events']) {
      await browser.evaluate(`document.querySelector('[data-testid="owner-hype-card-surface"] [data-testid="button-living-card-${side}"]').click()`);
      await browser.wait(`document.querySelector('[data-testid="owner-hype-card-surface"] [data-testid="owner-card-${side}-side"]')`);
      await browser.wait(`document.querySelector('[data-testid="owner-hype-card-flip-container"]')?.getAttribute('aria-busy') === 'false'`);
      assert.equal(await browser.evaluate(`document.querySelector('[data-testid="owner-hype-card-surface"] [data-testid="button-living-card-${side}"]').getAttribute('aria-pressed')`), 'true');
    }
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid="owner-hype-card-surface"] [data-testid^="button-living-card-"]').length`), 4,
      'the owner card offers Front, Media, Stats, and Events when each is allowed');
    await browser.evaluate(`window.__update({ownerInvites:[{...window.__getOwnerInvite(),showHypeCard:false,showStats:false,showEvents:false,paused:true}]})`);
    await browser.wait(`document.querySelector('[data-testid="toggle-show-hype-card"]')?.checked === false`);
    await browser.evaluate(`document.querySelector('[data-testid="button-owner-hype-card-public-preview"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="owner-card-public-preview-note"]')`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="button-living-card-videos"]'))`),
      'the owner can open the visitor-style preview while the card is private');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-living-card-stats"]')`), null,
      'disabled Stats stay hidden in the public preview');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-living-card-events"]')`), null,
      'disabled Events stay hidden in the public preview');
    await browser.evaluate(`document.querySelector('[data-testid="button-living-card-videos"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="owner-card-videos-side"]')`);
    assert.equal(await browser.evaluate(`window.__ownerSettingsSaves.length`), 0,
      'previewing does not submit a publication or settings change');
    assert.equal(await browser.evaluate(`window.__getOwnerInvite().showHypeCard`), false);
    assert.equal(await browser.evaluate(`window.__getOwnerInvite().paused`), true);
    await browser.evaluate(`document.querySelector('[data-testid="button-owner-hype-card-public-preview"]').click()`);
    await browser.evaluate(`window.__update({ownerInvites:[{...window.__getOwnerInvite(),showHypeCard:true,showStats:true,showEvents:true,paused:false}]})`);
    await browser.wait(`document.querySelectorAll('[data-testid^="button-living-card-"]').length === 4`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="input-owner-hype-card-url"]'))`), 'the parent share control remains available');
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="input-owner-hype-card-url"]').value.endsWith('/fan/fixture-athlete')`), 'sharing uses the direct HYPE Card URL');
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="owner-item-hype-card-settings"]'))`), 'the private owner page includes HYPE Card settings');
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="owner-item-athlete-details"]'))`), 'the private owner page includes the athlete details shortcut');
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="owner-item-fan-cheers"]'))`), 'the private owner page includes Fan Cheers');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-editor-invitation"]')`), null, 'owners without existing grants do not see athlete invitation controls');
    const desktopOwnerLayout = await browser.evaluate(`(() => {
      const selectors = ['[data-testid="owner-hype-card-surface"]','[data-testid="owner-item-athlete-details"]','[data-testid="owner-item-fan-cheers"]','[data-testid="owner-item-share-hype-card"]','[data-testid="owner-item-hype-card-settings"]'];
      const rects = selectors.map((selector) => document.querySelector(selector)?.getBoundingClientRect());
      return { noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth, allItemsVisible: rects.every((rect) => rect && rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth) };
    })()`);
    assert.equal(desktopOwnerLayout.noHorizontalOverflow, true, 'the desktop owner page has no horizontal overflow');
    assert.equal(desktopOwnerLayout.allItemsVisible, true, 'the desktop owner sections remain within the viewport');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-open-owner-hype-card"]').getAttribute('href')`),
      `${base}/fan/fixture-athlete`, 'opening the public card respects the PWA base path');
    const ownerOrder = await browser.evaluate(`Array.from(document.querySelectorAll('[data-testid="owner-hype-card-surface"],[data-testid^="owner-item-"]')).map(element=>element.dataset.testid)`);
    assert.deepEqual(ownerOrder, ['owner-hype-card-surface', 'owner-item-athlete-details', 'owner-item-fan-cheers', 'owner-item-share-hype-card', 'owner-item-hype-card-settings'],
      'the five owner items follow the iPhone order');
    assert.equal(await browser.evaluate(`getComputedStyle(document.querySelector('[data-testid="owner-item-hype-card-settings"]')).backgroundColor`),
      'rgb(19, 33, 59)', 'owner settings use the native navy panel');

    await browser.evaluate(`window.__holdOwnerSettingsSave=true`);
    await browser.evaluate(`document.querySelector('[data-testid="toggle-share-finalized-stats"]').click()`);
    await browser.evaluate(`document.querySelector('[data-testid="toggle-share-event-cards"]').click()`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="toggle-pause-public-page"]')`), null, 'visibility has no separate pause toggle');
    await browser.evaluate(`document.querySelector('[data-testid="toggle-show-hype-card"]').click()`);
    await browser.wait(`!document.querySelector('[data-testid="button-save-hype-card-settings"]').disabled`);
    await browser.evaluate(`document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`window.__ownerSettingsSaves.length===1`);
    assert.equal(await browser.evaluate(`Array.from(document.querySelectorAll('.hype-owner-setting input')).every(input=>input.disabled)`),
      true, 'settings cannot change while the current choices are being saved');
    await browser.evaluate(`document.querySelector('[data-testid="toggle-share-finalized-stats"]').click()`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="toggle-share-finalized-stats"]').checked`),
      false, 'a second tap during saving cannot create an edit that the response discards');
    await browser.evaluate(`window.__holdOwnerSettingsSave=false;window.__releaseOwnerSettingsSave()`);
    const savedSettings = await browser.evaluate(`window.__ownerSettingsSaves[0]`);
    assert.equal(savedSettings.inviteToken, 'fixture-athlete');
    assert.equal(savedSettings.data.showHypeCard, false, 'Private hides the HYPE Card');
    assert.equal(savedSettings.data.showStats, false);
    assert.equal(savedSettings.data.showEvents, false);
    assert.equal(savedSettings.data.paused, true);
    assert.equal(savedSettings.data.hypesEnabled, true, 'unrelated Fan Shoutouts settings are preserved');
    assert.equal(savedSettings.data.athleteName, 'Jordan Lee', 'saving privacy choices preserves athlete identity');
    assert.equal(savedSettings.data.teamName, 'River FC');
    assert.equal(savedSettings.data.timezone, 'America/New_York');
    await browser.wait(`document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.includes('Private')`);
    await browser.wait(`document.querySelector('[data-testid="input-owner-hype-card-url"]')===null`);

    await browser.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.dispatchEvent(new Event('offline'))`);
    await browser.evaluate(`document.querySelector('[data-testid="toggle-share-finalized-stats"]').click()`);
    await browser.evaluate(`document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.toLowerCase().includes('saved on this device')`);
    assert.equal(await browser.evaluate(`window.__ownerSettingsSaves.length`), 1, 'offline settings are queued locally instead of sent to the API');
    await browser.evaluate(`(() => {
      const invites=JSON.parse(localStorage.getItem('locker-fixture-owner-invites')||'[]');
      const current=invites.find(invite=>invite.inviteToken==='fixture-athlete');
      current.showHypeCard=false;
      current.showEvents=true;
      localStorage.setItem('locker-fixture-owner-invites',JSON.stringify(invites));
    })()`);
    await browser.send('Page.navigate', { url: `http://127.0.0.1:${port}${base}/${suffix}.html?mode=owner-showcase` });
    await browser.wait(`document.querySelector('[data-testid="owner-item-hype-card-settings"]')`);
    await browser.wait(`window.__ownerSettingsSaves.length===1`);
    await browser.wait(`document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.includes('settings saved')`);
    const relaunchedSettings = await browser.evaluate(`({
      saved: window.__ownerSettingsSaves[0],
      current: JSON.parse(localStorage.getItem('locker-fixture-owner-invites')||'[]').find(invite=>invite.inviteToken==='fixture-athlete'),
      pendingKeys: Object.keys(localStorage).filter(key=>key.startsWith('pixlsports:hype-card-settings:v1:')),
    })`);
    assert.equal(relaunchedSettings.saved.data.showStats, true, 'settings saved offline are retried after the app relaunches');
    assert.equal(relaunchedSettings.saved.data.showHypeCard, false, 'a newer server privacy change is not overwritten by an unrelated retry');
    assert.equal(relaunchedSettings.saved.data.showEvents, true, 'a newer server section choice is retained during the merge');
    assert.equal(relaunchedSettings.saved.data.paused, true, 'the retry keeps the card paused');
    assert.equal(relaunchedSettings.current.showHypeCard, false, 'the retry cannot make a hidden card public');
    assert.equal(relaunchedSettings.current.paused, true, 'a retry cannot make a paused card public');
    assert.deepEqual(relaunchedSettings.pendingKeys, [], 'the local queue clears after the server confirms the save');

    // Legacy private states must stay private on load and on unrelated saves.
    for (const [showHypeCard, paused] of [[true, true], [false, false], [false, true]]) {
      await browser.evaluate(`window.__update({ownerInvites:[{...JSON.parse(localStorage.getItem('locker-fixture-owner-invites')).find(invite=>invite.inviteToken==='fixture-athlete'),showHypeCard:${showHypeCard},paused:${paused}}]})`);
      await browser.wait(`document.querySelector('[data-testid="toggle-show-hype-card"]')?.checked === false`);
      const count = await browser.evaluate(`window.__ownerSettingsSaves.length`);
      assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-save-hype-card-settings"]').disabled`), true, 'loading legacy privacy does not queue a save');
      await browser.evaluate(`document.querySelector('[data-testid="toggle-share-finalized-stats"]').click();document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
      await browser.wait(`window.__ownerSettingsSaves.length===${count + 1} && !document.querySelector('[data-testid="toggle-share-finalized-stats"]').disabled`);
      const unrelated = await browser.evaluate(`window.__ownerSettingsSaves.at(-1).data`);
      assert.equal(unrelated.showHypeCard, showHypeCard);
      assert.equal(unrelated.paused, paused);
      assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-share-hype-card"]')`), null);
    }
    // A draft Public choice is never enough to enable sharing or QR.
    await browser.evaluate(`window.__confirms=0;window.confirm=()=>{window.__confirms++;return false};document.querySelector('[data-testid="toggle-show-hype-card"]').click()`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-share-hype-card"]')`), null);
    await browser.evaluate(`document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`window.__confirms===1`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-share-hype-card"]')`), null, 'cancelling publication leaves sharing unavailable');
    await browser.evaluate(`window.confirm=()=>true;window.__holdOwnerSettingsSave=true;document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`typeof window.__releaseOwnerSettingsSave==='function' && document.querySelector('[data-testid="toggle-show-hype-card"]').disabled`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-share-hype-card"]')`), null, 'sharing waits for the saved server response');
    const publication = await browser.evaluate(`window.__ownerSettingsSaves.at(-1).data`);
    assert.equal(publication.showHypeCard, true);
    assert.equal(publication.paused, false);
    await browser.evaluate(`window.__holdOwnerSettingsSave=false;window.__releaseOwnerSettingsSave()`);
    await browser.wait(`document.querySelector('[data-testid="button-share-hype-card"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="toggle-pause-public-page"]')`), null);

    // A failed Private save must not pretend that public access was revoked.
    await browser.wait(`!document.querySelector('[data-testid="toggle-show-hype-card"]').disabled`);
    await browser.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:true});window.dispatchEvent(new Event('online'));window.__failOwnerSettingsSave=true;document.querySelector('[data-testid="toggle-show-hype-card"]').click();document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`!document.querySelector('[data-testid="toggle-show-hype-card"]').disabled && document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.toLowerCase().includes('saved on this device')`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="button-share-hype-card"]'))`), 'failed privacy save keeps the last confirmed public status');
    await browser.evaluate(`window.__failOwnerSettingsSave=false;document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.includes('Private') && !document.querySelector('[data-testid="button-share-hype-card"]')`);
    // Save Public while offline, then relaunch: automatic retry must stop for confirmation.
    await browser.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.dispatchEvent(new Event('offline'));document.querySelector('[data-testid="toggle-show-hype-card"]').click();document.querySelector('[data-testid="button-save-hype-card-settings"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.toLowerCase().includes('saved on this device')`);
    await browser.send('Page.navigate', { url: `http://127.0.0.1:${port}${base}/${suffix}.html?mode=owner-showcase` });
    await browser.wait(`document.querySelector('[data-testid="status-hype-card-settings"]')?.textContent.includes('private card stays private')`);
    assert.equal(await browser.evaluate(`window.__ownerSettingsSaves.length`), 0, 'a queued Public choice cannot auto-publish after relaunch');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-share-hype-card"]')`), null);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="input-owner-hype-card-url"]')`), null);

    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const phoneOwnerLayout = await browser.evaluate(`(() => {
      const selectors = ['[data-testid="owner-hype-card-surface"]','[data-testid="owner-item-athlete-details"]','[data-testid="owner-item-fan-cheers"]','[data-testid="owner-item-share-hype-card"]','[data-testid="owner-item-hype-card-settings"]'];
      const rects = selectors.map((selector) => document.querySelector(selector)?.getBoundingClientRect());
      return { noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth, allItemsVisible: rects.every((rect) => rect && rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth) };
    })()`);
    assert.equal(phoneOwnerLayout.noHorizontalOverflow, true, 'the phone owner page has no horizontal overflow');
    assert.equal(phoneOwnerLayout.allItemsVisible, true, 'the phone owner sections remain within the viewport');
    await browser.evaluate(`window.__update({mode:'hype-preview-empty'})`);
    await browser.wait(`document.querySelector('[data-testid="mobile-saved-hype-card"] .supporter-hype-preview__state--empty')`);
    const mobileTypography = await browser.evaluate(`(() => {
      const preview = document.querySelector('[data-testid="mobile-saved-hype-card"]');
      const message = preview?.querySelector('.supporter-hype-preview__state--empty > p');
      const action = preview?.querySelector('.supporter-hype-preview__open-showcase');
      return {
        message: message ? Number.parseFloat(getComputedStyle(message).fontSize) : 0,
        action: action ? Number.parseFloat(getComputedStyle(action).fontSize) : 0,
        text: message?.textContent?.trim(),
        actionText: action?.textContent?.trim(),
        noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth,
      };
    })()`);
    assert.equal(mobileTypography.message, 15, 'the empty-card message should use the larger mobile type size');
    assert.ok(mobileTypography.action >= 14, 'the Showcase navigation action should be readable on a phone');
    assert.match(mobileTypography.text, /Your athlete’s card belongs here/);
    assert.match(mobileTypography.actionText, /Open Player Showcase/);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="mobile-hype-preview-open-showcase"]')?.getAttribute('href')`), `${base}/studio/player-showcase`,
      'the empty-card dashboard state also opens the owner Showcase');
    assert.equal(mobileTypography.noHorizontalOverflow, true, 'larger copy should not introduce horizontal scrolling on phones');

    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const desktopTypography = await browser.evaluate(`(() => {
      const preview = document.querySelector('[data-testid="desktop-saved-hype-card"]');
      const message = preview?.querySelector('.supporter-hype-preview__state--empty > p');
       const action = preview?.querySelector('.supporter-hype-preview__open-showcase');
      return {
        message: message ? Number.parseFloat(getComputedStyle(message).fontSize) : 0,
        action: action ? Number.parseFloat(getComputedStyle(action).fontSize) : 0,
      };
    })()`);
    assert.equal(desktopTypography.message, 20, 'the desktop bulletin-board message should use the larger type size');
    assert.equal(desktopTypography.action, 18, 'the desktop Showcase navigation action uses the larger link type size');
  } finally {
    browser?.close();
    await stop(chromium);
    await stop(vite);
    await rm(sourcePath, { force: true });
    await rm(htmlPath, { force: true });
    await rm(configPath, { force: true });
    await rm(profile, { recursive: true, force: true });
  }
});

test.skip('Retired Locker sharing behavior is no longer an application flow', { timeout: 120_000 }, async () => {
  const suffix = `locker-check-${process.pid}`;
  const sourcePath = resolve(appDirectory, `${suffix}.tsx`);
  const htmlPath = resolve(appDirectory, `${suffix}.html`);
  const configPath = resolve(appDirectory, `${suffix}.config.ts`);
  const profile = await mkdtemp(resolve(tmpdir(), 'pixl-locker-chromium-'));
  const port = await availablePort();
  const debugPort = await availablePort();
  let vite: ChildProcess | undefined;
  let chromium: ChildProcess | undefined;
  let browser: Browser | undefined;
  try {
    await writeFile(sourcePath, harness());
    await writeFile(htmlPath, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./${suffix}.tsx"></script></body></html>`);
     await writeFile(configPath, `import {mergeConfig} from 'vite';import original from './vite.config';export default mergeConfig(original,{plugins:[{name:'fixture-public-identity',enforce:'pre',resolveId(id){if(id==='@clerk/react')return '\\0fixture-public-identity';},load(id){if(id==='\\0fixture-public-identity')return 'export function useUser(){return {user:null,isLoaded:true,isSignedIn:false}} export function useClerk(){return {signOut:async()=>{}}}';}},{name:'fixture-gear-art',configureServer(server){server.middlewares.use('/api/athlete-gear/art',(_request,response)=>{response.statusCode=200;response.setHeader('Content-Type','image/png');response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==','base64'));});}}]});`);
    vite = spawn('pnpm', ['exec', 'vite', '--config', configPath, '--host', '127.0.0.1'], {
      cwd: appDirectory, env: { ...process.env, PORT: String(port), BASE_PATH: `${base}/` }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const viteMonitor = monitorProcess(vite, 'Locker fixture Vite');
    await waitForUrl(`http://127.0.0.1:${port}${base}/`, 25_000, viteMonitor);
    chromium = spawn(process.env.CHROMIUM_PATH || 'chromium', [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chromeMonitor = monitorProcess(chromium, 'Locker fixture Chromium');
    await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`, 15_000, chromeMonitor);
    const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    browser = await Browser.connect(tabs.find((tab) => tab.type === 'page')!.webSocketDebuggerUrl);
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Log.enable');
    await browser.send('Network.enable');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const swipe = async (selector: string, direction: 'left' | 'right') => {
      const point = await browser!.evaluate<{ x: number; y: number }>(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!(element instanceof HTMLElement)) throw new Error('Missing swipe target: ' + ${JSON.stringify(selector)});
        const rect = element.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      })()`);
      const fromX = point.x + (direction === 'left' ? 72 : -72);
      const toX = point.x + (direction === 'left' ? -72 : 72);
      await browser!.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y: point.y }] });
      await new Promise((resolve) => setTimeout(resolve, 40));
      await browser!.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: toX, y: point.y }] });
      await new Promise((resolve) => setTimeout(resolve, 40));
      await browser!.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await browser.send('Page.navigate', { url: `http://127.0.0.1:${port}${base}/${suffix}.html` });
    await browser.wait(`document.querySelector('[data-testid="page-shared-locker"]')`).catch((error) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; ${viteMonitor.diagnostics()}`);
    });
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="text-shared-locker-name"]').textContent`), 'Jordan Lee');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-shared-locker-hype-card"]').getAttribute('href')`), `${base}/fan/fixture-athlete`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('.shared-locker .gear-player'))`));
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="link-shared-locker-event-"]').length`), 1);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid^="link-shared-locker-event-"]')?.getAttribute('href')`), `${base}/game-on/fixture-event`);
    assert.ok(await browser.evaluate(`window.__requests.every(url => url.includes('/athlete-invites/fixture-athlete/fan'))`));
    assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`));
    const publicCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-shared-locker-check.jpg'), Buffer.from(publicCapture.data, 'base64'));
    await browser.evaluate(`window.__update({mode:'public-showcase'})`);
    await browser.wait(`document.querySelector('[data-testid="page-public-player-showcase"]')`);
    await browser.wait(`document.querySelector('[data-testid="section-public-showcase-alerts"] [data-testid="fan-card-follow"]')`);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.ok(await browser.evaluate(`(()=>{const name=document.querySelector('[data-testid="text-public-showcase-name"]').getBoundingClientRect();const gear=document.querySelector('[data-testid^="collection-sport-gear-"]').getBoundingClientRect();return Math.abs(name.left-gear.left)<1})()`), 'landscape gear cards align with the athlete name');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="text-public-showcase-name"]').textContent`), 'Jordan Lee.');
    assert.equal(await browser.evaluate(`document.querySelectorAll('a[href*="/fan/"]').length`), 0, 'the shared Showcase has no separate HYPE Card links');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-public-showcase-slide-jersey"]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="section-public-showcase-alerts"] h2')?.textContent`), 'Get event alerts');
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="section-public-showcase-alerts"] [data-testid="button-follow-fan-card"]'))`), true);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="input-fan-alert-event"]'))`), true);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-public-showcase-alerts"]')?.getAttribute('href')`), '#showcase-event-alerts');
    await browser.evaluate(`window.scrollTo(0,0)`);
    await swipe('[data-testid="figure-public-showcase-jersey"]', 'left');
    await browser.wait(`document.querySelector('[data-testid="figure-public-showcase-hype-card"] [data-testid="img-living-card-athlete"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-public-showcase-slide-card"]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-public-showcase-card-interactive"]')`), null, 'the HYPE Card preview itself is not a second link');
    assert.equal(await browser.evaluate(`document.querySelectorAll('a[href*="/fan/"]').length`), 0, 'the HYPE Card slide still has no direct card links');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="section-public-showcase-gear"]')`), null, 'the public HYPE Card side has no earned gear');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="public-soccer-gear"]')`), null, 'the embedded card has no kit section');
    assert.equal(await browser.evaluate(`document.querySelector('.public-showcase__details')`), null, 'Jersey details do not appear below the card');
    await browser.evaluate(`document.querySelector('[data-testid="button-living-card-stats"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="text-living-card-record"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="text-living-card-record"]').textContent`), '3–1–0', 'the embedded full card shows its real stats data');
    assert.ok(await browser.evaluate(`(()=>{const frame=document.querySelector('.living-card-frame').getBoundingClientRect();return frame.height>=frame.width*1.49})()`), 'the stats side keeps the taller portrait frame');
    await browser.evaluate(`document.querySelector('[data-testid="button-living-card-events"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="living-card-events-side"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="card-living-event-fixture-event"] h3').textContent`), 'vs Hawks');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="text-living-card-events-record"]')?.textContent.trim()`), '3–1–0');
    await browser.evaluate(`document.querySelector('[data-testid="button-living-card-front"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="img-living-card-athlete"]')`);
    await swipe('[data-testid="figure-public-showcase-hype-card"] .living-card-frame', 'right');
    await browser.wait(`document.querySelector('[data-testid="button-public-showcase-slide-jersey"]').getAttribute('aria-pressed')==='true'`);
    await browser.evaluate(`document.querySelector('[data-testid="button-public-showcase-slide-card"]').focus()`);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
    await browser.wait(`document.querySelector('[data-testid="button-public-showcase-slide-card"]').getAttribute('aria-pressed')==='true'`);
    await browser.evaluate(`document.querySelector('[data-testid="button-public-showcase-slide-jersey"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="figure-public-showcase-jersey"]')`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="image-showcase-jersey"]'))`), 'Public soccer Showcase uses the photoreal jersey');
    await browser.wait(`document.querySelector('[data-testid="jersey-table-gear-soccer-ball"]')?.naturalWidth>0`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="section-public-showcase-gear"]'))`), 'earned gear appears on the public jersey Showcase without a HYPE Card sharing setting');
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="item-public-showcase-event-"]').length`), 1);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid^="item-public-showcase-event-"]')?.closest('a')`), null, 'shared calendar entries are informational, not clickable');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid^="item-public-showcase-event-"] svg')`), null, 'informational calendar entries have no navigation arrow');
    assert.ok(await browser.evaluate(`window.__requests.slice(1).every(url => url.includes('/athlete-invites/fixture-athlete/fan') || url.includes('/athlete-invites/fixture-athlete/jersey-showcase/gear') || url.includes('/athlete-invites/fixture-athlete/follows') || url.endsWith('/api/notifications/config'))`), 'public gear and alert configuration use their dedicated endpoints, separate from HYPE Card data');
    const publicSoccerGearCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-public-soccer-gear-table-check.jpg'), Buffer.from(publicSoccerGearCapture.data, 'base64'));
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="jersey-table-gear-soccer-ball"]'))`), 'gear remains on the Showcase without a visibility toggle');
    await browser.evaluate(`window.__update({sport:'football'})`);
    await browser.wait(`document.querySelector('[data-testid="image-showcase-football-jersey"]')`);
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="image-showcase-football-jersey"]')?.getAttribute('aria-label').includes('football jersey')`), 'Public football Showcase uses the football jersey design');
    await browser.wait(`document.querySelector('[data-testid="photo-football-jersey"]')?.naturalWidth>0`);
    const publicFootballCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-public-football-showcase-check.jpg'), Buffer.from(publicFootballCapture.data, 'base64'));
    for (const width of [320, 390, 768, 1440]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`), `Public Showcase overflows at ${width}px`);
      assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="button-public-showcase-slide-card"]'))`), `HYPE Card tab is missing at ${width}px`);
      await browser.evaluate(`document.querySelector('[data-testid="button-public-showcase-slide-card"]').click()`);
      await browser.wait(`document.querySelector('[data-testid="figure-public-showcase-hype-card"]')`);
      assert.ok(await browser.evaluate(`(()=>{const frame=document.querySelector('.living-card-frame').getBoundingClientRect();return frame.height>=frame.width*1.49})()`), `the HYPE Card has the extended portrait height at ${width}px`);
      assert.equal(await browser.evaluate(`document.querySelector('.public-showcase__intro, .public-showcase__identity, .public-showcase__read-only, .public-showcase__topbar, .public-showcase__visual-index')`), null, `the recipient card header contains only the name and slide navigation at ${width}px`);
      assert.ok(await browser.evaluate(`(()=>{const card=document.querySelector('.public-showcase__card-interactive .living-card-stage').getBoundingClientRect();return card.width>=Math.min(innerWidth-36,480)&&card.top<200})()`), `the recipient HYPE Card is large and close to the header at ${width}px`);
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`), `Public HYPE Card slide overflows at ${width}px`);
      assert.equal(await browser.evaluate(`document.querySelectorAll('a[href*="/fan/"]').length`), 0, `HYPE Card links remain absent at ${width}px`);
      assert.equal(await browser.evaluate(`document.querySelector('[data-testid="section-public-showcase-gear"]')`), null, `HYPE Card has no equipment at ${width}px`);
      assert.ok(await browser.evaluate(`(()=>{const visual=document.querySelector('.public-showcase__visual').getBoundingClientRect();const card=document.querySelector('.public-showcase__card-interactive .living-card-stage').getBoundingClientRect();return card.left>=visual.left&&card.right<=visual.right&&card.top>=visual.top&&card.bottom<=visual.bottom+1})()`), `full HYPE Card and flip controls escape their display at ${width}px`);
      if (width === 390) {
        const cardCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
        await writeFile(resolve(tmpdir(), 'pixl-public-showcase-card-slide-check.jpg'), Buffer.from(cardCapture.data, 'base64'));
      }
      await browser.evaluate(`document.querySelector('[data-testid="button-public-showcase-slide-jersey"]').click()`);
    }
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const showcaseShareCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-public-showcase-check.jpg'), Buffer.from(showcaseShareCapture.data, 'base64'));
    await browser.evaluate(`window.__update({mode:'shared',showEvents:false})`);
    await browser.wait(`document.querySelector('[data-testid="text-shared-locker-no-events"]')?.textContent.includes('not shared')`);
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="link-shared-locker-event-"]').length`), 0);
    await browser.evaluate(`window.__update({mode:'public-showcase'})`);
    await browser.wait(`document.querySelector('[data-testid="text-public-showcase-no-events"]')?.textContent.includes('kept event details private')`);
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="item-public-showcase-event-"]').length`), 0);
    await browser.evaluate(`window.__update({fail:true})`);
    await browser.wait(`document.querySelector('[data-testid="status-public-showcase-unavailable"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="text-shared-locker-name"]')`), null);
    await browser.evaluate(`window.__update({mode:'owner',fail:false,sport:'soccer'})`);
    await browser.wait(`document.querySelector('[data-testid="button-locker-copy-mobile"]')`);
    const ownerCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-owner-locker-check.jpg'), Buffer.from(ownerCapture.data, 'base64'));
    await browser.evaluate(`document.querySelector('[data-testid="button-locker-copy-mobile"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-locker-copy-mobile"]')?.textContent.includes('copied')`);
    assert.equal(await browser.evaluate(`window.__copied`), `http://127.0.0.1:${port}${base}/locker/fixture-athlete`);
    await browser.evaluate(`window.__update({denyCopy:true})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-locker-copy-mobile"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-locker-copy-mobile"]')?.textContent.includes('Could not copy')`);
    await browser.evaluate(`window.__update({paused:true})`);
    await browser.wait(`!document.querySelector('[data-testid="section-locker-share-mobile"]')`);
    await browser.evaluate(`window.__update({paused:false,showHypeCard:false})`);
    await browser.wait(`document.querySelector('[data-testid="status-locker-card-hidden"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="section-locker-share-mobile"]')`), null);
    await browser.evaluate(`window.__update({gearStatus:'unavailable',showHypeCard:true})`);
    await browser.wait(`document.querySelector('[data-testid="link-locker-cocreate-empty-mobile"]')`);
    await browser.evaluate(`window.__update({mode:'showcase',gearStatus:'ready',patch:{jerseyColor:'#F36E4C',jerseyStyle:'stripes'},unlocked:['stripe-jersey']})`);
    await browser.wait(`document.querySelector('[data-testid="layer-jersey-dye"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="jersey-layer-stage"]').dataset.jerseyColor`), '#F36E4C');
    assert.ok(await browser.evaluate(`getComputedStyle(document.querySelector('[data-testid="layer-jersey-dye"]')).backgroundColor === 'rgb(243, 110, 76)'`));
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="layer-jersey-stripes"]'))`));
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="layer-gear-row"]')`), null, 'no gear art yet: clear fallback');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="jersey-layer-stage"]').dataset.gearFallback`), 'clear');
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="jersey-table-gear-soccer-ball"]'))`), 'equipped soccer gear is displayed on the jersey table');
    const coloredCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-colored-showcase-check.jpg'), Buffer.from(coloredCapture.data, 'base64'));
    await browser.evaluate(`window.__update({unlocked:[]})`);
    await browser.wait(`!document.querySelector('[data-testid="layer-jersey-stripes"]')`);
    await browser.evaluate(`window.__update({patch:{},unlocked:[]})`);
    await browser.wait(`!document.querySelector('[data-testid="layer-jersey-dye"]')`);
    for (const width of [320, 390]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: true });
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`), `Showcase overflows at ${width}px`);
    }
    await browser.evaluate(`window.__update({mode:'owner',sport:'basketball',gearStatus:'unavailable'})`);
    await browser.wait(`!document.querySelector('[data-testid^="link-locker-cocreate-"]')`);
    for (const width of [320, 390, 1440]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`), `Owner Locker overflows at ${width}px`);
    }
    await browser.evaluate(`window.__update({mode:'showcase',sport:'soccer',gearStatus:'ready'})`);
    await browser.wait(`document.querySelector('[data-testid="page-player-showcase"]')`);
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid="section-dynamic-showcase"]').length`), 1);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-jersey"]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-hype-card"]')`), null, 'the jersey slide does not repeat the HYPE Card action');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').getAttribute('aria-label')`), 'Show HYPE Card', 'the carousel remains the HYPE Card entry point');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const initialRotation = await browser.evaluate(`(() => {
      const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return {left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width)}};
      const jersey=document.querySelector('[data-testid="showcase-slide-jersey"]');
      const art=document.querySelector('[data-testid="showcase-card-art"]');
      const jerseyBox=jersey.getBoundingClientRect(), artBox=art.getBoundingClientRect();
      return {
        active:document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide,
        cardHidden:document.querySelector('[data-testid="showcase-slide-card"]').getAttribute('aria-hidden'),
        artPeeking:Math.round(artBox.right-jerseyBox.right),
        noOverflow:document.documentElement.scrollWidth<=innerWidth,
        viewport:rect('[data-testid="showcase-rotor-viewport"]'),
        jerseyRect:rect('[data-testid="showcase-slide-jersey"]'),
        cardRect:rect('[data-testid="showcase-slide-card"]'),
        artRect:rect('[data-testid="showcase-card-art"]'),
        cardTransform:getComputedStyle(document.querySelector('[data-testid="showcase-slide-card"]')).transform
      };
    })()`);
    const layeredCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
    await writeFile(resolve(tmpdir(), 'pixl-showcase-card-behind-jersey-check.jpg'), Buffer.from(layeredCapture.data, 'base64'));
    assert.equal(initialRotation.active, 'jersey');
    assert.equal(initialRotation.cardHidden, 'true');
    assert.equal(initialRotation.noOverflow, true);
    assert.ok(initialRotation.artPeeking >= 24, `the HYPE Card artwork should visibly peek out from behind the jersey; measured ${JSON.stringify(initialRotation)}`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="showcase-carousel-tabs"]')`), null, 'numbered slide labels are removed');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="showcase-carousel-controls"]').innerText.trim()`), '', 'carousel navigation uses arrows without visible labels');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').getAttribute('aria-label')`), 'Show HYPE Card');
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='card'`);
    await browser.wait(`Array.from(document.querySelector('[data-testid="showcase-slide-card"]').getAnimations()).every(animation=>animation.playState==='finished')`);
    const centeredCardOffset = await browser.evaluate(`(() => {
      const viewport=document.querySelector('[data-testid="showcase-rotor-viewport"]').getBoundingClientRect();
      const card=document.querySelector('[data-testid="showcase-card-art"]').getBoundingClientRect();
      return Math.abs((card.left+card.right)/2-(viewport.left+viewport.right)/2);
    })()`);
    assert.ok(centeredCardOffset <= 2, `the HYPE Card centers in the carousel after using its arrow; offset ${centeredCardOffset}px`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="showcase-card-art"]').getBoundingClientRect().bottom < document.querySelector('[data-testid="showcase-slide-card"] .ps__card-caption').getBoundingClientRect().top`), true, 'card-specific options remain below the centered card art');
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-jersey"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='jersey'`);
    await browser.wait(`Array.from(document.querySelector('[data-testid="showcase-slide-jersey"]').getAnimations()).every(animation=>animation.playState==='finished')`);
    await swipe('[data-testid="showcase-jersey-stage"]', 'left');
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='card'`);
    await browser.wait(`Array.from(document.querySelector('[data-testid="showcase-slide-card"]').getAnimations()).every(animation=>animation.playState==='finished')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="showcase-slide-card"]').getAttribute('aria-hidden')`), 'false');
    assert.equal(await browser.evaluate(`getComputedStyle(document.querySelector('[data-testid="showcase-slide-jersey"] .ps__links')).visibility`), 'hidden', 'the HYPE Card slide hides jersey-specific actions');
    assert.equal(await browser.evaluate(`getComputedStyle(document.querySelector('[data-testid="showcase-slide-card"] .ps__card-caption')).visibility`), 'visible', 'the HYPE Card slide keeps card-specific actions visible');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="collection-sport-gear-soccer"]')`), null, 'the HYPE Card slide hides jersey equipment');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-card-edit"]').getAttribute('href')`), `${base}/player/fixture-athlete/manage#design`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-card-public"]').getAttribute('href')`), `${base}/fan/fixture-athlete`);
    assert.deepEqual(await browser.evaluate(`(() => {
      const edit=document.querySelector('[data-testid="link-showcase-card-edit"]');
      const open=document.querySelector('[data-testid="link-showcase-card-public"]');
      const editStyle=getComputedStyle(edit), openStyle=getComputedStyle(open);
      return {
        editPrimary:edit.classList.contains('ps__link--primary'),
        openSecondary:open.classList.contains('ps__link--secondary'),
        bothHaveLargeTargets:edit.getBoundingClientRect().height>=52&&open.getBoundingClientRect().height>=52,
        treatmentsDiffer:editStyle.backgroundImage!==openStyle.backgroundImage,
      };
    })()`), {
      editPrimary: true,
      openSecondary: true,
      bothHaveLargeTargets: true,
      treatmentsDiffer: true,
    }, 'the card actions have distinct visual hierarchy and remain easy to tap');
    for (const width of [320, 390, 1440]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`), `Owner HYPE Card slide overflows at ${width}px`);
      if (width === 390) {
        const cardCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
        await writeFile(resolve(tmpdir(), 'pixl-owner-showcase-card-slide-check.jpg'), Buffer.from(cardCapture.data, 'base64'));
      }
    }
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await swipe('[data-testid="showcase-hype-card-preview"] .ps__card-art', 'right');
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='jersey'`);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="collection-sport-gear-soccer"]'))`), true, 'returning to the jersey restores jersey equipment');
    await browser.evaluate(`window.__update({paused:true})`);
    await browser.wait(`document.querySelector('[data-testid="button-showcase-slide-card"]')`);
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='card'`);
    await browser.wait(`document.querySelector('[data-testid="status-showcase-card-unavailable"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="showcase-hype-card-preview"] [data-testid="img-living-card-athlete"]')`), null, 'paused HYPE Card art is not rendered into the owner Showcase');
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="status-showcase-card-unavailable"]').textContent.includes('not shared')`), 'the owner gets a clear status when card sharing is paused');
    await browser.evaluate(`window.__update({paused:false})`);
    await browser.wait(`document.querySelector('[data-testid="button-showcase-slide-card"]')`);
    await browser.evaluate(`window.__update({cardStatus:'not-linked'})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-showcase-card-unavailable"]').textContent.includes('No HYPE Card linked')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="showcase-hype-card-preview"] [data-testid="img-living-card-athlete"]')`), null, 'a missing linked card does not produce a fabricated preview');
    await browser.evaluate(`window.__update({cardStatus:'ready'})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-jersey"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-jersey-stage"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-parent-week"]')`), null);
    assert.equal(await browser.evaluate(`document.body.innerText.includes('Plan your week')`), false);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-gear"]').getAttribute('href')`), `${base}/studio/gear`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-shoutouts"]').getAttribute('href')`), `${base}/studio/athlete-page#owner-fan-hypes`);
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="image-showcase-jersey"]')?.getAttribute('alt').includes('Jordan Lee number 17')`));
    await browser.wait(`Array.from(document.querySelector('[data-testid="showcase-slide-jersey"]').getAnimations()).every(animation=>animation.playState==='finished')`);
    for (const width of [320, 390, 1440]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="image-showcase-jersey"]'))`), `Photoreal jersey is missing at ${width}px`);
      assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="athlete-locker-"]').length`), 0, 'Player Showcase should focus on the jersey, not repeat the Locker');
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth <= innerWidth`), `Player Showcase overflows at ${width}px`);
      assert.equal(await browser.evaluate(`(() => {
        const grid=document.querySelector('[data-testid="collection-sport-gear-soccer"]').getBoundingClientRect();
        const jersey=document.querySelector('[data-testid="showcase-jersey-stage"]').getBoundingClientRect();
        return Math.abs(grid.left-jersey.left)<1&&Math.abs(grid.right-jersey.right)<1;
      })()`), true, `Gear grid matches the jersey container edges at ${width}px`);
      if (width < 600) {
        const jerseySpace = await browser.evaluate(`(() => {
          const stage=document.querySelector('[data-testid="showcase-jersey-stage"]');
          const content=stage.querySelector('[data-testid="status-showcase-gear-empty"]')||stage.querySelector('.ps__links');
          return stage.getBoundingClientRect().bottom-content.getBoundingClientRect().bottom;
        })()`);
        assert.ok(jerseySpace < 20, `The jersey panel ends close to its content at ${width}px; extra space is ${jerseySpace}px`);
        const gearLayout = await browser.evaluate(`(() => {
          const grid=document.querySelector('[data-testid="collection-sport-gear-soccer"]');
          const items=[...grid.querySelectorAll('.sgc-item')];
          const rects=items.map(item=>item.getBoundingClientRect());
          const gridRect=grid.getBoundingClientRect();
          return {
            columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
            cardWidth:rects[0]?.width ?? 0,
            cardsInside:rects.every(rect=>rect.left>=gridRect.left&&rect.right<=gridRect.right),
            leftAlignedLastCard:Math.abs(rects.at(-1).left-gridRect.left)<1,
          };
        })()`);
        assert.equal(gearLayout.columns, 3, `Soccer gear uses three columns at ${width}px`);
        assert.ok(gearLayout.cardWidth < 130, `Soccer gear cards shrink below 130px at ${width}px`);
        assert.equal(gearLayout.cardsInside, true, `Soccer gear cards fit their grid at ${width}px`);
        assert.equal(gearLayout.leftAlignedLastCard, true, `The second gear row starts on the left at ${width}px`);
        const actionLayout = await browser.evaluate(`(() => {
          const nav=document.querySelector('[data-testid="showcase-slide-jersey"] .ps__links');
          const links=[...nav.querySelectorAll('.ps__link')];
          const rects=links.map(link=>link.getBoundingClientRect());
          const navRect=nav.getBoundingClientRect();
          const tops=rects.map(rect=>rect.top);
          return {
            flexWrap:getComputedStyle(nav).flexWrap,
            sameRow:Math.max(...tops)-Math.min(...tops)<2,
            noOverlap:rects.every((rect,index)=>index===0||rect.left>=rects[index-1].right),
            fit:links.every(link=>link.scrollWidth<=link.clientWidth+1)&&rects.every(rect=>rect.left>=navRect.left&&rect.right<=navRect.right),
          };
        })()`);
        assert.equal(actionLayout.flexWrap, 'nowrap', `Showcase actions stay inline at ${width}px`);
        assert.equal(actionLayout.sameRow, true, `Showcase actions use one row at ${width}px`);
        assert.equal(actionLayout.noOverlap, true, `Showcase actions do not overlap at ${width}px`);
        assert.equal(actionLayout.fit, true, `Showcase action labels fit their buttons at ${width}px`);
      }
    }
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await browser.wait(`document.querySelector('[data-testid="image-showcase-jersey"]')`);
    const showcaseCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-player-showcase-check.jpg'), Buffer.from(showcaseCapture.data, 'base64'));
    await browser.evaluate(`window.__update({sport:'football',gearStatus:'unavailable'})`);
    await browser.wait(`document.querySelector('[data-testid="image-showcase-football-jersey"]')`);
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="image-showcase-football-jersey"]')?.getAttribute('aria-label').includes('Football jersey')`), 'Private football Showcase uses the football jersey design');
    await browser.wait(`document.querySelector('[data-testid="photo-football-jersey"]')?.naturalWidth>0`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-gear"]').getAttribute('href')`), `${base}/studio/gear`);
    assert.equal(await browser.evaluate(`document.querySelector('.ps__jersey')`), null, 'The generic flat jersey fallback is removed');
    const privateFootballCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    await writeFile(resolve(tmpdir(), 'pixl-private-football-showcase-check.jpg'), Buffer.from(privateFootballCapture.data, 'base64'));
    await browser.evaluate(`window.__update({sport:'soccer',gearStatus:'ready'})`);
    await browser.evaluate(`window.__update({gearStatus:'loading'})`);
    await browser.wait(`document.querySelector('[data-testid="status-showcase-gear-loading"]')`);
    await browser.evaluate(`window.__update({gearStatus:'unavailable'})`);
    await browser.wait(`document.querySelector('[data-testid="status-showcase-gear-empty"]')`);
    await browser.evaluate(`window.__update({gearStatus:'error'})`);
    await browser.wait(`document.querySelector('[data-testid="status-showcase-error"]')`);
    await browser.evaluate(`window.__update({sport:'basketball',gearStatus:'unavailable'})`);
    await browser.wait(`document.querySelector('[data-testid="link-showcase-gear"]')`);
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="image-showcase-jersey"]')?.getAttribute('alt').includes('Basketball jersey')`));
    await browser.evaluate(`window.__update({mode:'sport-editor',sport:'football',athleteRestricted:false,noMatchingCard:true})`);
    await browser.wait(`document.querySelector('[data-testid="page-sport-gear-football"]')`);
    await browser.wait(`document.querySelector('[data-testid="button-equip-football-helmet"] img')?.naturalWidth>0`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-equip-football-cleats"]').disabled`), true);
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="button-equip-football-cleats"] img').src.endsWith('football-cleats-outline.webp')`));
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-equip-football-helmet"] img').dataset.earned`), 'true');
    await browser.evaluate(`document.querySelector('[data-testid="button-equip-football-helmet"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="button-equip-football-helmet"]').getAttribute('aria-pressed')==='true'`);
    await browser.evaluate(`document.querySelector('[data-testid="button-sport-color-coral"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-sport-gear-save"]').textContent==='Unsaved changes'`);
    await browser.evaluate(`window.__update({failSave:true})`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-sport-color-coral"]').getAttribute('aria-pressed')`), 'true', 'polling preserves the unsaved color draft');
    await browser.evaluate(`document.querySelector('[data-testid="button-save-sport-gear"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-sport-gear-save"]').textContent.includes('didn’t stick')`);
    await browser.evaluate(`window.__update({failSave:false})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-retry-sport-gear-save"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-sport-gear-save"]').textContent==='Saved'`);
    assert.deepEqual(await browser.evaluate(`window.__gearSaves.at(-1).loadout`), {jerseyColor:'#F36E4C',equippedGear:['football-helmet']});
    assert.equal(await browser.evaluate(`window.__gearSaves.at(-1).athleteName`), 'Jordan Lee');
    assert.equal(await browser.evaluate(`'athleteId' in window.__gearSaves.at(-1) || 'showOnHypeCard' in window.__gearSaves.at(-1)`), false, 'saving uses the account and sport, not a HYPE Card ID or visibility flag');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="text-sport-gear-cannot-save"]')`), null, 'a missing HYPE Card does not block saving');
    await browser.evaluate(`document.querySelector('[data-testid="button-sport-color-lime"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-sport-gear-save"]').textContent==='Unsaved changes'`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-save-sport-gear"]').disabled`), false, 'Save gear remains actionable without a matching HYPE Card');
    await browser.evaluate(`document.querySelector('[data-testid="button-save-sport-gear"]').scrollIntoView({block:'center'})`);
    const savePoint = await browser.evaluate(`(()=>{const r=document.querySelector('[data-testid="button-save-sport-gear"]').getBoundingClientRect();return {x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2),id:2,force:1}})()`);
    await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [savePoint] });
    await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await browser.wait(`document.querySelector('[data-testid="status-sport-gear-save"]').textContent==='Saved'`);
    assert.equal(await browser.evaluate(`window.__gearSaves.length`), 3, 'the save succeeds even though no matching HYPE Card exists');
    await browser.evaluate(`window.scrollTo(0,document.documentElement.scrollHeight)`);
    await browser.wait(`Array.from(document.querySelectorAll('[data-testid^="button-equip-"] img')).every(img=>img.complete&&img.naturalWidth>0)`);
    await browser.evaluate(`window.scrollTo(0,0)`);
    const gearHeight = await browser.evaluate(`document.documentElement.scrollHeight`);
    const gearCapture = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 85, captureBeyondViewport: true, clip: {x:0,y:0,width:390,height:gearHeight,scale:1} });
    await writeFile(resolve(tmpdir(), 'pixl-football-gear-check.jpg'), Buffer.from(gearCapture.data, 'base64'));
    for (const width of [320,390,768,1440]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {width,height:1100,deviceScaleFactor:1,mobile:width<600});
      assert.ok(await browser.evaluate(`document.documentElement.scrollWidth<=innerWidth`), `Gear editor overflows at ${width}px`);
    }
    await browser.send('Page.navigate',{url:`http://127.0.0.1:${port}${base}/${suffix}.html?mode=sport-editor&sport=football`});
    await browser.wait(`document.querySelector('[data-testid="button-equip-football-helmet"]')?.getAttribute('aria-pressed')==='true'`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-sport-color-lime"]').getAttribute('aria-pressed')`), 'true', 'saved jersey color survives reload');
    await browser.evaluate(`window.__update({mode:'showcase'})`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="image-showcase-football-jersey"]').style.getPropertyValue('--football-jersey-accent')`), '#D7EF80');
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="jersey-table-gear-football-helmet"]'))`), 'the owner showcase displays equipped football gear on its table');
     await browser.evaluate(`window.__update({mode:'public-showcase'})`);
    await browser.wait(`document.querySelector('[data-testid="public-showcase-interactive-hype-card"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-owner-back-to-showcase"]')`), null, 'a public visitor does not see the owner return link');
    await browser.evaluate(`window.__fixtureUser={id:'another-account'};window.__ownerInviteResponses=0;window.__update({mode:'public-showcase'})`);
    await browser.wait(`window.__ownerInviteResponses>=1`);
    await browser.wait(`document.querySelector('[data-testid="link-owner-back-to-showcase"]')===null`);
    await browser.evaluate(`window.__fixtureUser={id:'fixture-account'};window.__ownerInviteResponses=0;window.__update({mode:'public-showcase'})`);
    await browser.wait(`window.__ownerInviteResponses>=1`);
    await browser.wait(`document.querySelector('[data-testid="link-owner-back-to-showcase"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-owner-back-to-showcase"]').getAttribute('href')`), `${base}/studio/player-showcase`, 'the card owner can return to the private Showcase home');
    await browser.evaluate(`window.__fixtureUser=null;window.__update({mode:'public-showcase'})`);
    await browser.wait(`document.querySelector('[data-testid="link-owner-back-to-showcase"]')===null`);
    await browser.wait(`document.querySelector('[data-testid="section-public-showcase-gear"]')`);
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="jersey-table-gear-football-helmet"]'))`), 'publicly shared equipped gear sits on the football jersey table');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="gear-art-football-cleats"]').dataset.earned`), 'false');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="gear-art-football-helmet"]').dataset.earned`), 'true');
    assert.ok(await browser.evaluate(`Boolean(document.querySelector('[data-testid="section-public-showcase-gear"]'))`), 'public Showcase gear is not controlled by HYPE Card visibility');
    await browser.evaluate(`window.__update({mode:'owner-showcase',sport:'soccer',gearStatus:'ready'})`);
    await browser.wait(`document.querySelector('[data-testid="input-owner-hype-card-url"]')`);
     assert.equal(
       await browser.evaluate(`document.querySelector('[data-testid="link-back-supporter-dashboard"]').getAttribute('href')`),
       `${base}/studio`,
       'the owner Showcase provides a return link to the Supporter Hub',
     );
     assert.ok(await browser.evaluate(`document.querySelector('[data-testid="input-owner-hype-card-url"]').value.endsWith('/fan/fixture-athlete')`), 'the direct HYPE Card link resolves the invite matching the selected athlete rather than the first saved invite');
    await browser.evaluate(`window.__update({profileSeason:'Spring 2027'})`);
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-hype-card-preview"] [data-testid="img-living-card-athlete"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-card-public"]').getAttribute('href')`), `${base}/fan/fixture-athlete`, 'a single athlete card remains linked when the profile season label changes');
    await browser.evaluate(`window.__update({ownerInvites:[{inviteToken:'fixture-athlete',athleteName:'Jordan Lee',teamName:'River FC',seasonName:'Fall Season',sport:'baseball',showHypeCard:true,showEvents:true,paused:false}],cardSport:'baseball',sport:'soccer'})`);
    await browser.wait(`document.querySelector('[data-testid="showcase-hype-card-preview"] [data-testid="img-living-card-athlete"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="status-showcase-card-unavailable"]')`), null, 'a unique baseball HYPE Card remains connected when the athlete profile is set to soccer');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-card-public"]').getAttribute('href')`), `${base}/fan/fixture-athlete`);
    const fallCard={inviteToken:'fall-card',athleteName:'Jordan Lee',teamName:'River FC',seasonName:'Fall 2025',sport:'soccer',showHypeCard:true,showEvents:true,paused:false};
    const springCard={inviteToken:'spring-card',athleteName:'Jordan Lee',teamName:'River FC',seasonName:'Spring 2026',sport:'soccer',showHypeCard:true,showEvents:true,paused:false};
    const unrelatedCard={inviteToken:'casey-card',athleteName:'Casey Park',teamName:'Other Team',seasonName:'Spring 2026',sport:'basketball',showHypeCard:true,showEvents:true,paused:false};
    await browser.evaluate(`window.__update({ownerInvites:${JSON.stringify([unrelatedCard,fallCard,springCard])},profileSeason:'Summer 2026',cardSport:null,sport:'soccer'})`);
    await browser.wait(`document.querySelector('[data-testid="select-showcase-card"]')`);
    assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll('[data-testid="select-showcase-card"] option')).map(option=>option.textContent.trim())`), ['Select a HYPE Card','Soccer · Fall 2025','Soccer · Spring 2026'], 'only cards for the selected athlete and team are offered with sport and season details');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="input-owner-hype-card-url"]')`), null, 'an unresolved card does not publish a misleading HYPE Card URL');
    await browser.evaluate(`(()=>{const select=document.querySelector('[data-testid="select-showcase-card"]');select.value='spring-card';select.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await browser.wait(`document.querySelector('[data-testid="img-living-card-athlete"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="select-showcase-card"]').value`), 'spring-card', 'the selected card remains available for comparison');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-card-edit"]')`), null, 'the parent Showcase does not repeat the HYPE Card design action');
    assert.equal(await browser.evaluate(`new URL(document.querySelector('[data-testid="link-showcase-athlete-details"]').getAttribute('href'), location.origin).searchParams.get('inviteToken')`), 'spring-card', 'athlete details keeps the chosen HYPE Card linked');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="link-showcase-card-public"]').getAttribute('href')`), `${base}/fan/spring-card`, 'the public card link uses the chosen card');
    assert.ok(await browser.evaluate(`window.__requests.some(url=>url.includes('/athlete-invites/spring-card/fan'))`), 'the preview loads the selected card rather than the first matching invite');
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-jersey"]').click()`);
    assert.ok(await browser.evaluate(`document.querySelector('[data-testid="input-owner-hype-card-url"]').value.endsWith('/fan/spring-card')`), 'the direct HYPE Card URL uses the chosen card token');
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-card"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='card'`);
    await browser.evaluate(`window.__update({ownerInvites:[${JSON.stringify(unrelatedCard)}]})`);
    await browser.wait(`document.querySelector('[data-testid="status-showcase-card-unavailable"]').textContent.includes('No HYPE Card linked')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="select-showcase-card"]')`), null, 'a truly missing card is distinct and does not offer another athlete’s card');
    await browser.evaluate(`window.__update({ownerInvites:[${JSON.stringify(fallCard)}]})`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="collection-sport-gear-soccer"]')`), null, 'the owner HYPE Card view omits the jersey gear collection');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="input-owner-hype-card-url"]')`), null, 'sharing stays unavailable without an owned matching card');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-editor-invitation"]')`), null, 'the owner HYPE Card view omits the athlete-editor invitation panel');
    await browser.evaluate(`document.querySelector('[data-testid="button-showcase-slide-jersey"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="showcase-rotor"]').dataset.activeSlide==='jersey'`);
    await browser.wait(`document.querySelector('[data-testid="collection-sport-gear-soccer"]')`);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="owner-item-share-hype-card"]'))`), true, 'the HYPE Card sharing item remains in the owner screen');
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-editor-invitation"]')`), null, 'retired invitation creation does not return when changing views');
    await browser.evaluate(`window.__update({mode:'sport-editor',sport:'football',athleteRestricted:true,noMatchingCard:false})`);
    await browser.wait(`document.querySelector('[data-testid="page-sport-gear-football"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="toggle-sport-gear-public"]')`), null);
    await browser.evaluate(`document.querySelector('[data-testid="button-sport-color-coral"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="button-sport-color-coral"]').getAttribute('aria-pressed')==='true'`);
    await browser.evaluate(`document.querySelector('[data-testid="button-save-sport-gear"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="status-sport-gear-save"]').textContent==='Saved'`);
    assert.equal(await browser.evaluate(`'showOnHypeCard' in window.__gearSaves.at(-1)`), false, 'athlete saves do not include a HYPE Card visibility setting');
    await browser.evaluate(`window.__update({accountId:'second-account',athleteRestricted:false})`);
    await browser.wait(`document.querySelector('[data-testid="button-sport-color-pixl-blue"]')?.getAttribute('aria-pressed')==='true'`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-equip-football-helmet"]').getAttribute('aria-pressed')`), 'false', 'another account does not inherit equipped gear');
    for (const sport of ['baseball','basketball','soccer','softball','volleyball']) {
      await browser.evaluate(`window.__update({sport:'${sport}'})`);
      await browser.wait(`document.querySelector('[data-testid="page-sport-gear-${sport}"]')`);
      assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="button-equip-"]').length`), 4);
      await browser.wait(`Array.from(document.querySelectorAll('[data-testid^="button-equip-"] img')).every(img=>img.complete&&img.naturalWidth>0)`);
      if (sport === 'baseball') {
        assert.deepEqual(
          await browser.evaluate(`Array.from(document.querySelectorAll('[data-testid^="button-equip-baseball-"] img')).map(img=>new URL(img.src).pathname.split('/').pop())`),
          ['baseball-glove-pack.webp', 'baseball-bat-pack-outline.webp', 'baseball-ball-pack.webp', 'baseball-jersey-pack-outline.webp'],
          'baseball rewards use the new pack art with full-color and locked variants',
        );
      }
    }
    await browser.evaluate(`window.__update({mode:'appearance-editor'})`);
    await browser.wait(`document.querySelector('[data-testid="fan-card-appearance-manager"]')`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="button-export-appearance-jpeg"]')`), null, 'athlete card editing does not expose owner sharing/export actions');
    await browser.evaluate(`document.querySelector('[data-testid="button-reset-photo-position"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="button-save-appearance"]').disabled===false`);
    await browser.evaluate(`document.querySelector('[data-testid="button-save-appearance"]').click()`);
    await browser.wait(`document.querySelector('[data-testid="button-save-appearance"]').disabled===true`);
    assert.ok(await browser.evaluate(`document.querySelector('[role="status"][aria-live="polite"]').textContent.includes('Design saved.')`));
    const appearanceSave = await browser.evaluate(`window.__appearanceSaves.at(-1)`);
    assert.equal(appearanceSave.athleteX, 0);
    assert.equal(appearanceSave.jerseyNumber, '17');
    assert.ok(await browser.evaluate(`window.__requests.some(url=>url.includes('/api/athlete-editor/card/appearance'))`), 'athlete card edits use the linked Showcase-only endpoint');
    await browser.evaluate(`window.__update({mode:'invitation-panel'})`);
    await browser.wait(`window.__requests.some(url=>url.includes('/editor-access'))`);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="athlete-editor-invitation"]')`), null, 'no invitation form is offered without an existing grant');
    assert.equal(await browser.evaluate(`window.__invitationPayloads.length`), 0, 'retired invitation controls send no new invitation requests');
     await browser.evaluate(`window.__update({mode:'owner-showcase',sport:'soccer'})`);
     await browser.wait(`document.querySelector('[data-testid="link-back-supporter-dashboard"]')`);
     await browser.evaluate(`document.querySelector('[data-testid="link-back-supporter-dashboard"]').click()`);
     await browser.wait(`location.pathname==='${base}/studio'`);
     await browser.evaluate(`window.__update({mode:'hype-preview'})`);
     await browser.wait(`document.querySelector('[data-testid="link-mobile-hype-preview"]')`);
     assert.equal(
       await browser.evaluate(`document.querySelector('[data-testid="link-mobile-hype-preview"]').getAttribute('href')`),
        `${base}/studio/player-showcase`,
        'the mobile dashboard HYPE Card opens Player Showcase',
     );
     assert.equal(
       await browser.evaluate(`document.querySelector('[data-testid="link-desktop-hype-preview"]').getAttribute('href')`),
        `${base}/studio/player-showcase`,
        'the desktop dashboard HYPE Card opens Player Showcase',
     );
     await browser.evaluate(`document.querySelector('[data-testid="link-mobile-hype-preview"]').click()`);
      await browser.wait(`location.pathname==='${base}/studio/player-showcase'`);
      assert.equal(await browser.evaluate('location.pathname'), `${base}/studio/player-showcase`, 'dashboard artwork opens Player Showcase');
  } finally {
    browser?.close();
    await stop(chromium);
    await stop(vite);
    await rm(sourcePath, { force: true });
    await rm(htmlPath, { force: true });
    await rm(configPath, { force: true });
    await rm(profile, { recursive: true, force: true });
  }
});
