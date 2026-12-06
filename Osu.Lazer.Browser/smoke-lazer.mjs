import { chromium } from '../SampleGame.Browser/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { makeQpcAnchors, openWindowsQpc, selectOwnedChromePids } from '../tools/LazerQpcAnchors.mjs';
const throttleMbit=process.env.OSU_WEB_BOOT_NETWORK_MBIT;
const throttleLatency=process.env.OSU_WEB_BOOT_NETWORK_LATENCY_MS;
let bootNetworkProfile;
if(throttleMbit!==undefined||throttleLatency!==undefined){
    const downloadMbit=Number(throttleMbit), latencyMs=Number(throttleLatency);
    if(!(downloadMbit>=10&&downloadMbit<=1000)||!throttleLatency?.trim()||!Number.isInteger(latencyMs)||latencyMs<0||latencyMs>250)
        throw new Error('Provide OSU_WEB_BOOT_NETWORK_MBIT (10-1000) and OSU_WEB_BOOT_NETWORK_LATENCY_MS (integer 0-250).');
    const throughput=downloadMbit*1_000_000/8;
    // Use the same conservative identity transfer budget for both transport variants.
    const extraMs=Math.min(330000,Math.ceil(1.5*256*1024*1024*1000/throughput+24*latencyMs));
    bootNetworkProfile={downloadMbit,latencyMs,throughput,watchdogMs:90000+extraMs,navigationMs:30000+extraMs};
}
async function reportMaskCosts(page){
    const [rate,...records]=(await page.evaluate(()=>window.osuReadBrowserMaskCost())).split(';');
    const rows=records.map(record=>record.split(',').map(Number));
    if(!Number(rate)||rows.length<4||rows.some(row=>row.length!==17||row.some(v=>!Number.isFinite(v)||v<0)))
        throw new Error('Missing or invalid bounded mask cost sample.');
    const count=i=>rows.reduce((n,r)=>n+r[i],0);
    const p95=(i,sampled,total)=>{
        const ms=rows.filter(r=>r[sampled]).map(r=>r[i]*r[total]/r[sampled]*1000/Number(rate)).sort((a,b)=>a-b);
        return ms[Math.ceil(ms.length*.95)-1]??null;
    };
    console.log('Browser mask costs:',JSON.stringify({frames:rows.length,batches:count(0),layersCopied:count(1),sameGeneration:count(2),
        empty:count(3),single:count(4),multiple:count(5),copySamples:count(6),submissions:count(9),
        maskEqualityHits:count(10),encodedLayers:count(11),encodedBytes:count(11)*160,submitSamples:count(12),
        estimatedFrameP95Ms:{copy:p95(7,6,0),nonemptySameGenerationCopy:p95(8,6,0),compare:p95(13,12,9),
            serializationAndProjection:p95(14,12,9),importAndJs:p95(15,12,9),compareOnEqualityHit:p95(16,12,9)}}));
}

const assets = process.argv[2] ?? 'Osu.Lazer.Browser/bin/Release/net10.0/publish/wwwroot';
// Detect a mixed, partially published asset set before waiting for a browser timeout.
const entry=await readFile(join(assets,'index.html'),'utf8');
const importMap=JSON.parse(entry.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1]??'{}');
const main=importMap.imports?.['./main.js'];
if(!main||!importMap.integrity?.[main])throw new Error('Published app import map is incomplete');
const digest='sha256-'+createHash('sha256').update(await readFile(join(assets,main))).digest('base64');
if(digest!==importMap.integrity[main])throw new Error('Inconsistent browser output: republish with no simultaneous edits.');
const server = spawn(process.execPath, ['SampleGame.Browser/smoke.mjs','--serve',assets], {
    env:{...process.env,OSU_WEB_PORT:'0'}, windowsHide:true, stdio:['ignore','pipe','inherit'],
});
let browser;
const displayTrace=process.env.OSU_WEB_DISPLAY_TRACE;
const loadTrace=process.env.OSU_WEB_LOAD_TRACE;
let loadTracing=false;
const playerEntryTimeout=Number(process.env.OSU_WEB_PLAYER_ENTRY_TIMEOUT_MS??20000);
const progressiveDifficulty=process.env.OSU_WEB_PROGRESSIVE_DIFFICULTY;
const nativeZip=process.env.OSU_WEB_NATIVE_ZIP;
const propertyDelegates=process.env.OSU_WEB_PROPERTY_DELEGATES;
const cooperativeDifficulty=process.env.OSU_WEB_COOPERATIVE_TIMED_DIFFICULTY==='1';
const aimStableMerge=process.env.OSU_WEB_AIM_STABLE_MERGE==='1';
const deferredSliderPools=process.env.OSU_WEB_DEFERRED_SLIDER_POOLS==='1';
const deferredGameplayPools=process.env.OSU_WEB_DEFERRED_GAMEPLAY_POOLS==='1';
let verifiedDeferredSliderPools=false;
const observeDifficultyMs=Number(process.env.OSU_WEB_OBSERVE_TIMED_DIFFICULTY_MS??0);
let completedTimedPrefixes;
const realImportAttribution=process.env.OSU_WEB_SAVE_ME_IMPORT_ATTRIBUTION==='1';
const reuseFirstOsuDecode=process.env.OSU_WEB_REUSE_FIRST_OSU_DECODE==='1';
const firstDecodeParity=process.env.OSU_WEB_FIRST_DECODE_PARITY==='1';
let reusedFirstOsuDecode=0;
let trackFirstOsuDecode=false;
const saveMeLateReplay=process.env.OSU_WEB_SAVE_ME_LATE_REPLAY==='1';
const saveMeChartLocked=process.env.OSU_WEB_SAVE_ME_CHART_LOCKED==='1';
const updateAllocationPath=process.env.OSU_WEB_REPLAY_UPDATE_ALLOCATIONS_PATH;
const replayMiddlePath=process.env.OSU_WEB_REPLAY_MIDDLE_PATH;
const replayMiddleGlTiming=process.env.OSU_WEB_REPLAY_MIDDLE_GL_TIMING==='1';
const replayMiddleTimeline=process.env.OSU_WEB_REPLAY_MIDDLE_TIMELINE==='1';
const replayMiddleCpuProfile=process.env.OSU_WEB_REPLAY_MIDDLE_CPU_PROFILE==='1';
const replayMiddleAllocations=process.env.OSU_WEB_REPLAY_MIDDLE_ALLOCATIONS==='1';
const sharedPathBatch=process.env.OSU_WEB_SHARED_PATH_BATCH==='1';
const saveMeChartStartMs=43000;
const saveMeLateDrawable=saveMeLateReplay&&process.env.OSU_WEB_DRAWABLE_PROFILE==='1';
const saveMeLateProfile=saveMeLateReplay&&process.env.OSU_WEB_PROFILE_FRAME==='1';
const saveMeHeadlessTrace=saveMeLateReplay&&process.env.OSU_WEB_SAVE_ME_HEADLESS_TRACE==='1';
const localArchive=process.env.OSU_WEB_LOCAL_ARCHIVE==='1'||realImportAttribution;
const qpcManifest=process.env.OSU_WEB_QPC_ANCHORS;
let qpc, qpcAnchors;
let displayTracing=false;
async function ownedChromePids(){
    const session=await browser.newBrowserCDPSession();
    try { return selectOwnedChromePids((await session.send('SystemInfo.getProcessInfo')).processInfo); }
    finally { await session.detach(); }
}
const quadEmit=process.env.OSU_WEB_QUAD_EMIT;
const skipEmptyTrackers=process.env.OSU_WEB_SKIP_EMPTY_TRACKERS==='1';
let trackerCandidateEnabled=false;
const directJudgementLine=process.env.OSU_WEB_DIRECT_JUDGEMENT_LINE==='1';
let directJudgementLineEnabled=false;
const directDrawNode=process.env.OSU_WEB_DIRECT_DRAW_NODE==='1';
let directDrawNodeEnabled=false;
const sharedQuadBatch=process.env.OSU_WEB_SHARED_QUAD_BATCH==='1';
let sharedQuadBatchEnabled=false;
const sliderInput=process.env.OSU_WEB_SLIDER_INPUT;
const firstSliderMode=process.env.OSU_WEB_FIRST_SLIDER;
const strictImportMode=process.env.OSU_WEB_STRICT_IMPORT_PHASES;
const strictImportIdb=process.env.OSU_WEB_STRICT_IMPORT_IDB_TASKS==='1';
const strictImportHostTick=process.env.OSU_WEB_STRICT_IMPORT_HOST_TICK==='1';
const circleJudgementPoolMode=process.env.OSU_WEB_CIRCLE_JUDGEMENT_POOLS;
const testResultsControls=process.env.OSU_WEB_RESULTS_CONTROLS==='1';
const fullBenchmark=process.env.OSU_WEB_MEASURE_SELECT==='1'&&
    (process.env.OSU_WEB_MEASURE_PLAYER==='1'||process.env.OSU_WEB_PROFILE_FRAME==='1'||process.env.OSU_WEB_DRAWABLE_PROFILE==='1'||sliderInput!==undefined||localArchive)&&
    process.env.OSU_WEB_FULLSCREEN_PERF!=='0';
try {
    if(propertyDelegates!==undefined&&(!['0','1'].includes(propertyDelegates)||process.env.OSU_WEB_PLAY_FIXTURE!=='1'||!process.env.OSU_WEB_BEATMAP_FIXTURE))
        throw Error('Property delegates comparison needs an isolated gameplay fixture and mode 0 or 1.');
    if(nativeZip!==undefined&&(!['0','1'].includes(nativeZip)||!process.env.OSU_WEB_BEATMAP_FIXTURE))
        throw Error('Native ZIP comparison needs an isolated archive import and mode 0 or 1.');
    if(nativeZip!==undefined||propertyDelegates!==undefined)console.log('Browser candidate workload:',JSON.stringify({
        stage:resolve(assets),mainIntegrity:digest,
        fixtureSha256:createHash('sha256').update(await readFile(process.env.OSU_WEB_BEATMAP_FIXTURE)).digest('hex'),
        nativeZip,propertyDelegates,strictImportMode,gpu:process.env.OSU_WEB_GPU_MODE,
        profiled:process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1'||process.env.OSU_WEB_DRAWABLE_PROFILE==='1',
    }));
    if(saveMeLateReplay&&(!localArchive||realImportAttribution||process.env.OSU_WEB_AUTOPLAY_FIXTURE!=='1'||
        process.env.OSU_WEB_MEASURE_PLAYER!=='1'||!fullBenchmark||process.env.OSU_WEB_EXPECT_MAP_TITLE!=='Save Me'||
        process.env.OSU_WEB_EXPECT_DIFFICULTY!=='Tragedy'||
        !process.env.OSU_WEB_BEATMAP_FIXTURE?.endsWith('594170 Avenged Sevenfold - Save Me.osz')||
        createHash('sha256').update(await readFile(process.env.OSU_WEB_BEATMAP_FIXTURE)).digest('hex')!=='18a406d6bc1f626c8ec981acb88114a059d21113e847dde0ba1397f7ef795ad4'))
        throw Error('Late replay comparison is restricted to authorised Save Me and native Auto replay in fullscreen.');
    if(replayMiddlePath&&(!saveMeLateReplay||saveMeChartLocked||saveMeLateProfile||saveMeLateDrawable||displayTrace||
        process.env.OSU_WEB_GPU_MODE!=='default'||(process.env.OSU_WEB_BENCH_SCALE??'1')!=='1'||
        ['SKIP_EMPTY_TRACKERS','DIRECT_DRAW_NODE','DIRECT_JUDGEMENT_LINE','SHARED_QUAD_BATCH','MASK_COST','ARGON_RING_COST'].some(x=>process.env['OSU_WEB_'+x]==='1')))
        throw Error('Replay middle capture needs the isolated unmodified Save Me Auto fixture at fullscreen 1080p.');
    if(replayMiddleGlTiming&&!replayMiddlePath)throw Error('WebGL timing requires the separate middle replay capture.');
    if(replayMiddleTimeline&&(!replayMiddleGlTiming||loadTrace))throw Error('Middle timeline requires the separate WebGL diagnostic and no other trace.');
    if(replayMiddleCpuProfile&&!replayMiddleTimeline)throw Error('CPU profile requires the same-clock middle timeline anchors.');
    if(updateAllocationPath&&(!saveMeLateReplay||!saveMeChartLocked||replayMiddlePath||displayTrace||saveMeLateProfile||saveMeLateDrawable))
        throw Error('Update allocations require an isolated chart-locked Save Me Auto fixture.');
    if(replayMiddleAllocations&&(!replayMiddleGlTiming||replayMiddleTimeline))throw Error('Allocation sampling requires GL diagnostics without concurrent tracing.');
    if(saveMeChartLocked&&(!saveMeLateReplay||saveMeLateProfile||saveMeHeadlessTrace||displayTrace))
        throw Error('Chart locking requires an isolated, untraced late Save Me comparison.');
    if(saveMeHeadlessTrace&&(!displayTrace||qpcManifest||(process.env.OSU_WEB_BENCH_SCALE??'1')!=='1'))
        throw new Error('Late headless rendering trace requires 100% render scale, a trace path and no physical-display probe.');
    if((reuseFirstOsuDecode||firstDecodeParity)&&!realImportAttribution||reuseFirstOsuDecode&&!firstDecodeParity)
        throw Error('First decode reuse requires actual isolated Save Me import-only parity validation.');
    if(realImportAttribution&&(
        strictImportMode!=='import-only'||!process.env.OSU_WEB_BEATMAP_FIXTURE?.endsWith('594170 Avenged Sevenfold - Save Me.osz')||
        process.env.OSU_WEB_EXPECT_MAP_TITLE!=='Save Me'||process.env.OSU_WEB_EXPECT_DIFFICULTY!=='Tragedy'||
        createHash('sha256').update(await readFile(process.env.OSU_WEB_BEATMAP_FIXTURE)).digest('hex')!=='18a406d6bc1f626c8ec981acb88114a059d21113e847dde0ba1397f7ef795ad4'))
        throw new Error('Actual Save Me import attribution requires the exact authorised archive in import-only mode.');
    if(localArchive&&((process.env.OSU_WEB_PLAY_FIXTURE==='1')===realImportAttribution||process.env.OSU_WEB_RULESET_MODE!=='0'||
        !process.env.OSU_WEB_EXPECT_MAP_TITLE||!process.env.OSU_WEB_EXPECT_DIFFICULTY||
        (process.env.OSU_WEB_AUTOPLAY_FIXTURE==='1'&&!saveMeLateReplay)||
        ['NOFAIL_FIXTURE','FIXTURE_HITS','REQUIRE_RESULTS','REQUIRE_SCORE_RELOAD','REPLAY_ROUNDTRIP',
            'WARM_REENTRY','EDITOR_FIXTURE','SCORE_FIXTURE'].some(name=>process.env['OSU_WEB_'+name]==='1')||sliderInput||firstSliderMode))
        throw new Error('Local archive entry measurement requires explicit title/difficulty, Standard, and no fixture gameplay mutations.');
    if((cooperativeDifficulty||aimStableMerge||deferredSliderPools||deferredGameplayPools||observeDifficultyMs)&&process.env.OSU_WEB_PLAY_FIXTURE!=='1')
        throw new Error('Cooperative difficulty requires an isolated gameplay fixture.');
    if(progressiveDifficulty!==undefined&&(!['0','1'].includes(progressiveDifficulty)||process.env.OSU_WEB_PLAY_FIXTURE!=='1'))
        throw new Error('Progressive difficulty comparison requires an isolated gameplay fixture and mode 0 or 1.');
    if(progressiveDifficulty!==undefined){
        if(!process.env.OSU_WEB_BEATMAP_FIXTURE)throw new Error('Difficulty comparison needs a generated archive.');
        console.log('Difficulty comparison workload:',JSON.stringify({
            stage:resolve(assets),mainIntegrity:digest,
            fixtureSha256:createHash('sha256').update(await readFile(process.env.OSU_WEB_BEATMAP_FIXTURE)).digest('hex'),
            progressive:progressiveDifficulty,native:process.env.OSU_WEB_NATIVE_DIFFICULTY==='1',cooperativeDifficulty,aimStableMerge,deferredSliderPools,deferredGameplayPools,
            profiled:process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1',verified:process.env.OSU_WEB_VERIFY_TIMED_DIFFICULTY==='1',
            gpu:process.env.OSU_WEB_GPU_MODE,fullscreen:fullBenchmark,scale:process.env.OSU_WEB_BENCH_SCALE??'1'
        }));
    }
    if(!Number.isInteger(playerEntryTimeout)||playerEntryTimeout<20000||playerEntryTimeout>120000||
        (process.env.OSU_WEB_PLAYER_ENTRY_TIMEOUT_MS!==undefined&&process.env.OSU_WEB_PLAY_FIXTURE!=='1'))
        throw new Error('Player entry timeout must be 20000..120000 ms and only overridden for a gameplay fixture.');
    if(loadTrace){
        if(displayTrace||process.env.OSU_WEB_PLAY_FIXTURE!=='1'||process.env.OSU_WEB_PLAYER_LOAD_PHASES!=='1')
            throw new Error('Load tracing requires an isolated player-load fixture and no display trace.');
        try { await lstat(loadTrace); throw new Error('Load trace output must be new.'); }
        catch(error) { if(error.code!=='ENOENT')throw error; }
    }
    if(displayTrace&&(!fullBenchmark||process.env.OSU_WEB_MEASURE_PLAYER!=='1'||process.env.OSU_WEB_GPU_MODE!=='default'))
        throw new Error('A display trace requires fullscreen gameplay measurement with actual hardware GPU.');
    if(testResultsControls&&(displayTrace||sliderInput||process.env.OSU_WEB_PLAY_FIXTURE!=='1'||
        process.env.OSU_WEB_RULESET_MODE!=='0'||process.env.OSU_WEB_NOFAIL_FIXTURE!=='1'||
        process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||process.env.OSU_WEB_FIXTURE_HITS!=='1'||
        !process.env.OSU_WEB_BEATMAP_FIXTURE?.endsWith('lazer-browser-dense-fixture.osz')||
        ['RELOAD_FIXTURE','SCORE_FIXTURE','REQUIRE_SCORE_RELOAD','REPLAY_ROUNDTRIP','AUTOPLAY_FIXTURE','WARM_REENTRY',
            'MEASURE_TRANSITIONS','MEASURE_SELECT','MEASURE_PLAYER','PROFILE_FRAME','DRAWABLE_PROFILE',
            'ARGON_RING_COST','ARGON_INLINE_CARRIER','MASK_COST'].some(name=>process.env['OSU_WEB_'+name]==='1')))
        throw new Error('Results controls require a separate native 320-circle Standard run, without profiling, replay or reload.');
    if(strictImportMode!==undefined&&(!['import-only','dense-prelaunch'].includes(strictImportMode)||
        !(strictImportMode==='dense-prelaunch'
            ? process.env.OSU_WEB_BEATMAP_FIXTURE?.endsWith('lazer-browser-dense-fixture.osz')
            : ['lazer-browser-dense-fixture.osz','lazer-browser-fixture.osz','lazer-browser-import-stress.osz'].includes(
                (process.env.OSU_WEB_BEATMAP_FIXTURE??'').replaceAll('\\','/').split('/').at(-1))||realImportAttribution)||
        displayTrace||sliderInput||testResultsControls||
        ['PLAY_FIXTURE','RELOAD_FIXTURE','REALM_PROBE','WARM_REENTRY','REQUIRE_RESULTS','MEASURE_SELECT','MEASURE_PLAYER',
            'SCORE_FIXTURE','REQUIRE_SCORE_RELOAD','REPLAY_ROUNDTRIP'].some(k=>process.env['OSU_WEB_'+k])))
        throw new Error('Strict import requires one isolated synthetic archive and no gameplay, reload or other timing modes.');
    if(strictImportIdb&&strictImportMode!=='import-only')
        throw new Error('Strict IDB timing needs the isolated import-only run.');
    if(strictImportHostTick&&(!strictImportIdb||strictImportMode!=='import-only'||
        process.env.OSU_WEB_PROFILE_FRAME||process.env.OSU_WEB_DRAWABLE_PROFILE))
        throw new Error('Strict host Tick phases require the isolated strict IDB import-only probe.');
    if(firstSliderMode!==undefined&&(!['relax','manual'].includes(firstSliderMode)||!process.env.OSU_WEB_BEATMAP_FIXTURE?.endsWith('lazer-browser-slider-fixture.osz')||
        process.env.OSU_WEB_PLAY_FIXTURE!=='1'||process.env.OSU_WEB_RULESET_MODE!=='0'||process.env.OSU_WEB_GPU_MODE!=='default'||
        sliderInput||displayTrace||testResultsControls||strictImportMode||
        ['NOFAIL_FIXTURE','AUTOPLAY_FIXTURE','FIXTURE_HITS','REQUIRE_RESULTS','RELOAD_FIXTURE','SCORE_FIXTURE',
            'REQUIRE_SCORE_RELOAD','WARM_REENTRY','MEASURE_SELECT','MEASURE_PLAYER','PROFILE_FRAME',
            'DRAWABLE_PROFILE','REPLAY_ROUNDTRIP'].some(n=>process.env['OSU_WEB_'+n])))
        throw new Error('First-slider smoke requires a separate Standard synthetic slider fixture and unmeasured native SoloPlayer.');
    if(qpcManifest){
        if(!displayTrace||resolve(qpcManifest).toLowerCase()===resolve(displayTrace).toLowerCase()||
            process.env.OSU_WEB_PLAY_FIXTURE!=='1'||process.env.OSU_WEB_FIXTURE_HITS!=='1'||
            process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||process.env.OSU_WEB_PROFILE_FRAME==='1'||
            process.env.OSU_WEB_DRAWABLE_PROFILE==='1'||process.env.OSU_WEB_ARGON_RING_COST==='1'||
            process.env.OSU_WEB_MASK_COST==='1'||process.env.OSU_WEB_WARM_REENTRY==='1')
            throw new Error('Raw QPC anchors require a fresh display trace and an unprofiled native hit fixture with judged results.');
        for(const path of [displayTrace,qpcManifest]){
            try { await lstat(path); throw new Error('Presentation diagnostics require fresh output files.'); }
            catch(error) { if(error.code!=='ENOENT')throw error; }
        }
        qpc=await openWindowsQpc();
    }
    const url = await new Promise((resolve,reject)=>{
        let output='';
        server.stdout.on('data',data=>{
            output += data;
            const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
            if(match) resolve(match[0]);
        });
        server.once('error',reject);
        server.once('exit',code=>reject(new Error('Local server exited: '+code)));
    });
    browser = await chromium.launch({ channel:process.env.OSU_WEB_CHROMIUM_CHANNEL ?? 'chrome',
        headless:!displayTrace||saveMeHeadlessTrace,
        args:[...(process.env.OSU_WEB_GPU_MODE==='default'?[]:['--enable-unsafe-swiftshader','--use-angle=swiftshader']),
            ...(fullBenchmark?['--window-size=1920,1080']:[])] });
    const page=await browser.newPage({viewport:fullBenchmark?{width:1920,height:1080}:{width:1000,height:850},
        ...(bootNetworkProfile?{serviceWorkers:'block'}:{})});
    if(process.env.OSU_WEB_MEASURE_SELECT==='1'){
        await page.addInitScript(()=>performance.setResourceTimingBufferSize(4096));
        const browserSession=await browser.newBrowserCDPSession();
        const {gpu}=await browserSession.send('SystemInfo.getInfo');
        console.log('GPU:',gpu.auxAttributes?.glRenderer??gpu.devices[0]?.deviceString);
        if(saveMeLateReplay)console.log('Chromium version:',browser.version());
        await browserSession.detach();
    }
    if(process.env.OSU_WEB_MEASURE_TRANSITIONS==='1')await page.addInitScript(observeDifficultyMs=>{
        const marks={}, gaps=[], tasks=[];
        let last,previousScreen;
        const mark=name=>{if(!(name in marks))marks[name]=performance.now();};
        document.addEventListener('change',event=>{if(event.target.id==='file-import')mark('import-start');},true);
        document.addEventListener('click',event=>{
            if(event.target.id==='open-imported')mark('select-start');
        },true);
        document.addEventListener('pointerdown',event=>{
            if(event.target.dataset.screen==='SoloSongSelect')mark('player-start');
        },true);
        if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
            new PerformanceObserver(list=>{
                for(const e of list.getEntries())tasks.push([e.startTime,e.duration]);
            }).observe({type:'longtask',buffered:true});
        }
        function monitor(timestamp){
            const canvas=document.querySelector('#surface');
            const screen=canvas?.dataset.screen;
            if(last!==undefined&&timestamp-last>=20)gaps.push([timestamp,timestamp-last]);
            last=timestamp;
            if(marks['import-start']!==undefined&&document.querySelector('#file-status')?.dataset.result)mark('import-ready');
            if(marks['import-start']!==undefined&&document.querySelector('#library-status')?.dataset.saved==='true')mark('import-saved');
            if(screen!==previousScreen){
                if(screen==='SoloSongSelect'&&marks['select-start']!==undefined)mark('select-ready');
                if(/^(SoloPlayer|ReplayPlayer|Player)$/.test(screen??'')&&marks['player-start']!==undefined)mark('player-ready');
                if(/Results/.test(screen??'')&&marks['player-ready']!==undefined)mark('results-ready');
                previousScreen=screen;
            }
            requestAnimationFrame(monitor);
        }
        requestAnimationFrame(monitor);
        window.osuTransitionMeasurements=()=>{
            const windows={import:['import-start','import-ready'],select:['select-start','select-ready'],player:['player-start','player-ready'],results:['results-ready',null],...(observeDifficultyMs?{earlyPlay:['player-ready',null]}:{})};
            return Object.fromEntries(Object.entries(windows).filter(([, [a,b]])=>a in marks&&(!b||b in marks)).map(([key,[a,b]])=>{
                const begin=marks[a]-(key==='results'?500:0);
                const end=b?marks[b]+250:marks[a]+(key==='earlyPlay'?observeDifficultyMs:2500);
                const spans=gaps.filter(([ts,ms])=>ts>=begin&&ts-ms<=end&&(key!=='earlyPlay'||ts-ms>=begin)).map(([,ms])=>ms);
                const longs=tasks.filter(([ts,ms])=>ts<=end&&ts+ms>=begin&&(key!=='earlyPlay'||ts>=begin)).map(([,ms])=>ms);
                return [key,{ms:b?marks[b]-marks[a]:null,maxRafGapMs:Math.max(0,...spans),gapsOver50Ms:spans.filter(ms=>ms>50).length,
                    maxLongTaskMs:Math.max(0,...longs),longTasks:longs.length, ...(key==='import'&&marks['import-saved']!==undefined?{commitMs:marks['import-saved']-marks['import-start']}:{} )}];
            }));
        };
    },observeDifficultyMs);
    if(strictImportMode)await page.addInitScript(()=>{
        const prefix='osu-strict-import:';
        if(!PerformanceObserver.supportedEntryTypes.includes('longtask'))return;
        const tasks=[];
        const observer=new PerformanceObserver(list=>append(list.getEntries()));
        const append=entries=>{for(const e of entries)tasks.push({startMs:e.startTime,durationMs:e.duration,endMs:e.startTime+e.duration});};
        observer.observe({type:'longtask',buffered:true});
        document.addEventListener('change',e=>{if(e.target.id==='file-import')performance.mark(prefix+'file-change');},true);
        document.addEventListener('click',e=>{if(e.target.id==='open-imported')performance.mark(prefix+'select-click');},true);
        window.osuReadStrictImportPhases=includeSelect=>{
            append(observer.takeRecords());
            const names=['file-change','handler','file-array-buffer-start','file-array-buffer-end','managed-archive-start',
                'managed-archive-return','checkpoint-start','checkpoint-end','result-published','controls-published',
                ...(includeSelect?['select-click','select-loaded-after-tick']:[])];
            const marks={};
            for(const name of names){
                const found=performance.getEntriesByName(prefix+name,'mark');
                if(found.length!==1||!Number.isFinite(found[0].startTime))throw new Error('Missing/duplicate strict phase: '+name);
                marks[name]=found[0].startTime;
            }
            const values=Object.values(marks);
            if(values.some((n,i)=>i>0&&n<values[i-1]))throw new Error('Strict import clock ordering invalid.');
            const windows={import:[marks.handler,marks['controls-published']]};
            if(includeSelect)windows.select=[marks['select-click'],marks['select-loaded-after-tick']];
            const summary=Object.fromEntries(Object.entries(windows).map(([name,[a,b]])=>{
                const owned=tasks.filter(t=>t.startMs>=a&&t.startMs<b);
                const crossing=tasks.filter(t=>(t.startMs<a&&t.endMs>a)||(t.startMs<b&&t.endMs>b));
                return [name,{startMs:a,endMs:b,elapsedMs:b-a,ownedMaxLongTaskMs:Math.max(0,...owned.map(t=>t.durationMs)),
                    owned,crossBoundary:crossing.map(t=>({...t,
                        crossesStart:t.startMs<a&&t.endMs>a,crossesEnd:t.startMs<b&&t.endMs>b}))}];
            }));
            const delta=(a,b)=>marks[b]-marks[a];
            return {clock:'performance timeline since navigation (ms)',marks,windows:summary,durations:{
                eventToHandlerMs:delta('file-change','handler'),
                fileArrayBufferMs:delta('file-array-buffer-start','file-array-buffer-end'),
                managedArchiveAwaitMs:delta('managed-archive-start','managed-archive-return'),
                checkpointAwaitMs:delta('checkpoint-start','checkpoint-end'),
                checkpointToResultMs:delta('checkpoint-end','result-published'),
                resultToControlsMs:delta('result-published','controls-published'),
                ...(includeSelect?{betweenImportAndSelectMs:delta('controls-published','select-click')}:{}),
            }};
        };
    });
    const errors=[], managedErrors=[];
    const recordedCirclePoolSeeds=[];
    let transitionMeasurements;
    page.on('pageerror',error=>errors.push(error.stack ?? error.message));
    const librarySavePhases=[];
    page.on('console',message=>{
        if(progressiveDifficulty&&message.text().startsWith('Progressive difficulty fixture:'))console.log(message.text());
    if(message.text()==='Direct judgement line fixture: enabled'){directJudgementLineEnabled=true;console.log(message.text());}
    if(message.text()==='Shared automatic quad batch fixture: enabled'){sharedQuadBatchEnabled=true;console.log(message.text());}
    if(message.text()==='Direct draw-node fixture: enabled'){directDrawNodeEnabled=true;console.log(message.text());}
    if(message.text()==='Empty transform tracker fixture: enabled'){trackerCandidateEnabled=true;console.log(message.text());}
    if(message.text()==='First osu decode fixture: reused exact bytes'){if(trackFirstOsuDecode)reusedFirstOsuDecode++;console.log(message.text());}
    if(realImportAttribution&&process.env.OSU_WEB_MANAGED_IMPORT_PHASES==='1'&&message.text().startsWith('Managed archive phase:'))console.log(message.text());
    if((deferredSliderPools||deferredGameplayPools)&&message.text().startsWith('Deferred '+(deferredGameplayPools?'gameplay':'slider')+' pools fixture: all original seeds prepared before Play')){
        verifiedDeferredSliderPools=true;
        console.log(message.text());
    }
    if(cooperativeDifficulty&&message.text().startsWith('Cooperative timed difficulty fixture: completed ')){
        completedTimedPrefixes=Number(message.text().split(' ').at(-1));
        console.log(message.text());
    }
        if(process.env.OSU_WEB_NATIVE_DIFFICULTY==='1'&&message.text().startsWith('Native difficulty math fixture:'))console.log(message.text());
        if(process.env.OSU_WEB_VERIFY_TIMED_DIFFICULTY==='1'&&message.text().startsWith('Timed difficulty prefix digest:'))console.log(message.text());
        if(process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1'&&message.text().startsWith('Timed difficulty load phase:'))console.log(message.text());
        if(process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1'&&message.text().startsWith('Timed difficulty breakdown:'))console.log(message.text());
        if(process.env.OSU_WEB_FIRST_SOLO_LOADER_DELAY&&message.text().startsWith('First solo loader trial:'))console.log(message.text());
        if(sliderInput&&message.text().startsWith('Slider input diagnostic:'))console.log(message.text());
        if(process.env.OSU_WEB_MOD_PANEL_TRACE==='1'&&message.text().includes('[mod panel trace]'))console.log(message.text());
        if(process.env.OSU_WEB_MOD_PRESET_CALLBACK_PROBE==='1'&&message.text().includes('[mod preset callback')){
            console.log(message.text());
            if(message.text().includes('[mod preset callback failure]')&&message.type()!=='error')errors.push(message.text());
        }
        if(message.type()==='error')errors.push(message.text());
        if(process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1'&&message.text().startsWith('Load phase screen:')){
            const line=message.text();
            console.log(line);
            if(circleJudgementPoolMode){
                try{
                    const {screen,event,phases}=JSON.parse(line.slice('Load phase screen:'.length));
                    if(['SoloPlayer','ReplayPlayer'].includes(screen)&&event==='ready-after-tick'){
                        const seeds=[...phases.matchAll(/(?:^|;)load-judgement-pool-(Great|Ok|Meh|Miss|LargeTickHit|SliderTailHit|LargeTickMiss|IgnoreMiss)-(0|20)=/g)]
                            .map(([,result,size])=>[result,Number(size)]);
                        recordedCirclePoolSeeds.push({screen,seeds});
                    }
                }catch(error){errors.push('Circle judgement pool phase parse: '+error.message);}
            }
        }
        if(process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1'&&message.text().includes('Results load phase:'))console.log(message.text());
        if(process.env.OSU_WEB_RESULTS_GLYPH_CROP&&message.text().startsWith('Results glyph crop:'))
            console.log(message.text());
        if(process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1'&&message.text().includes('Song select load phase:'))console.log(message.text());
        if(process.env.OSU_WEB_CHECKPOINT_PHASES==='1'&&message.text().startsWith('Library checkpoint phases:')){
            console.log(message.text());
            if(process.env.OSU_WEB_LIBRARY_SAVE_NATIVE_BASE64)librarySavePhases.push(JSON.parse(message.text().slice('Library checkpoint phases:'.length)));
        }
        if(message.text().includes('[lazer boot] game log:'))managedErrors.push(message.text());
        if(process.env.OSU_WEB_TRACE_BOOT==='full'||process.env.OSU_WEB_TRACE_BOOT==='1' &&
            (message.type()==='error'||message.text().includes('[lazer boot]')))
            console.error('browser:',message.text());
    });
    // Opt-in detail for local synthetic startup failures, including failures before main.js runs.
    const bootNetworkTrace=process.env.OSU_WEB_BOOT_NETWORK_TRACE==='1';
    const bootNetwork={pending:new Set(),failed:[],responses:0,encodedResponses:0};
    if(bootNetworkTrace){
        const local=request=>request.url().startsWith(url+'/');
        const name=request=>new URL(request.url()).pathname;
        page.on('request',request=>{if(local(request))bootNetwork.pending.add(request);});
        page.on('requestfinished',request=>bootNetwork.pending.delete(request));
        page.on('requestfailed',request=>{
            bootNetwork.pending.delete(request);
            if(local(request)&&bootNetwork.failed.length<20)bootNetwork.failed.push({asset:name(request),failure:request.failure()?.errorText});
        });
        page.on('response',response=>{
            if(!local(response.request()))return;
            bootNetwork.responses++;
            if(response.headers()['content-encoding'])bootNetwork.encodedResponses++;
            if(response.status()>=400&&bootNetwork.failed.length<20)
                bootNetwork.failed.push({asset:name(response.request()),status:response.status()});
        });
    }
    await page.route('**/*',route=>route.request().url().startsWith(url+'/') ? route.continue() : route.abort());
    const realmProbe=process.env.OSU_WEB_REALM_PROBE;
    const realmOnly=['1','session','snapshot','mutable'].includes(realmProbe);
    const playFixture=process.env.OSU_WEB_PLAY_FIXTURE==='1';
    if(sliderInput!==undefined&&(!['follow','miss-one'].includes(sliderInput)||!playFixture||realmOnly||!fullBenchmark||
        process.env.OSU_WEB_GPU_MODE!=='default'||!process.env.OSU_WEB_BEATMAP_FIXTURE?.endsWith('lazer-browser-slider-fixture.osz')||
        process.env.OSU_WEB_NOFAIL_FIXTURE!=='1'||process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||
        process.env.OSU_WEB_RULESET_MODE!=='0'||process.env.OSU_WEB_AUTOPLAY_FIXTURE==='1'||
        process.env.OSU_WEB_FIXTURE_HITS==='1'||process.env.OSU_WEB_DRAWABLE_PROFILE==='1'||
        process.env.OSU_WEB_PROFILE_FRAME==='1'||process.env.OSU_WEB_MEASURE_PLAYER==='1'||
        (process.env.OSU_WEB_BENCH_SCALE!==undefined&&process.env.OSU_WEB_BENCH_SCALE!=='1')||
        process.env.OSU_WEB_WARM_REENTRY==='1'||displayTrace))
        throw new Error('Real slider input needs an isolated Standard SoloPlayer fixture, native render scale, and a single test play.');
    if(circleJudgementPoolMode){
        const beatmap=process.env.OSU_WEB_BEATMAP_FIXTURE??'';
        if(!['stock','lazy','excluded'].includes(circleJudgementPoolMode)||!playFixture||realmOnly||displayTrace||
            process.env.OSU_WEB_PLAYER_LOAD_PHASES!=='1'||process.env.OSU_WEB_RULESET_MODE!=='0'||
            process.env.OSU_WEB_WARM_REENTRY==='1')
            throw new Error('Circle judgement pool parity needs one isolated Standard fixture with native load phases.');
        if(circleJudgementPoolMode!=='excluded'&&(!beatmap.endsWith('lazer-browser-dense-fixture.osz')||
            process.env.OSU_WEB_REPLAY_ROUNDTRIP!=='1'||process.env.OSU_WEB_FIXTURE_HITS!=='1'))
            throw new Error('Circle judgement pool A/B requires the exact native dense-hit replay roundtrip.');
        if(circleJudgementPoolMode==='excluded'&&
            !((beatmap.endsWith('lazer-browser-slider-fixture.osz')&&Boolean(sliderInput))||
              (beatmap.endsWith('lazer-browser-dense-fixture.osz')&&process.env.OSU_WEB_AUTOPLAY_FIXTURE==='1')))
            throw new Error('Excluded circle pool control must use real mixed-slider input or native dense ReplayPlayer.');
    }
    const measureArgonRings=process.env.OSU_WEB_ARGON_RING_COST==='1';
    const measureMasks=process.env.OSU_WEB_MASK_COST==='1';
    if(measureMasks&&(!playFixture||process.env.OSU_WEB_MEASURE_PLAYER!=='1'||process.env.OSU_WEB_DRAWABLE_PROFILE==='1'||
        process.env.OSU_WEB_PROFILE_FRAME==='1'||measureArgonRings||displayTrace||
        !(saveMeChartLocked||process.env.OSU_WEB_FIXTURE_HITS==='1'&&process.env.OSU_WEB_REQUIRE_RESULTS==='1')))
        throw new Error('Mask-cost timing needs isolated native 320-hit results or chart-locked Save Me.');
    const inlineArgonCarrier=process.env.OSU_WEB_ARGON_INLINE_CARRIER==='1';
    if(inlineArgonCarrier&&(!playFixture||process.env.OSU_WEB_FIXTURE_HITS!=='1'))
        throw new Error('Argon inline carrier is restricted to the native timing fixture.');
    if(measureArgonRings&&(!playFixture||process.env.OSU_WEB_FIXTURE_HITS!=='1'||process.env.OSU_WEB_MEASURE_PLAYER!=='1'||process.env.OSU_WEB_DRAWABLE_PROFILE==='1'))
        throw new Error('Argon ring timing requires the dense native hit fixture and normal player measurement, not the type profiler.');
    const testModPanels=process.env.OSU_WEB_MOD_PANELS_FIXTURE==='1';
    const testLivePresets=process.env.OSU_WEB_MOD_PRESETS_LIVE_FIXTURE==='1';
    if(testLivePresets&&(!testModPanels||fullBenchmark||process.env.OSU_WEB_RELOAD_FIXTURE==='1'))
        throw new Error('Live preset smoke needs isolated native Mods smoke, without benchmark or initial reload.');
    if(testModPanels&&(!playFixture||!process.env.OSU_WEB_BEATMAP_FIXTURE||process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||
        process.env.OSU_WEB_AUTOPLAY_FIXTURE==='1'||process.env.OSU_WEB_EDITOR_FIXTURE==='1'))
        throw new Error('Mod panel smoke requires a local native solo fixture and normal results.');
    const testReload=process.env.OSU_WEB_RELOAD_FIXTURE==='1';
    const testLibrarySave=process.env.OSU_WEB_LIBRARY_SAVE_NATIVE_BASE64;
    if(testLibrarySave&&(!['managed','native','parity','unsupported','invalid'].includes(testLibrarySave)||
        !testReload||!process.env.OSU_WEB_BEATMAP_FIXTURE||process.env.OSU_WEB_CHECKPOINT_PHASES!=='1'))
        throw Error('Library save trial requires a valid mode, populated reload and checkpoint phases.');
    const testLibraryByteRestore=process.env.OSU_WEB_LIBRARY_BYTE_RESTORE==='1';
    const forceLibraryStringRestore=process.env.OSU_WEB_FORCE_LIBRARY_STRING_RESTORE==='1';
    const testLibraryUninstrumentedReopen=process.env.OSU_WEB_LIBRARY_RELEASE_REOPEN==='1';
    if(forceLibraryStringRestore&&(testLibraryByteRestore||testLibraryUninstrumentedReopen||(!testReload&&!playFixture)))
        throw new Error('Forced string comparator needs synthetic fixture mode and cannot be combined with release probes.');
    if(testLibraryUninstrumentedReopen&&(!testReload||playFixture||realmOnly||
        process.env.OSU_WEB_BOOT_PHASES==='1'||process.env.OSU_WEB_EXPECT_BOOT_BROTLI==='1'||!process.env.OSU_WEB_BEATMAP_FIXTURE))
        throw new Error('Uninstrumented release reopen needs only a synthetic map import and reload.');
    if(testLibraryByteRestore&&(!testReload||!process.env.OSU_WEB_BEATMAP_FIXTURE||
        (process.env.OSU_WEB_BOOT_PHASES!=='1'&&process.env.OSU_WEB_EXPECT_BOOT_BROTLI!=='1')))
        throw new Error('Library byte restore needs populated boot+reload synthetic fixture.');
    const testReplayRoundtrip=process.env.OSU_WEB_REPLAY_ROUNDTRIP==='1';
    if(testReplayRoundtrip&&(!playFixture||realmOnly||testReload||testModPanels||process.env.OSU_WEB_FIXTURE_HITS!=='1'||
        process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||process.env.OSU_WEB_WARM_REENTRY==='1'||
        (process.env.OSU_WEB_SCORE_FIXTURE!=='1'&&process.env.OSU_WEB_REQUIRE_SCORE_RELOAD!=='1')))
        throw new Error('Replay roundtrip requires a separate dense-hit fixture with results, score checkpoint and reload.');

    async function readReplaySummary(setId){
        if(!await page.evaluate(id=>window.osuQueueFixtureReplaySummary?.(id),setId))
            throw new Error('Could not queue fixture replay decode.');
        await page.waitForFunction(()=>Boolean(window.osuReadFixtureReplaySummary?.()),null,{timeout:10000});
        const summary=await page.evaluate(()=>window.osuReadFixtureReplaySummary());
        if(!/^\d+\|\d+\|-?\d+\|-?\d+\|[0-9A-F]{64}$/.test(summary))
            throw new Error('Native fixture replay decode failed: '+summary);
        const [frames,presses,first,last]=summary.split('|').slice(0,4).map(Number);
        if(frames<presses||presses<300||Math.abs(first-1000)>100||Math.abs(last-31305)>100)
            throw new Error('Decoded fixture input did not cover the expected play: '+summary);
        return summary;
    }
    const expectBootBrotli=process.env.OSU_WEB_EXPECT_BOOT_BROTLI==='1';
    const measureBootPhases=expectBootBrotli||process.env.OSU_WEB_BOOT_PHASES==='1';
    if(realmOnly&&measureBootPhases)throw new Error('Boot phases require a full MainMenu boot.');
    if(bootNetworkProfile){
        if(!measureBootPhases||playFixture||testReload||fullBenchmark||process.env.OSU_WEB_BEATMAP_FIXTURE||displayTrace)
            throw new Error('Network emulation requires an isolated, loopback-only MainMenu boot phase run.');
        const {downloadMbit,latencyMs,throughput,watchdogMs}=bootNetworkProfile;
        const networkSession=await page.context().newCDPSession(page);
        await networkSession.send('Network.enable');
        await networkSession.send('Network.emulateNetworkConditions',{
            offline:false,latency:latencyMs,downloadThroughput:throughput,uploadThroughput:throughput,
        });
        // Do not detach until the page closes: the network profile belongs to this target.
        console.log('Synthetic loopback boot network:',JSON.stringify({downloadMbit,uploadMbit:downloadMbit,latencyMs,watchdogMs}));
    }
    const bootIntroProbe=process.env.OSU_WEB_BOOT_INTRO_PROBE;
    if(bootIntroProbe!==undefined){
        if(!['locked','gesture'].includes(bootIntroProbe)||!measureBootPhases||playFixture||testReload||fullBenchmark||
            process.env.OSU_WEB_BEATMAP_FIXTURE||displayTrace)
            throw new Error('Intro probe requires isolated MainMenu boot, with OSU_WEB_BOOT_INTRO_PROBE=locked or gesture.');
        await page.addInitScript(()=>{
            const entries=[];
            let previous;
            window.osuReadBootIntro=()=>entries;
            function poll(){
                const screen=document.querySelector('#surface')?.dataset.screen;
                const audioEnabled=document.querySelector('#sound')?.dataset.audioEnabled==='true';
                const key=screen+'|'+audioEnabled;
                if(screen&&screen!=='None'&&key!==previous){
                    previous=key;
                    entries.push({screen,audioEnabled,msFromNavigation:performance.now()});
                }
                if(screen!=='MainMenu')requestAnimationFrame(poll);
            }
            requestAnimationFrame(poll);
        });
    }
    const query=new URLSearchParams();
    if(propertyDelegates!==undefined)query.set('property-delegates',propertyDelegates);
    if(nativeZip!==undefined)query.set('native-zip',nativeZip);
    if(realmOnly)query.set('realmprobe',realmProbe);
    else {
        if(playFixture||testReload||measureBootPhases||strictImportMode)query.set('fixture','1');
        if(strictImportMode)query.set('strict-import-phases','1');
        if(realImportAttribution&&process.env.OSU_WEB_MANAGED_IMPORT_PHASES==='1')query.set('managed-import-phases','1');
        if(reuseFirstOsuDecode)query.set('reuse-first-osu-decode','1');
        if(firstDecodeParity)query.set('first-decode-parity','1');
        if(strictImportIdb)query.set('strict-import-idb-tasks','1');
        if(strictImportHostTick)query.set('strict-import-host-tick','1');
        if(measureBootPhases)query.set('boot-phases','1');
        if(testModPanels)query.set('mod-panels-fixture','1');
        if(testLivePresets)query.set('mod-presets-live-fixture','1');
        if(playFixture&&process.env.OSU_WEB_MOD_PANEL_TRACE==='1')query.set('mod-panel-trace','1');
        if(playFixture&&process.env.OSU_WEB_MOD_PRESET_CALLBACK_PROBE==='1')query.set('mod-preset-callback-probe','1');
        if(process.env.OSU_WEB_LEGACY_DRAW==='1')query.set('legacy-draw','1');
        if(process.env.OSU_WEB_LEGACY_STATE==='1')query.set('legacy-state','1');
        if(process.env.OSU_WEB_LEGACY_COMMAND==='1')query.set('legacy-command','1');
        if(process.env.OSU_WEB_BATCH_COMMAND==='1')query.set('batch-command','1');
        if(process.env.OSU_WEB_UPDATE_TREE_ATTRIBUTION==='1'){
            if(!playFixture||!fullBenchmark||displayTrace||measureMasks||measureArgonRings||
                ['PROFILE_FRAME','DRAWABLE_PROFILE','MEASURE_TRANSITIONS','PLAYER_LOAD_PHASES'].some(n=>process.env['OSU_WEB_'+n]==='1')||
                !['1',undefined].includes(process.env.OSU_WEB_BENCH_SCALE)||
                process.env.OSU_WEB_PLAYER_SAMPLE_MS!=='16000'||process.env.OSU_WEB_GPU_MODE!=='default'||
                !['FIXTURE_HITS','MEASURE_PLAYER','REQUIRE_RESULTS','REPLAY_ROUNDTRIP','REQUIRE_SCORE_RELOAD'].every(n=>process.env['OSU_WEB_'+n]==='1'))
                throw Error('Only isolated native 320-hit 16s attribution is supported');
            query.set('update-tree-attribution','1');
        }
        if(process.env.OSU_WEB_STREAM_VERTICES)query.set('stream-vbo',process.env.OSU_WEB_STREAM_VERTICES);
        if(process.env.OSU_WEB_SINGLE_DRAW_ROOT==='1')query.set('single-draw-root','1');
        if(process.env.OSU_WEB_MERGE_DRAWS==='1')query.set('merge-draws','1');
        if(process.env.OSU_WEB_PINNED_VERTICES==='1')query.set('pinned-vertices','1');
        if(process.env.OSU_WEB_PROFILE_FRAME==='1')query.set('bench','1');
        if(sharedQuadBatch){
            if(!playFixture||!fullBenchmark||displayTrace||measureMasks||measureArgonRings||directDrawNode||directJudgementLine||
                !(saveMeChartLocked||process.env.OSU_WEB_FIXTURE_HITS==='1'&&process.env.OSU_WEB_REPLAY_ROUNDTRIP==='1'))
                throw Error('Shared automatic batching needs isolated chart-locked Save Me or native dense replay roundtrip.');
            query.set('shared-quad-batch','1');
        }
        if(directDrawNode){
            if(!playFixture||!fullBenchmark||displayTrace||measureMasks||measureArgonRings||
                !(saveMeChartLocked||process.env.OSU_WEB_FIXTURE_HITS==='1'&&process.env.OSU_WEB_REPLAY_ROUNDTRIP==='1'))
                throw Error('Direct draw-node comparison needs untraced chart-locked Save Me or native dense replay roundtrip.');
            query.set('direct-draw-node','1');
        }
        if(directJudgementLine){
            if(!playFixture||!fullBenchmark||saveMeHeadlessTrace)throw Error('Direct judgement line comparison requires a dedicated fullscreen native sample.');
            query.set('direct-judgement-line','1');
        }
        if(skipEmptyTrackers){
            if(!playFixture||!fullBenchmark||process.env.OSU_WEB_UPDATE_TREE_ATTRIBUTION==='1')throw Error('Empty tracker comparison needs a dedicated fullscreen native sample.');
            query.set('skip-empty-trackers','1');
        }
        if(quadEmit){
            if(!['stock','direct'].includes(quadEmit)||!playFixture||process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||
                !['1',undefined].includes(process.env.OSU_WEB_BENCH_SCALE)||displayTrace||
                !(process.env.OSU_WEB_FIXTURE_HITS==='1'||sliderInput))
                throw new Error('Quad emit A/B requires scored native input and 100% render scale.');
            query.set('quad-emit',quadEmit);
        }
        if(playFixture&&process.env.OSU_WEB_PLAYER_LOAD_PHASES==='1')query.set('player-load-phases','1');
        const soloLoader=process.env.OSU_WEB_FIRST_SOLO_LOADER_DELAY;
        if(soloLoader){
            if(!['stock','early'].includes(soloLoader)||!playFixture||process.env.OSU_WEB_PLAYER_LOAD_PHASES!=='1'||process.env.OSU_WEB_REQUIRE_RESULTS!=='1')
                throw Error('First Solo loader trial requires an isolated native results fixture with load phase tracing');
            query.set('first-solo-loader-delay',soloLoader);
        }
        if(circleJudgementPoolMode&&circleJudgementPoolMode!=='stock')query.set('circle-judgement-pools','1');
        const glyphCrop=process.env.OSU_WEB_RESULTS_GLYPH_CROP;
        if(glyphCrop){
            if(!['stock','crop','verify','fallback'].includes(glyphCrop)||!playFixture||process.env.OSU_WEB_PLAYER_LOAD_PHASES!=='1'||
                process.env.OSU_WEB_FIXTURE_HITS!=='1'||process.env.OSU_WEB_REQUIRE_RESULTS!=='1')
                throw new Error('Results glyph diagnostic requires judged dense native Results and load phase tracing.');
            query.set('results-glyph-crop',glyphCrop);
        }
        if(forceLibraryStringRestore)query.set('library-string-restore','1');
        if(process.env.OSU_WEB_CHECKPOINT_PHASES==='1')query.set('checkpoint-timing','1');
        if(testLibrarySave)query.set('library-save-native-base64',testLibrarySave);
        if(process.env.OSU_WEB_NOFAIL_FIXTURE==='1')query.set('nofail-fixture','1');
        if(process.env.OSU_WEB_FIXTURE_HITS==='1')query.set('fixture-hits','1');
        if(testResultsControls)query.set('fixture-results-controls','1');
        const pageRetention=process.env.OSU_WEB_SONG_SELECT_PAGE_RETENTION;
        if(pageRetention){
            if(!testResultsControls||glyphCrop||process.env.OSU_WEB_SONG_SELECT_GLYPH_CROP||!['stock','retain','fallback'].includes(pageRetention))
                throw new Error('Only the native Results actions fixture may add page retention; keep glyph crop defaults.');
            query.set('song-select-page-retention',pageRetention);
        }
        const songSelectGlyphCrop=process.env.OSU_WEB_SONG_SELECT_GLYPH_CROP;
        if(songSelectGlyphCrop){
            if(!testResultsControls||glyphCrop||!['stock','crop','verify'].includes(songSelectGlyphCrop))
                throw new Error('Use the isolated Results action fixture and keep its existing crop in default mode.');
            query.set('song-select-glyph-crop',songSelectGlyphCrop);
        }
        if(sliderInput||firstSliderMode)query.set('fixture-slider-input','1');
        if(firstSliderMode)query.set('fixture-first-slider','1');
        if(progressiveDifficulty==='1')query.set('progressive-difficulty','1');
        if(cooperativeDifficulty)query.set('cooperative-timed-difficulty','1');
        if(aimStableMerge)query.set('aim-stable-merge','1');
        if(deferredSliderPools)query.set('deferred-slider-pools','1');
        if(deferredGameplayPools)query.set('deferred-gameplay-pools','1');
        if(process.env.OSU_WEB_VERIFY_TIMED_DIFFICULTY==='1')query.set('verify-timed-difficulty','1');
        if(process.env.OSU_WEB_NATIVE_DIFFICULTY==='1')query.set('native-difficulty-math','1');
        if(measureArgonRings)query.set('argon-ring-cost','1');
        if(measureMasks)query.set('mask-cost','1');
        if(inlineArgonCarrier)query.set('argon-inline-carrier','1');
        if(testReplayRoundtrip)query.set('replay-roundtrip','1');
        if(process.env.OSU_WEB_DRAWABLE_PROFILE==='1')query.set('drawable-profile','1');
        if(saveMeLateReplay)query.set('late-replay-clock','1');
        if(updateAllocationPath)query.set('replay-update-allocations','1');
        if(replayMiddlePath)query.set('replay-middle','1');
        if(replayMiddleGlTiming)query.set('replay-middle-gl-timing','1');
        if(replayMiddleAllocations)query.set('replay-middle-allocations','1');
        if(sharedPathBatch)query.set('shared-path-batch','1');
    }
    async function gestureBeforeGameStart(){
        const timeout=bootNetworkProfile?.watchdogMs??90000;
        await page.waitForFunction(()=>document.querySelector('#status')?.textContent?.startsWith('Starting .NET runtime'),null,{timeout});
        // A trusted modifier triggers the app's normal first-gesture WebAudio unlock without touching a game control.
        await page.keyboard.press('Shift');
        await page.waitForFunction(()=>document.querySelector('#sound')?.dataset.audioEnabled==='true',null,{timeout:10000});
    }
    let bootMessage;
    try {
        [bootMessage]=await Promise.all([
            measureBootPhases?page.waitForEvent('console',{predicate:message=>message.text().startsWith('Boot phases:'),timeout:bootNetworkProfile?.watchdogMs??90000}):null,
            page.goto(url+(query.size?'/?'+query:''),{waitUntil:'domcontentloaded',...(bootNetworkProfile?{timeout:bootNetworkProfile.navigationMs}:{})}),
            bootIntroProbe==='gesture'?gestureBeforeGameStart():null
        ]);
    }catch(error){
        if(bootNetworkTrace){
            let timer;
            const dom=await Promise.race([
                page.evaluate(()=>({
                    status:document.querySelector('#status')?.textContent?.slice(0,800),
                    screen:document.querySelector('#surface')?.dataset.screen,
                    sceneUpdates:document.querySelector('#surface')?.dataset.sceneUpdates,
                    resources:performance.getEntriesByType('resource').length,
                })).catch(()=>null),
                new Promise(resolve=>{timer=setTimeout(()=>resolve(null),2000);}),
            ]);
            clearTimeout(timer);
            console.error('Early boot failure:',JSON.stringify({
                dom,responses:bootNetwork.responses,encodedResponses:bootNetwork.encodedResponses,
                pending:[...bootNetwork.pending].slice(0,12).map(request=>new URL(request.url()).pathname),
                failed:bootNetwork.failed,errors:errors.slice(-10),
            }));
        }
        throw error;
    }
    if(bootMessage){
        const boot=JSON.parse(bootMessage.text().slice('Boot phases:'.length));
        const milestones=['runtimeCreateStartMs','runtimeCreateEndMs','supportAssetsEndMs','managedResolveStartMs','managedMainEndMs',
            'storageReadStartMs','storageRecordsReadMs','storageLockEndMs','startGameStartMs','startGameEndMs','menuMs'];
        const ms=milestones.map(key=>boot.msFromNavigation?.[key]);
        if(ms.some((value,i)=>!Number.isFinite(value)||value<0||(i>0&&value<ms[i-1]))||!boot.resourceCount||
            !Array.isArray(boot.topResources)||boot.topResources.length===0||!(boot.encodedBodyBytes>0)||
            !(boot.decodedBodyBytes>0)||!(boot.transferBytes>0))throw new Error('Incomplete or inconsistent boot phase measurements.');
        if(expectBootBrotli&&(!boot.topResources.some(resource=>resource.decodedBodySize>resource.encodedBodySize)||
            !(boot.decodedBodyBytes>boot.encodedBodyBytes)))throw new Error('No measured compressed boot transfer.');
        if(bootNetworkProfile){
            const [largest]=boot.topResources;
            const lowerBoundMs=1000*largest.encodedBodySize/bootNetworkProfile.throughput;
            if(largest.responseEnd+250<lowerBoundMs*0.85)
                throw new Error('Largest boot response completed too fast for configured throughput; throttle sample invalid.');
        }
        console.log(bootMessage.text());
        if(bootIntroProbe){
            await page.waitForFunction(()=>window.osuReadBootIntro().some(entry=>entry.screen==='MainMenu'),null,{timeout:5000});
            const trace=await page.evaluate(()=>window.osuReadBootIntro());
            const intro=trace.find(entry=>entry.screen.startsWith('Intro'));
            const menu=trace.find(entry=>entry.screen==='MainMenu');
            const loader=trace.find(entry=>entry.screen==='Loader');
            if(!intro||!menu||intro.audioEnabled!==(bootIntroProbe==='gesture')||menu.audioEnabled!==intro.audioEnabled)
                throw new Error('Invalid intro/audio start protocol: '+JSON.stringify(trace));
            console.log('Boot intro probe:',JSON.stringify({protocol:bootIntroProbe,trace,
                startGameEndToIntroMs:intro.msFromNavigation-boot.msFromNavigation.startGameEndMs,
                loaderToIntroMs:loader?intro.msFromNavigation-loader.msFromNavigation:null,
                introToMenuMs:menu.msFromNavigation-intro.msFromNavigation}));
        }
    }
    try {
        await page.waitForFunction(()=>Number(document.querySelector('#surface').dataset.sceneUpdates)>=3
            || /passed|Exception|Error|failed/i.test(document.querySelector('#status').textContent),{},{timeout:60000});
    } catch (error) {
        errors.push(error.message);
    }
    if (!realmOnly) {
        const firstFrame=await page.locator('#surface').getAttribute('data-scene-updates');
        if (Number(firstFrame)>=3) {
            // Catch render or update exceptions after the initial frames as the loader progresses.
            const later=Number(firstFrame)+12;
            try {
                await page.waitForFunction(count=>{
                    const canvas=document.querySelector('#surface');
                    const label=document.querySelector('#status').textContent;
                    return Number(canvas.dataset.sceneUpdates)>=count || /Exception|Error|failed/i.test(label);
                },later,{timeout:10000});
            } catch (error) {
                errors.push('The game started but stopped producing frames: '+error.message);
            }
        }
        if(process.env.OSU_WEB_FULLSCREEN_CHECK==='1'){
            try{
                const surface=page.locator('#surface');
                const menu=page.locator('#browser-menu');
                await page.locator('#fullscreen').click();
                await page.waitForFunction(()=>{
                    const shell=document.querySelector('#game-shell');
                    const bounds=document.querySelector('#surface').getBoundingClientRect();
                    const rendered=document.querySelector('#surface');
                    return document.fullscreenElement===shell &&
                        Math.abs(bounds.width-innerWidth)<2&&Math.abs(bounds.height-innerHeight)<2 &&
                        rendered.width>=Math.floor(bounds.width)&&rendered.height>=Math.floor(bounds.height);
                },null,{timeout:6000});
                if(await menu.isVisible())throw new Error('Menu was visible immediately after entering fullscreen.');
                await page.waitForFunction(()=>document.querySelector('#sound').dataset.audioEnabled==='true',null,{timeout:6000});
                const chord=async()=>{
                    await page.keyboard.down('F3');
                    await page.keyboard.press('d');
                    await page.keyboard.up('F3');
                };
                await chord();
                if(!await menu.isVisible())throw new Error('F3+D did not show the fullscreen controls.');
                if(process.env.OSU_WEB_SCALE_CHECK==='1'){
                    await page.locator('#render-scale').selectOption('0.7');
                    await page.waitForFunction(()=>{
                        const c=document.querySelector('#surface'),dpr=devicePixelRatio||1;
                        return Math.abs(c.width-innerWidth*dpr*.7)<2 && Math.abs(c.height-innerHeight*dpr*.7)<2 &&
                            Math.abs(c.getBoundingClientRect().width-innerWidth)<2;
                    },null,{timeout:6000});
                    await page.waitForFunction(()=>document.querySelector('#render-stats').textContent.includes('FPS'),null,{timeout:6000});
                    console.log('Verified 70% buffer scale leaves the fullscreen game surface full size.');
                }
                await chord();
                if(await menu.isVisible())throw new Error('F3+D did not hide the fullscreen controls.');
                if(!await surface.evaluate(element=>element===document.activeElement))
                    throw new Error('Closing fullscreen controls did not restore game keyboard focus.');
                if(process.env.OSU_WEB_FULLSCREEN_CAPTURE)
                    await surface.screenshot({path:process.env.OSU_WEB_FULLSCREEN_CAPTURE});
                const controls=page.locator('#fullscreen-menu-toggle');
                if(await controls.count()){
                    await controls.click();
                    if(!await menu.isVisible())throw new Error('On-screen fullscreen controls did not open.');
                }else await chord();
                await page.locator('#fullscreen').click();
                await page.waitForFunction(()=>document.fullscreenElement===null,null,{timeout:6000});
                console.log('Verified viewport-filling fullscreen, F3+D open/close, and audio on the first click.');
                if(process.env.OSU_WEB_SCALE_CHECK==='1'){
                    await page.reload({waitUntil:'domcontentloaded'});
                    await page.waitForFunction(()=>{
                        const data=document.querySelector('#surface').dataset;
                        return Number(data.sceneUpdates)>=3&&Number(data.draws)>0;
                    },null,{timeout:30000});
                    if(await page.locator('#render-scale').inputValue()!=='0.7')throw new Error('Render scale was not restored after reload.');
                    console.log('Verified render scale persisted after reload.');
                }
            }catch(error){errors.push('Fullscreen/audio check: '+error.message);}
        }
        const fixture=process.env.OSU_WEB_BEATMAP_FIXTURE;
        if(fixture){
            try{
                await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true'
                    || document.querySelector('#surface').dataset.failed==='true',null,{timeout:30000});
                if(await page.locator('#surface').getAttribute('data-menu-reached')!=='true')
                    throw new Error('The main menu did not open.');
                if(process.env.OSU_WEB_MEASURE_SELECT==='1'){
                    const startup=await page.evaluate(()=>{
                        const menuMs=performance.now();
                        const resources=performance.getEntriesByType('resource').filter(e=>new URL(e.name).origin===location.origin);
                        const native=resources.find(e=>/\/dotnet\.native\.[^/]*\.wasm$/.test(new URL(e.name).pathname));
                        return {menuMs,resources:resources.length,
                            encodedBodyBytes:resources.reduce((n,e)=>n+e.encodedBodySize,0),
                            nativeWasmBytes:native?.decodedBodySize??null};
                    });
                    console.log('Startup performance:',JSON.stringify(startup));
                }
                trackFirstOsuDecode=firstDecodeParity;
                await page.locator('#file-import').setInputFiles(fixture);
                await page.waitForFunction(()=>{
                    const status=document.querySelector('#file-status');
                    return Boolean(status.dataset.result)||status.textContent.startsWith('Import failed:');
                },null,{timeout:30000});
                const imported=await page.locator('#file-status').getAttribute('data-result');
                if(!imported)throw new Error(await page.locator('#file-status').textContent());
                const actual=JSON.parse(imported);
                if(localArchive){
                    if(actual.title!==process.env.OSU_WEB_EXPECT_MAP_TITLE||actual.difficulties!==1||
                        actual.difficultyNames?.[0]!==process.env.OSU_WEB_EXPECT_DIFFICULTY||actual.rulesets.join()!=='0')
                        throw new Error('Local archive identity does not match the requested map/difficulty.');
                }else if(actual.title!=='Local Browser Timing Fixture'||actual.difficulties!==4||
                    actual.rulesets.join()!=='0,1,2,3')throw new Error('Unexpected game import result: '+imported);
                trackFirstOsuDecode=false;
                console.log('Verified game import:',imported);
                if(strictImportMode){
                    if(await page.locator('#library-status').getAttribute('data-saved')!=='true')
                        throw new Error('Strict import requires a committed fixture.');
                    const prelaunch=strictImportMode==='dense-prelaunch';
                    if(prelaunch){
                        await page.locator('#sound').click();
                        await page.locator('#imported-mode').selectOption('0');
                        await page.locator('#open-imported').click();
                        await page.waitForFunction(()=>performance.getEntriesByName('osu-strict-import:select-loaded-after-tick','mark').length===1
                            &&document.querySelector('#surface').dataset.screen==='SoloSongSelect',null,{timeout:15000});
                    }
                    // Let the task that published the last mark finish; collect its full duration, not a +250 ms ownership window.
                    const strict=await page.evaluate(async includeSelect=>{
                        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                        if(!window.osuReadStrictImportPhases)throw new Error('Long Task API unavailable.');
                        return window.osuReadStrictImportPhases(includeSelect);
                    },prelaunch);
                    console.log('Strict import phase attribution:',JSON.stringify({mode:strictImportMode,...strict}));
                    if(strictImportIdb){
                        const trace=await page.evaluate(()=>window.osuReadStrictImportIdbTrace?.());
                        const names=['writerQueued','writerStart','openCallStart','openCallEnd','openSuccessEvent','openAwaitEnd',
                            'transactionStart','transactionEnd','objectStoreStart','objectStoreEnd','primaryPutStart','primaryPutEnd',
                            'primarySuccessEvent','transactionCompleteEvent','closeStart','closeEnd','writerEnd'];
                        const m=trace?.marks;
                        const times=names.map(n=>m?.[n]);
                        if(times.some((t,i)=>!Number.isFinite(t)||(i&&t<times[i-1]))||
                            m.writerStart<strict.marks['checkpoint-start']||m.writerEnd>strict.marks['checkpoint-end'])
                            throw new Error('Missing or unordered strict import IDB marks.');
                        const span=(name,startMs,endMs)=>{
                            if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<startMs)
                                throw new Error('Invalid synchronous span: '+name);
                            return {name,startMs,endMs,elapsedMs:endMs-startMs};
                        };
                        const spans=[span('openCall',m.openCallStart,m.openCallEnd),
                            span('transactionCall',m.transactionStart,m.transactionEnd),
                            span('objectStoreCall',m.objectStoreStart,m.objectStoreEnd),
                            span('primaryPutCall',m.primaryPutStart,m.primaryPutEnd),span('closeCall',m.closeStart,m.closeEnd)];
                        if('extraPutStart' in m||'extraPutEnd' in m)spans.push(span('extraPutCall',m.extraPutStart,m.extraPutEnd));
                        if('upgradeStart' in m||'upgradeEnd' in m)spans.push(span('upgradeCallback',m.upgradeStart,m.upgradeEnd));
                        const frames=trace.frames.map((f,i)=>{
                            if(f.tickStartMs===null||f.tickEndMs===null||f.frameStartMs<m.writerStart||f.frameEndMs>m.writerEnd||
                                !(f.frameStartMs<=f.tickStartMs&&f.tickEndMs<=f.frameEndMs))
                                throw new Error('Invalid game frame bracket.');
                            return [span('gameFrame:'+i,f.frameStartMs,f.frameEndMs),span('hostTick:'+i,f.tickStartMs,f.tickEndMs)];
                        }).flat();
                        const overlaps=(t,s)=>Math.max(0,Math.min(t.endMs,s.endMs)-Math.max(t.startMs,s.startMs));
                        // Emit the in-flight window, including any strictly-owned import task that crosses in or out.
                        const longTasks=strict.windows.import.owned.filter(t=>t.startMs<m.writerEnd&&t.endMs>m.writerStart).map(t=>({
                            ...t,overlapMs:[...spans,...frames].map(s=>({phase:s.name,ms:overlaps(t,s)})).filter(s=>s.ms>0),
                        }));
                        if(strictImportHostTick){
                            const sampled=trace.frames.map((f,i)=>{
                                const p=f.hostTickPhases;
                                if(!p||Object.values(p).some(x=>!Number.isFinite(x)||x<0)||
                                    ![p.steps,p.updates,p.draws,p.allocatedBytes,p.gen0Collections].every(Number.isSafeInteger)||
                                    p.steps>1||(!p.steps&&(p.updates||p.draws)))
                                    throw new Error('Invalid bounded managed host Tick sample.');
                                const startMs=f.tickStartMs,endMs=f.tickEndMs,wallMs=endMs-startMs;
                                const update=p.updates===1?{wallMs:p.updateMs,treeMs:p.treeMs,maskingMs:p.maskingMs,
                                    drawStateMs:p.drawStateMs,unattributedMs:p.updateMs-p.treeMs-p.maskingMs-p.drawStateMs}:null;
                                const drawMs=p.draws===1?p.drawMs:null;
                                return {index:i,startMs,endMs,wallMs,counts:{step:p.steps,update:p.updates,draw:p.draws},
                                    update,drawMs,unattributedTickMs:p.steps===1&&p.updates<=1&&p.draws<=1
                                        ?wallMs-(update?.wallMs??0)-(drawMs??0):null,
                                    allocatedBytes:p.steps===1?p.allocatedBytes:null,gen0Collections:p.steps===1?p.gen0Collections:null,
                                    taskOverlap:longTasks.map(t=>({startMs:t.startMs,durationMs:t.durationMs,overlapMs:overlaps(t,{startMs,endMs})}))
                                        .filter(t=>t.overlapMs>0)};
                            });
                            if(!sampled.length)throw new Error('No managed Tick samples in strict import writer window.');
                            console.log('Strict import host Tick phase attribution:',JSON.stringify({truncated:trace.frameTruncated,frames:sampled}));
                        }
                        console.log('Strict import IDB task attribution:',JSON.stringify({marks:m,synchronousSpans:spans,
                            frameTruncated:trace.frameTruncated,gameSpans:frames,longTasks,writerElapsedMs:m.writerEnd-m.writerStart,
                            openWaitMs:m.openSuccessEvent-m.openCallEnd,requestAfterPutMs:m.primarySuccessEvent-m.primaryPutEnd,
                            transactionCompletionAfterRequestMs:m.transactionCompleteEvent-m.primarySuccessEvent}));
                    }
                }
                if(firstDecodeParity){
                    const digest=await page.evaluate(id=>window.osuReadImportedParity(id),actual.id);
                    if(!/^[A-F0-9]{64}$/.test(digest))throw Error('Missing Save Me import parity digest.');
                    console.log('Verified Save Me import digest:',digest);
                    await page.reload({waitUntil:'domcontentloaded'});
                    await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true' &&
                        typeof window.osuReadImportedParity==='function',null,{timeout:35000});
                    const reopened=await page.evaluate(id=>({digest:window.osuReadImportedParity(id),map:JSON.parse(window.osuReadLocalBeatmap(id)||'null')}),actual.id);
                    if(reopened.digest!==digest||reopened.map?.id!==actual.id||reopened.map?.files!==actual.files||reopened.map?.filesPresent!==actual.files)
                        throw Error('Save Me import metadata or durable files changed after reopen: '+JSON.stringify(reopened));
                    console.log('Verified imported Save Me after reload:',JSON.stringify({digest,files:reopened.map.filesPresent}));
                }
                if(testReload){
                    const saved=await page.locator('#library-status').getAttribute('data-saved');
                    if(saved!=='true')throw new Error(await page.locator('#library-status').textContent());
                    if(testLibrarySave){
                        const rows=librarySavePhases.filter(phase=>phase.source==='import');
                        const row=rows[0];
                        const native=testLibrarySave==='native'||testLibrarySave==='parity';
                        const parity=testLibrarySave==='parity';
                        const wire=native?'native-js':{managed:'managed',unsupported:'managed-unsupported',invalid:'managed-invalid-native'}[testLibrarySave];
                        if(rows.length!==1||row.saveMode!==testLibrarySave||row.saveWire!==wire||!row.committed||
                            row.writerAttempts!==1||row.exactParity!==parity||row.durableParity!==parity||
                            !Number.isInteger(row.zipBytes)||row.zipBytes<=0||!Number.isInteger(row.entries)||row.entries<=0||
                            row.base64Chars!==Math.ceil(row.zipBytes/3)*4||
                            [row.captureInteropMs,row.zipMs,row.base64Ms,row.writerQueueMs,row.idbWriteMs].some(ms=>!Number.isFinite(ms)||ms<0)||
                            (native?(!Number.isFinite(row.nativeEncodeMs)||row.nativeEncodeMs<0||(!parity&&row.base64Ms!==0)):
                                row.nativeEncodeMs!==null))
                            throw Error('Missing or inconsistent library save fixture result: '+JSON.stringify(rows));
                        console.log('Verified library save fixture:',testLibrarySave,wire);
                    }
                    const [restoreBoot]=await Promise.all([
                        measureBootPhases?page.waitForEvent('console',{predicate:m=>m.text().startsWith('Boot phases:'),timeout:90000}):null,
                        testLibraryUninstrumentedReopen?page.goto(url,{waitUntil:'domcontentloaded'}):page.reload({waitUntil:'domcontentloaded'}),
                    ]);
                    await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true'
                        || document.querySelector('#surface').dataset.failed==='true',null,{timeout:35000});
                    if(restoreBoot){
                        const boot=JSON.parse(restoreBoot.text().slice('Boot phases:'.length)), restore=boot.libraryZipRestore;
                        const durations=[boot.libraryIdbReadMs,restore?.decodeMs,restore?.openAndValidateMs,restore?.extractMs,restore?.databaseEntryMs];
                        if(!boot.restoringLibrary||!(boot.libraryBase64Chars>0)||!(restore?.zipBytes>0)||!(restore?.expandedBytes>0)||
                            !(restore?.entries>0)||durations.some(ms=>!Number.isFinite(ms)||ms<0)||restore.databaseEntryMs>restore.extractMs)
                            throw new Error('Missing populated library restore phases.');
                        if(testLibraryByteRestore&&(boot.libraryRestoreWire!=='byte-array'||
                            !Number.isFinite(boot.libraryBrowserDecodeMs)||boot.libraryBrowserDecodeMs<0||restore.decodeMs!==0))
                            throw new Error('Populated reload did not take the browser byte restore path.');
                        if(forceLibraryStringRestore&&(boot.libraryRestoreWire!=='base64-string'||boot.libraryBrowserDecodeMs!==null))
                            throw new Error('Forced string comparator did not use the legacy library path.');
                        console.log(restoreBoot.text());
                    }
                    if(testLibraryUninstrumentedReopen){
                        const plain=new URL(page.url());
                        if(plain.origin!==new URL(url).origin||plain.search||plain.hash||
                            await page.evaluate(()=>typeof window.osuReadLocalBeatmap)!=='undefined')
                            throw new Error('Release reopen must be same-origin with application fixture hooks disabled.');
                        await page.waitForFunction(()=>document.querySelector('#surface').dataset.screen==='MainMenu' ||
                            document.querySelector('#surface').dataset.failed==='true',null,{timeout:15000});
                        if(await page.locator('#surface').getAttribute('data-screen')!=='MainMenu'||
                            await page.locator('#library-status').textContent()!=='Browser library restored.'||errors.length)
                            throw new Error('Plain release reopen did not reach MainMenu with a restored browser library.');
                        console.log('Verified hook-free release reopened a populated browser library at MainMenu.');

                        // The normal application does not expose a DOM song catalog or
                        // test model reader. Re-enter the original fixture URL solely
                        // for exact durable record/file verification on this origin.
                        await page.goto(url+(query.size?'/?'+query:''),{waitUntil:'domcontentloaded'});
                        await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true' ||
                            document.querySelector('#surface').dataset.failed==='true',null,{timeout:35000});
                    }
                    if(await page.locator('#surface').getAttribute('data-menu-reached')!=='true')
                        throw new Error('Fixture verification reopen did not reach the menu.');
                    const restored=await page.evaluate(id=>window.osuReadLocalBeatmap(id),actual.id);
                    if(!restored)throw new Error('Imported set missing after page reload.');
                    const restoredSet=JSON.parse(restored);
                    if(restoredSet.id!==actual.id||restoredSet.title!==actual.title||restoredSet.difficulties!==actual.difficulties||
                        restoredSet.rulesets.join()!==actual.rulesets.join()||restoredSet.files!==actual.files||
                        restoredSet.files<5||restoredSet.filesPresent!==restoredSet.files)
                        throw new Error('Incomplete library restore: '+restored);
                    console.log(testLibraryUninstrumentedReopen
                        ? 'Verified exact set and asset retention on fixture reentry after the plain release reopen:'
                        : 'Verified map library after reload:',restored);
                }
                if(playFixture){
                    await page.locator('#sound').click();
                    const mode=process.env.OSU_WEB_RULESET_MODE;
                    if(mode!==undefined)await page.locator('#imported-mode').selectOption(mode);
                    await page.locator('#open-imported').click();
                    await page.waitForFunction(()=>document.querySelector('#surface').dataset.screen==='SoloSongSelect'
                        || document.querySelector('#surface').dataset.failed==='true',null,{timeout:15000});
                    if(await page.locator('#surface').getAttribute('data-screen')!=='SoloSongSelect')
                        throw new Error('Did not reach SoloSongSelect.');
                    console.log('Verified song select for imported fixture.');
                    if(process.env.OSU_WEB_MOD_CLICK_NO_PROBE==='1'){
                        if(testModPanels)throw new Error('Keep probe-free and instrumented Mods tests separate.');
                        const canvas=page.locator('#surface');
                        await page.waitForTimeout(600);
                        const point=await canvas.evaluate(element=>{
                            const rect=element.getBoundingClientRect();
                            return {x:rect.left+205.50537*rect.width/element.clientWidth,y:rect.top+434.72592*rect.height/element.clientHeight};
                        });
                        const out='tools/artifacts';
                        await page.screenshot({path:join(out,'mods-probe-free-before.png')});
                        console.log('Mods probe-free phase: before real input',JSON.stringify(point));
                        await page.mouse.click(point.x,point.y);
                        await page.waitForTimeout(1250);
                        await page.screenshot({path:join(out,'mods-probe-free-after.png')});
                        if(errors.length)throw new Error('Browser errors after hook-free Mods click: '+errors.join('; '));
                        console.log('Mods probe-free phase: survived real input, inspect screenshot for panel');
                        await page.keyboard.press('Escape');
                        await page.waitForTimeout(500);
                        if(await canvas.getAttribute('data-screen')!=='SoloSongSelect')throw new Error('Expected to remain in song select after closing Mods.');
                    }
                    if(testModPanels){
                        console.log('Native mod fixture phase: before first observation');
                        const initial=await (await page.waitForFunction(()=>{
                            if(document.querySelector('#surface').dataset.failed==='true')throw new Error(document.querySelector('#status').textContent);
                            const s=window.osuFixtureModPanels?.();
                            return s?.closed&&s.logical>0&&s.expected>0&&Number.isFinite(s.buttonX)&&Number.isFinite(s.buttonY)?s:false;
                        },null,{timeout:10000})).jsonValue();
                        console.log('Native mod fixture phase: before real input',JSON.stringify(initial));
                        if(initial.selected!==0)throw new Error('Expected fresh mod-free solo song select.');
                        if(process.env.OSU_WEB_MOD_PANELS_EXPECT_DEFER==='1'&&initial.prepared!==0)
                            throw new Error('Panels were prepared before first opening: '+JSON.stringify(initial));
                        if(process.env.OSU_WEB_MOD_PANELS_KEY==='1'){
                            await page.locator('#surface').focus();
                            await page.keyboard.press('F1');
                        }else{
                            const click=await page.evaluate(()=>{
                                const s=window.osuFixtureModPanels();
                                const c=document.querySelector('#surface'),rect=c.getBoundingClientRect();
                                return {x:rect.left+s.buttonX*rect.width/c.clientWidth,y:rect.top+s.buttonY*rect.height/c.clientHeight};
                            });
                            await page.mouse.click(click.x,click.y);
                        }
                        console.log('Native mod fixture phase: real input sent');
                        const opened=await (await page.waitForFunction(()=>{
                            if(document.querySelector('#surface').dataset.failed==='true')throw new Error(document.querySelector('#status').textContent);
                            const s=window.osuFixtureModPanels?.();
                            return s?.visible&&s.ready&&s.attached>0&&s.expected===s.attached?s:false;
                        },null,{timeout:10000})).jsonValue();
                        console.log('Native mod fixture phase: attached panels ready',JSON.stringify(opened));
                        if(testLivePresets){
                            const command=op=>page.evaluate(operation=>window.osuFixturePresetLiveCommand(operation),op);
                            async function waitPresetPanels(expected){
                                const deadline=Date.now()+10000;
                                let actual;
                                do{
                                    if(errors.length||managedErrors.length)throw new Error('Preset notification errors: '+[...errors,...managedErrors].join('; '));
                                    actual=await command('read');
                                    if(actual===expected)return;
                                    if(actual==='closed'||actual==='disabled'||actual==='unexpected')break;
                                    await page.waitForTimeout(80);
                                }while(Date.now()<deadline);
                                throw new Error('Expected live preset panels '+expected+', observed '+actual);
                            }
                            await waitPresetPanels('open|');
                            if(await command('create')!=='written')throw new Error('Fixture preset create was rejected.');
                            await waitPresetPanels('open|A:A-fixture:first:1|B:B-fixture:second:2');
                            if(await command('rename')!=='written')throw new Error('Fixture preset rename was rejected.');
                            await waitPresetPanels('open|B:0B-fixture:renamed:1|A:A-fixture:first:2');
                            if(await command('delete')!=='written')throw new Error('Fixture preset delete was rejected.');
                            await waitPresetPanels('open|');
                            console.log('Verified live Realm preset inserts, rename/reorder and deletions without reopening Mods.');
                        }
                        await page.keyboard.press('Escape');
                        const closed=await (await page.waitForFunction(()=>{
                            if(document.querySelector('#surface').dataset.failed==='true')throw new Error(document.querySelector('#status').textContent);
                            const s=window.osuFixtureModPanels?.();
                            return s?.closed?s:false;
                        },null,{timeout:5000})).jsonValue();
                        if(closed.selected!==initial.selected||opened.selected!==initial.selected)
                            throw new Error('Opening/closing the mods overlay changed the selected mods.');
                        console.log('Verified native mod panels:',JSON.stringify({initial,opened,closed}));
                    }
                    if(process.env.OSU_WEB_EDITOR_FIXTURE==='1'){
                        const opened=await page.evaluate(()=>window.osuFixtureEditor());
                        if(!opened)throw new Error('Native editor did not accept the selected fixture.');
                        await page.waitForFunction(()=>document.querySelector('#surface').dataset.screen==='Editor'
                            || document.querySelector('#surface').dataset.failed==='true',null,{timeout:25000});
                        if(await page.locator('#surface').getAttribute('data-screen')!=='Editor')
                            throw new Error('Did not enter the native editor.');
                        const edited=await page.evaluate(()=>window.osuSaveFixtureEditor());
                        if(!edited)throw new Error('The native editor could not save the fixture.');
                        const current=JSON.parse(await page.evaluate(id=>window.osuReadLocalBeatmap(id),actual.id));
                        if(!current.difficultyNames.includes('Browser Edit Verified'))throw new Error('The edited difficulty is missing from the database.');
                        await page.locator('#save-library').click();
                        await page.waitForFunction(()=>document.querySelector('#library-status').dataset.saved==='true',null,{timeout:15000});
                        await page.reload({waitUntil:'domcontentloaded'});
                        await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true',null,{timeout:35000});
                        const after=JSON.parse(await page.evaluate(id=>window.osuReadLocalBeatmap(id),actual.id));
                        if(!after.difficultyNames.includes('Browser Edit Verified')||after.filesPresent!==after.files)
                            throw new Error('The editor change or its files did not survive reload.');
                        console.log('Verified native editor save and reload:',after.difficultyNames);
                    } else {
                    if(fullBenchmark){
                        const scale=process.env.OSU_WEB_BENCH_SCALE;
                        if(scale)await page.locator('#render-scale').selectOption(scale);
                        await page.locator('#fullscreen').click();
                        await page.waitForFunction(()=>document.fullscreenElement?.id==='game-shell',null,{timeout:6000});
                    }
                    if(process.env.OSU_WEB_MEASURE_SELECT==='1'){
                        const perf=await page.evaluate(async()=>{
                            await new Promise(resolve=>setTimeout(resolve,1500));
                            const canvas=document.querySelector('#surface');
                            const started=performance.now();
                            const initial=Number(canvas.dataset.sceneUpdates);
                            const initialDraws=Number(canvas.dataset.draws);
                            let prev=-1;
                            const intervals=[];
                            await new Promise(resolve=>{
                                const sample=timestamp=>{
                                    if(prev>=0)intervals.push(timestamp-prev);
                                    prev=timestamp;
                                    if(performance.now()-started<5000)requestAnimationFrame(sample);
                                    else resolve();
                                };
                                requestAnimationFrame(sample);
                            });
                            const elapsedMs=performance.now()-started;
                            const frames=Number(canvas.dataset.sceneUpdates)-initial;
                            const ordered=intervals.sort((a,b)=>a-b);
                            const p95Ms=ordered[Math.ceil(ordered.length*.95)-1];
                            const draws=Number(canvas.dataset.draws)-initialDraws;
                            return {screen:canvas.dataset.screen,frames,draws,elapsedMs,fps:frames/(elapsedMs/1000),p95Ms,
                                buffer:{width:canvas.width,height:canvas.height}};
                        });
                        console.log('Song select performance:',JSON.stringify(perf));
                    }
                    const box=await page.locator('#surface').boundingBox();
                    if(!box)throw new Error('Game surface not visible.');
                    // The actual in-game osu! button occupies the lower-right corner of song select.
                    const autoFixture=process.env.OSU_WEB_AUTOPLAY_FIXTURE==='1';
                    if(process.env.OSU_WEB_NOFAIL_FIXTURE==='1'){
                        if(autoFixture)throw new Error('Choose original autoplay or the input-free native player test, not both.');
                        if(!await page.evaluate(()=>window.osuSetFixtureNoFail?.()))
                            throw new Error('NoFail is available only in the isolated Standard benchmark.');
                        await page.waitForFunction(()=>window.osuFixtureNoFailSelected?.()===true,null,{timeout:5000});
                    }
                    if(firstSliderMode){
                        const relax=firstSliderMode==='relax';
                        if(!await page.evaluate(({id,relax})=>window.osuPrepareFixtureFirstSlider?.(id,relax),{id:actual.id,relax}))
                            throw new Error('Native first-slider mod setup refused.');
                        await page.waitForFunction(({id,relax})=>{
                            const s=window.osuFixtureFirstSliderState?.(id);
                            return s?.screen==='SoloSongSelect'&&s.relax===relax;
                        },{id:actual.id,relax},{timeout:5000});
                    }
                    if(loadTrace){
                        await browser.startTracing(page,{path:loadTrace,screenshots:false,categories:[
                            'devtools.timeline','v8','disabled-by-default-v8.cpu_profiler','blink.user_timing'
                        ]});
                        loadTracing=true;
                    }
                    if(autoFixture)await page.keyboard.down('Control');
                    try{
                        await page.mouse.click(box.x+box.width*.95,box.y+box.height*.94);
                        if(autoFixture)await page.waitForFunction(()=>document.querySelector('#surface').dataset.screen!=='SoloSongSelect',
                            null,{timeout:6000});
                    }finally{if(autoFixture)await page.keyboard.up('Control');}
                    await page.waitForFunction(()=>{
                        const {screen,failed}=document.querySelector('#surface').dataset;
                        return /^(SoloPlayer|ReplayPlayer|Player)$|Results/.test(screen??'')||failed==='true';
                    },null,{timeout:playerEntryTimeout});
                    if(loadTracing){
                        await browser.stopTracing();
                        loadTracing=false;
                    }
                    const screen=await page.locator('#surface').getAttribute('data-screen');
                    if(firstSliderMode&&await page.locator('#surface').getAttribute('data-failed')==='true'){
                        const status=await page.locator('#status').textContent();
                        console.log('Native first-slider crash:',JSON.stringify({mode:firstSliderMode,screen,status,managedErrors}));
                        throw new Error(status);
                    }
                    if(!/^(SoloPlayer|ReplayPlayer|Player)$|Results/.test(screen??''))
                        throw new Error('Player did not start; current screen is '+screen);
                    if(autoFixture&&screen!=='ReplayPlayer'&&!screen?.includes('Results'))throw new Error('Native autoplay did not open ReplayPlayer.');
                    if(testModPanels&&screen!=='SoloPlayer')throw new Error('Mod panel smoke did not continue to native SoloPlayer.');
                    if(process.env.OSU_WEB_NOFAIL_FIXTURE==='1'&&screen!=='SoloPlayer')throw new Error('Did not open the native SoloPlayer.');
                    if(mode!==undefined){
                        const current=await page.evaluate(()=>window.osuCurrentRuleset());
                        if(current!==Number(mode))throw new Error('Wrong gameplay ruleset: '+current);
                        console.log('Verified selected ruleset:',current);
                    }
                    console.log('Verified offline fixture reached:',screen);
                    if(quadEmit){
                        if(screen!=='SoloPlayer')throw new Error('Quad emit proof requires SoloPlayer.');
                        await page.evaluate(()=>window.osuReadAndResetQuadEmit());
                    }
                    if(firstSliderMode){
                        const relax=firstSliderMode==='relax';
                        if(screen!=='SoloPlayer')throw new Error('First-slider trial did not enter native SoloPlayer.');
                        const trigger=await page.evaluate(({id,relax})=>{
                            window.osuFirstSliderPointer={trusted:0,trustedDown:0};
                            addEventListener('pointermove',ev=>{
                                if(ev.isTrusted)window.osuFirstSliderPointer.trusted++;
                            },true);
                            addEventListener('pointerdown',ev=>{
                                if(ev.isTrusted)window.osuFirstSliderPointer.trustedDown++;
                            },true);
                            return {id,relax};
                        },{id:actual.id,relax});
                        await page.waitForFunction(({id,relax})=>{
                            const t=window.osuInputFixtureTime?.(), state=window.osuFixtureFirstSliderState?.(id);
                            if(document.querySelector('#surface').dataset.failed==='true')return true;
                            if(!Number.isFinite(t)||state?.screen!=='SoloPlayer'||state.relax!==relax)return false;
                            if(t<0)window.osuFirstSliderSawLeadIn=true;
                            return window.osuFirstSliderSawLeadIn&&t>=0;
                        },trigger,{timeout:8000});
                        const stateRead=({id,withPath=false})=>{
                            const c=document.querySelector('#surface');
                            if(c.dataset.failed==='true')return {failed:true,status:document.querySelector('#status').textContent};
                            const time=window.osuInputFixtureTime?.();
                            const state=window.osuFixtureFirstSliderState?.(id);
                            if(!withPath)return {time,state,pointer:window.osuFirstSliderPointer,screen:c.dataset.screen};
                            const first=window.osuInputSliderFixtureManifest(id)?.events[0];
                            if(first?.start!==1000||first.end!==1600||first.positions.length!==25||time>450)
                                throw new Error('Wrong or late first-slider native fixture.');
                            const b=c.getBoundingClientRect();
                            return {time,state,path:first.positions.map(([x,y])=>[b.left+x*b.width/c.clientWidth,b.top+y*b.height/c.clientHeight])};
                        };
                        const verifyNoCrash=s=>{
                            if(!s.failed)return;
                            console.log('Native first-slider crash:',JSON.stringify({mode:firstSliderMode,status:s.status,time:s.time,managedErrors}));
                            throw new Error(s.status);
                        };
                        const ready=await page.evaluate(stateRead,{id:actual.id,withPath:true});
                        verifyNoCrash(ready);
                        await page.mouse.move(...ready.path[0]);
                        let down=false, previous=-Infinity, verified=false, firstHead=false;
                        try{
                            const deadline=Date.now()+10000;
                            while(Date.now()<deadline){
                                const s=await page.evaluate(stateRead,{id:actual.id});
                                verifyNoCrash(s);
                                if(s.screen!=='SoloPlayer'||s.state?.relax!==relax||!Number.isFinite(s.time)||s.time<previous)
                                    throw new Error('First-slider native scene/mod/clock changed before proof.');
                                previous=s.time;
                                const head=s.state.great+s.state.ok+s.state.meh;
                                if(s.time<1400&&head===1&&s.state.miss===0)firstHead=true;
                                if(firstHead&&s.state.tail===1&&s.state.tick===1){
                                    if(s.pointer.trusted<3||s.pointer.trustedDown!==(relax?0:1))
                                        throw new Error('First-slider proof did not use the expected trusted pointer input.');
                                    console.log('Verified native first slider:',JSON.stringify({mode:firstSliderMode,time:s.time,stats:s.state,pointer:s.pointer}));
                                    verified=true;
                                    break;
                                }
                                if(s.time>=1710)throw new Error('First slider did not score its head, tick and tail: '+JSON.stringify(s.state));
                                if(!relax&&!down&&s.time>=994){
                                    await page.mouse.down();
                                    down=true;
                                }
                                const p=s.time<=1012?0:Math.min(24,24*(s.time-1000)/600), i=Math.floor(p);
                                const a=ready.path[i], b=ready.path[Math.min(i+1,24)], t=p-i;
                                await page.mouse.move(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t);
                                await page.waitForTimeout(8);
                            }
                        }finally{if(down)await page.mouse.up();}
                        if(!verified)throw new Error('First slider result proof did not complete in time.');
                    }
                    let sliderMapId,sliderScore;
                    if(sliderInput){
                        if(screen!=='SoloPlayer')throw new Error('Native slider input requires SoloPlayer.');
                        // Screen announcement precedes the native clock's reset from 0 to its -1000 ms lead-in.
                        // Wait for that real lead-in to advance back past zero before projecting and dispatching input.
                        await page.waitForFunction(()=>{
                            const t=window.osuInputFixtureTime?.();
                            if(!Number.isFinite(t))return false;
                            if(t<0)window.osuSliderSawLeadIn=true;
                            const previous=window.osuSliderPreviousLeadInTime;
                            window.osuSliderPreviousLeadInTime=t;
                            if(t>400)throw new Error('Native slider lead-in was not observed before the first note.');
                            return window.osuSliderSawLeadIn===true&&t>=0&&t>previous;
                        },null,{timeout:7000});
                        sliderMapId=await page.evaluate(({id,negative})=>{
                            const target=document.querySelector('#surface');
                            const expectedBuffer=[1920,1080];
                            const armWall=performance.now();
                            const inputTime=window.osuInputFixtureTime();
                            const asNumber=n=>Number.isFinite(n)?n:String(n);
                            function canvasState(){
                                const {left,top,width,height}=target.getBoundingClientRect();
                                const cw=target.clientWidth,ch=target.clientHeight;
                                const dpr=window.devicePixelRatio||1;
                                const renderScaleControl=document.querySelector('#render-scale')?.value??null;
                                return {
                                    rect:[left,top,width,height],client:[cw,ch],buffer:[target.width,target.height],expectedBuffer,
                                    viewport:[innerWidth,innerHeight],dpr,renderScaleControl,
                                    backingPixelsPerCssPixelAtDpr:[asNumber(target.width/(cw*dpr)),asNumber(target.height/(ch*dpr))],
                                    fullscreenElement:document.fullscreenElement?.id??null,
                                    focused:document.hasFocus(),focusElement:document.activeElement?.id??null,
                                    hidden:document.hidden,visibility:document.visibilityState,screen:target.dataset.screen??null,
                                    sceneUpdates:target.dataset.sceneUpdates??null,
                                };
                            }
                            const initial=canvasState();
                            console.log('Slider input diagnostic: '+JSON.stringify({kind:'arming',wallMs:armWall,time:asNumber(inputTime),...initial}));
                            const m=window.osuInputSliderFixtureManifest(id);
                            if(!m?.mapId||m.events.length!==92||m.events.filter(o=>o.positions.length===25).length!==20||
                                m.events.some((o,i)=>!Number.isFinite(o.start)||!Number.isFinite(o.end)||o.end<o.start||
                                    (i&&o.start-m.events[i-1].end<70)||![1,25].includes(o.positions.length)||
                                    o.positions.some(p=>p.length!==2||!p.every(Number.isFinite)))||
                                inputTime<0||inputTime>400)throw new Error('Missing/late native Standard slider manifest.');
                            const {left,top,width,height}=target.getBoundingClientRect();
                            const cw=target.clientWidth,ch=target.clientHeight;
                            if(!width||!height||!cw||!ch||document.hidden||target.width!==1920||target.height!==1080||
                                initial.renderScaleControl!=='1'||initial.backingPixelsPerCssPixelAtDpr.some(scale=>!Number.isFinite(scale)||Math.abs(scale-1)>.001))
                                throw new Error('Slider fixture requires 100% render scale and a visible native 1920x1080 canvas: '+JSON.stringify(initial));
                            const firstSlide=m.events.find(o=>o.positions.length===25);
                            const corners=[[1,1],[cw-1,1],[1,ch-1],[cw-1,ch-1]];
                            const distance=corner=>Math.min(...firstSlide.positions.map(p=>Math.hypot(p[0]-corner[0],p[1]-corner[1])));
                            const away=corners.sort((a,b)=>distance(b)-distance(a))[0];
                            if(negative&&distance(away)<Math.min(cw,ch)*.3)
                                throw new Error('Negative slider control has no safely distant position.');
                            const state=window.osuSliderInputState={complete:false,error:null,window:null};
                            let index=0,held=false,releaseAt=0,previous=-Infinity;
                            let startWall,startUpdates,previousStamp;
                            const intervals=[];
                            function press(down){
                                target.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code:'KeyZ',key:'z',bubbles:true}));
                                held=down;
                            }
                            function move(x,y){
                                target.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',bubbles:true,
                                    clientX:left+x*width/cw,clientY:top+y*height/ch}));
                            }
                            function next(stamp){
                                let time, prior=previous;
                                try{
                                    time=window.osuInputFixtureTime();
                                    if(!Number.isFinite(time)||time<previous||document.hidden||target.width!==1920||target.height!==1080||
                                        target.clientWidth!==cw||target.clientHeight!==ch||document.fullscreenElement?.id!=='game-shell'||
                                        target.dataset.screen!=='SoloPlayer'){
                                        const invalid=[];
                                        if(!Number.isFinite(time))invalid.push('non-finite-clock');
                                        if(time<prior)invalid.push('clock-regressed');
                                        if(document.hidden)invalid.push('hidden');
                                        if(target.width!==1920||target.height!==1080)invalid.push('buffer-changed');
                                        if(target.clientWidth!==cw||target.clientHeight!==ch)invalid.push('client-size-changed');
                                        if(document.fullscreenElement?.id!=='game-shell')invalid.push('fullscreen-ended');
                                        if(target.dataset.screen!=='SoloPlayer')invalid.push('scene-changed');
                                        throw new Error('Slider fixture left stable native play: '+invalid.join(', '));
                                    }
                                    previous=time;
                                    if(held&&time>=releaseAt){press(false);index++;}
                                    const o=m.events[index];
                                    if(o&&(held||time>=o.start-6)){
                                        const slider=o.positions.length===25;
                                        const offset=time-o.start;
                                        if(!held&&offset>40)throw new Error('Missed input scheduling window at '+o.start);
                                        if(negative&&o===firstSlide&&offset>=350&&offset<=640)move(...away);
                                        else{
                                            const step=slider?Math.max(0,Math.min(24,24*offset/(o.end-o.start))):0;
                                            const lo=Math.floor(step),hi=Math.min(lo+1,o.positions.length-1),a=o.positions[lo],b=o.positions[hi];
                                            const blend=step-lo;
                                            move(a[0]+(b[0]-a[0])*blend,a[1]+(b[1]-a[1])*blend);
                                        }
                                        if(!held){press(true);releaseAt=slider?o.end+40:time+24;}
                                    }
                                    if(time>=5000&&time<21000){
                                        if(startWall===undefined){startWall=performance.now();startUpdates=Number(target.dataset.sceneUpdates);}
                                        if(previousStamp!==undefined)intervals.push(stamp-previousStamp);
                                        previousStamp=stamp;
                                    }else if(time>=21000&&!state.window&&startWall!==undefined){
                                        const n=intervals.length;
                                        if(n<100)throw new Error('Missing stable slider timing samples.');
                                        intervals.sort((a,b)=>a-b);
                                        const dt=performance.now()-startWall;
                                        if(dt<15000||dt>17000)throw new Error('Slider benchmark clock did not advance at normal speed.');
                                        const pct=p=>intervals[Math.ceil(n*p)-1];
                                        state.window={gameWindowMs:[5000,21000],wallMs:dt,samples:n,
                                            gameUpdatesPerSecond:(Number(target.dataset.sceneUpdates)-startUpdates)*1000/dt,
                                            rafIntervalP95Ms:pct(.95),rafIntervalP99Ms:pct(.99),rafIntervalMaxMs:intervals[n-1]};
                                    }
                                    if(index<m.events.length)requestAnimationFrame(next);
                                    else{
                                        if(!state.window)throw new Error('Short slider benchmark window.');
                                        state.complete=true;
                                    }
                                }catch(e){
                                    const expected=m.events[index];
                                    const now=performance.now();
                                    state.failure={
                                        kind:'frame-rejected',wallMs:now,msFromArm:now-armWall,stamp,
                                        time:asNumber(time),previous:asNumber(prior),index,held,releaseAt,
                                        object:expected?{start:expected.start,end:expected.end}:null,
                                        expectedClient:[cw,ch],expectedRect:[left,top,width,height],...canvasState(),
                                    };
                                    state.error=String(e);
                                    if(held)press(false);
                                    console.log('Slider input diagnostic: '+JSON.stringify({...state.failure,error:state.error}));
                                }
                            }
                            requestAnimationFrame(next);
                            return m.mapId;
                        },{id:actual.id,negative:sliderInput==='miss-one'});
                    }
                    if(process.env.OSU_WEB_FIXTURE_HITS==='1'){
                        if(process.env.OSU_WEB_NOFAIL_FIXTURE!=='1'||process.env.OSU_WEB_REQUIRE_RESULTS!=='1'||!fixture.endsWith('lazer-browser-dense-fixture.osz')||screen!=='SoloPlayer')
                            throw new Error('The browser input smoke supports only the local generated dense Standard fixture.');
                        await page.waitForFunction(()=>Number.isFinite(window.osuInputFixtureTime?.()),null,{timeout:5000});
                        await page.evaluate(()=>{
                            const target=document.querySelector('#surface');
                            let index=0, keyDown=false, releaseAt=0;
                            function key(hold){
                                target.dispatchEvent(new KeyboardEvent(hold?'keydown':'keyup',{code:'KeyZ',key:'z',bubbles:true}));
                                keyDown=hold;
                            }
                            function next(){
                                const time=window.osuInputFixtureTime();
                                if(!Number.isFinite(time)){if(keyDown)key(false);return;}
                                if(keyDown&&time>=releaseAt)key(false);
                                const noteTime=1000+index*95;
                                if(index<320&&time>=noteTime-6){
                                    if(keyDown)key(false);
                                    const projection=window.osuInputFixtureProjection();
                                    if(!projection)throw new Error('Missing fixture playfield projection.');
                                    const box=target.getBoundingClientRect();
                                    const scaleX=box.width/target.clientWidth;
                                    const scaleY=box.height/target.clientHeight;
                                    const x=128+64*(index%5), y=80+48*((index*3)%6);
                                    const clientX=box.left+(projection.x+(projection.right-projection.x)*x/512)*scaleX;
                                    const clientY=box.top+(projection.y+(projection.bottom-projection.y)*y/384)*scaleY;
                                    target.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',clientX,clientY,bubbles:true}));
                                    key(true);
                                    releaseAt=time+24;
                                    index++;
                                }
                                if(index<320||keyDown)requestAnimationFrame(next);
                            }
                            requestAnimationFrame(next);
                        });
                    }
                    if(replayMiddlePath){
                        const min=340000, max=390000;
                        const workload='Save Me [Tragedy], native Auto, 1080p/100%, chart 340-390s';
                        const identity={browserVersion:browser.version(),mainIntegrity:digest,workload};
                        await mkdir(dirname(replayMiddlePath),{recursive:true});
                        const passes=[];
                        const cpuSession=replayMiddleCpuProfile?await page.context().newCDPSession(page):null;
                        if(cpuSession){
                            await cpuSession.send('Profiler.enable');
                            await cpuSession.send('Profiler.setSamplingInterval',{interval:500});
                        }
                        for(let pass=1;pass<=2;pass++){
                            const lower=pass===1?334000:331000;
                            const heartbeat=setInterval(()=>console.log('Replay middle waiting:',JSON.stringify({pass,utc:new Date().toISOString()})),30000);
                            try {
                                await page.waitForFunction(({lower,min})=>{
                                    const t=window.osuReplayFixtureTime?.();
                                    const surface=document.querySelector('#surface');
                                    return t>=lower&&t<min-500&&surface.dataset.screen==='ReplayPlayer'&&
                                        surface.width===1920&&surface.height===1080&&document.fullscreenElement?.id==='game-shell';
                                },{lower,min},{timeout:pass===1?505000:35000,polling:150});
                            } finally { clearInterval(heartbeat); }
                            const timelinePath=replayMiddleTimeline?replayMiddlePath+'.pass'+pass+'.chrome.json':null;
                            if(timelinePath){
                                if(await lstat(timelinePath).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))
                                    throw Error('Preserve prior middle trace: '+timelinePath);
                                const categories=replayMiddleCpuProfile?['blink.user_timing']:[
                                    'blink.user_timing','devtools.timeline','toplevel','renderer.scheduler','v8','disabled-by-default-v8.gc',
                                ];
                                await browser.startTracing(page,{path:timelinePath,screenshots:false,categories});
                                displayTracing=true;
                            }
                            const cpuProfilePath=cpuSession?replayMiddlePath+'.pass'+pass+'.cpuprofile':null;
                            if(cpuSession){
                                if(await lstat(cpuProfilePath).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))
                                    throw Error('Preserve prior CPU sample: '+cpuProfilePath);
                                await cpuSession.send('Profiler.start');
                            }
                            const started=await page.evaluate(timeline=>{
                                const syncMs=timeline?performance.mark('osu-middle-clock-start').startTime:null;
                                if(!PerformanceObserver.supportedEntryTypes.includes('longtask')||!window.osuBeginReplayMiddle())
                                    throw Error('Cannot start the middle-replay trace.');
                                const rows=[];
                                const add=entries=>entries.forEach(e=>rows.push({startMs:e.startTime,durationMs:e.duration}));
                                const observer=new PerformanceObserver(list=>add(list.getEntries()));
                                observer.observe({entryTypes:['longtask']});
                                window.osuFinishMiddleTasks=()=>{add(observer.takeRecords()); observer.disconnect(); return rows;};
                                return {chartMs:window.osuReplayFixtureTime(),audio:window.osuAudioClock?.()?.state??'unknown',syncMs};
                            },replayMiddleTimeline);
                            if(started.audio!=='running')throw Error('Replay audio clock not running: '+JSON.stringify(started));
                            console.log('Replay middle recording started:',JSON.stringify({pass,...started}));
                            await page.waitForFunction(max=>window.osuReplayFixtureTime()>=max&&
                                document.querySelector('#surface').dataset.screen==='ReplayPlayer',max,{timeout:85000,polling:100});
                            const trace=await page.evaluate(async timeline=>{
                                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                                const syncEndMs=timeline?performance.mark('osu-middle-clock-end').startTime:null;
                                const frameRows=window.osuEndReplayMiddle();
                                const longTasks=window.osuFinishMiddleTasks();
                                const allocations=window.osuReadReplayDrawAllocations?.()??null;
                                return {frameRows,longTasks,allocations,audio:window.osuAudioClock?.()?.state??'unknown',visible:document.visibilityState,syncEndMs};
                            },replayMiddleTimeline);
                            const rows=trace.frameRows;
                            if(cpuSession){
                                const {profile}=await cpuSession.send('Profiler.stop');
                                if(!profile.samples?.length||profile.samples.length!==profile.timeDeltas?.length)
                                    throw Error('Incomplete renderer CPU sample.');
                                await writeFile(cpuProfilePath,JSON.stringify(profile),{flag:'wx'});
                            }
                            const first=rows[0],last=rows.at(-1);
                            if(rows.length<400||trace.audio!=='running'||trace.visible!=='visible'||first.ChartMs<min||first.ChartMs>min+150||
                                last.ChartMs<max||last.ChartMs>max+150||rows.some((r,i)=>!Number.isFinite(r.ChartMs)||!Number.isFinite(r.StepMs)||
                                    (replayMiddleGlTiming ? r.Alive!==-1||r.Entered!==-1||r.Exited!==-1||r.CountMs!==0 :
                                        r.Alive<=0||r.Entered<0||r.Exited<0)||!Number.isInteger(r.WebGlInteropCalls)||r.WebGlInteropCalls<0||
                                    !Number.isFinite(r.DrawStateMs)||!Number.isFinite(r.OtherStepMs)||i>0&&(r.ChartMs<rows[i-1].ChartMs||r.RafMs<=rows[i-1].RafMs)))
                                throw Error('Replay middle frame trace failed validation: '+JSON.stringify({count:rows.length,first,last,audio:trace.audio}));
                            if(replayMiddleGlTiming&&rows.some(r=>![r.WebGlJsMs,r.WebGlJsMaxCallMs,r.WasmBytesBefore,r.WasmBytesAfter].every(Number.isFinite)||
                                r.WebGlJsMs<r.WebGlJsMaxCallMs||r.WebGlJsMaxCallMs<0||r.WasmBytesBefore<=0||r.WasmBytesAfter<r.WasmBytesBefore))
                                throw Error('Missing or invalid WebGL / WASM timing for middle replay capture.');
                            if(timelinePath&&rows.some(r=>![r.PrepareDrawMs,r.TraverseDrawMs,r.FinishDrawMs,r.BatchSubmitMs].every(x=>Number.isFinite(x)&&x>=0)))
                                throw Error('Managed draw phase measurements missing.');
                            if(replayMiddleAllocations&&(!trace.allocations||trace.allocations.SampledFrames<10||trace.allocations.OverflowedCalls||
                                trace.allocations.OverflowedBytes||trace.allocations.SampledFrames!==rows.filter(r=>r.DrawAllocationSampled).length||
                                rows.some(r=>![r.StepAllocatedBytes,r.DrawAllocatedBytes,r.DrawMaxGenCollections].every(x=>Number.isInteger(x)&&x>=0))))
                                throw Error('Managed allocation measurements missing, overflowed or inconsistent.');
                            const intervals=rows.slice(1).map((r,i)=>r.RafMs-rows[i].RafMs).sort((a,b)=>a-b);
                            const percentile=(xs,p)=>xs[Math.ceil(xs.length*p)-1];
                            const counts=rows.map(r=>r.CountMs).sort((a,b)=>a-b);
                            const summary={pass,frames:rows.length,startChartMs:first.ChartMs,endChartMs:last.ChartMs,
                                p95Ms:percentile(intervals,.95),p99Ms:percentile(intervals,.99),above33ms:intervals.filter(t=>t>33.333).length,
                                above50ms:intervals.filter(t=>t>50).length,countProbeP95Ms:percentile(counts,.95)};
                            passes.push({summary,...trace,syncStartMs:started.syncMs,timelinePath,cpuProfilePath});
                            if(pass===1)
                                await writeFile(replayMiddlePath+'.pass1.json',JSON.stringify({...identity,partial:true,passes}),{flag:'wx'});
                            if(timelinePath){
                                displayTracing=false;
                                await browser.stopTracing();
                            }
                            console.log('Replay middle pass:',JSON.stringify(summary));
                            if(pass===1&&!await page.evaluate(()=>window.osuRewindReplayMiddle()))
                                throw Error('Native replay rewind failed; do not compare different pages.');
                        }
                        if(cpuSession){
                            await cpuSession.send('Profiler.disable');
                            await cpuSession.detach();
                        }
                        await writeFile(replayMiddlePath,JSON.stringify({...identity,passes}),{flag:'wx'});
                        console.log('Replay middle pair recorded:',replayMiddlePath);
                    }
                    if(updateAllocationPath){
                        if(!await page.evaluate(()=>typeof window.osuStartReplayUpdateAllocations==='function'))
                            throw Error('Update allocation fixture is not published.');
                        await page.waitForFunction(()=>window.osuReplayFixtureTime?.()>=41000&&window.osuReplayFixtureTime()<42800,
                            null,{timeout:65000,polling:150});
                        if(!await page.evaluate(()=>window.osuStartReplayUpdateAllocations()))
                            throw Error('Cannot start the update allocation window.');
                        await page.waitForFunction(()=>window.osuReplayFixtureTime?.()>=59000,null,{timeout:22000,polling:100});
                        const observation=await page.evaluate(()=>({
                            ...window.osuStopReplayUpdateAllocations(),audio:window.osuAudioClock?.()?.state??'unknown',
                            visible:document.visibilityState,screen:document.querySelector('#surface')?.dataset.screen,
                        }));
                        const rows=observation.Rows,s=observation.Allocation,first=rows[0],last=rows.at(-1);
                        await mkdir(dirname(updateAllocationPath),{recursive:true});
                        const raw={...observation,mainIntegrity:digest,browserVersion:browser.version()};
                        await writeFile(updateAllocationPath+'.checkpoint.json',JSON.stringify({...raw,partial:true}),{flag:'wx'});
                        if(rows.length<400||observation.visible!=='visible'||observation.screen!=='ReplayPlayer'||observation.audio!=='running'||
                            first.ChartMs<43000||first.ChartMs>43150||last.ChartMs<59000||last.ChartMs>59150||
                            s?.SampledFrames<20||s?.OverflowedCalls||s?.OverflowedBytes||s?.SampledFrames!==rows.filter(r=>r.Sampled).length||
                            rows.some((r,i)=>![r.TreeBytes,r.MaskBytes,r.DrawStateBytes,r.TotalBytes].every(v=>Number.isInteger(v)&&v>=0)||
                                i>0&&(r.ChartMs<rows[i-1].ChartMs||r.RafMs<=rows[i-1].RafMs)))
                            throw Error('Invalid Save Me update allocation capture: '+JSON.stringify({frames:rows.length,first,last,s,audio:observation.audio}));
                        await writeFile(updateAllocationPath,JSON.stringify(raw),{flag:'wx'});
                        console.log('Replay update allocation capture:', JSON.stringify({frames:rows.length,first:first.ChartMs,last:last.ChartMs,output:updateAllocationPath}));
                    }
                    const waitForSaveMeChartWindow=async()=>{
                        if(!saveMeChartLocked){await page.waitForTimeout(45000);return;}
                        if(!await page.evaluate(()=>typeof window.osuReplayFixtureTime==='function'))
                            throw Error('Chart locking requires a published stage with the replay clock fixture.');
                        await page.waitForFunction(time=>document.querySelector('#surface').dataset.screen==='ReplayPlayer'&&
                            window.osuReplayFixtureTime()>=time,saveMeChartStartMs,{timeout:65000,polling:20});
                    };
                    if(process.env.OSU_WEB_DRAWABLE_PROFILE==='1'){
                        if(saveMeLateDrawable)await waitForSaveMeChartWindow();
                        else await page.waitForTimeout(11500);
                        if(saveMeLateDrawable&&(await page.locator('#surface').getAttribute('data-screen')!=='ReplayPlayer'||saveMeLateProfile))throw new Error('Late type profiling requires isolated native replay before capture.');
                        const startChartMs=saveMeLateDrawable?await page.evaluate(()=>window.osuReplayFixtureTime?.()??null):null;
                        await page.evaluate(()=>window.osuSetDrawableProfiler(true));
                        // The first built-in report may contain just one frame after enabling it.
                        await page.waitForTimeout(1400);
                        await page.waitForFunction(()=>window.osuDrawableProfile().length>0,null,{timeout:10000,polling:150});
                        const profile=await page.evaluate(()=>window.osuDrawableProfile());
                        await page.evaluate(()=>window.osuSetDrawableProfiler(false));
                        if(saveMeLateDrawable&&(await page.locator('#surface').getAttribute('data-screen')!=='ReplayPlayer'||!Array.isArray(profile)||profile.length===0))throw new Error('No late drawable type report on native replay.');
                        console.log('Drawable profile:',JSON.stringify(profile));
                        if(saveMeLateDrawable&&startChartMs!==null){
                            const endChartMs=await page.evaluate(()=>window.osuReplayFixtureTime());
                            if(!Number.isFinite(startChartMs)||!Number.isFinite(endChartMs)||endChartMs<=startChartMs)
                                throw Error('Invalid Save Me chart clock during drawable profiling.');
                            if(saveMeChartLocked&&(startChartMs<saveMeChartStartMs||startChartMs-saveMeChartStartMs>150))
                                throw Error('Drawable profile started outside the locked chart window: '+startChartMs);
                            console.log('Drawable profile chart window:',JSON.stringify({startChartMs,endChartMs}));
                        }
                    }
                    if(process.env.OSU_WEB_PINNED_VERTICES==='1'&&await page.locator('#surface').getAttribute('data-vertex-transport')!=='pinned')
                        throw new Error('Configured pinned vertex transport did not activate.');
                    if(process.env.OSU_WEB_PROFILE_FRAME==='1'){
                        const requestedOffset=Number(process.env.OSU_WEB_PROFILE_OFFSET_MS??1400);
                        const offset=Number.isFinite(requestedOffset)?Math.max(0,Math.min(20000,requestedOffset)):1400;
                        await page.waitForTimeout(saveMeLateProfile?45000:offset);
                        if(saveMeLateProfile&&await page.locator('#surface').getAttribute('data-screen')!=='ReplayPlayer')
                            throw new Error('Save Me left the native Auto replay before late phase profiling.');
                        await page.evaluate(()=>window.osuResetBenchmark());
                        await page.waitForFunction(()=>Boolean(document.querySelector('#surface').dataset.benchmark),null,{timeout:15000});
                        console.log('Player profiler:',await page.locator('#surface').getAttribute('data-benchmark'));
                        if(quadEmit){
                            if(await page.locator('#surface').getAttribute('data-screen')!=='SoloPlayer')throw new Error('Quad emit sample left gameplay.');
                            const activated=await page.evaluate(()=>window.osuReadAndResetQuadEmit());
                            if(activated!==(quadEmit==='direct'))throw new Error('Unexpected quad emit during gameplay: '+activated);
                            console.log('Verified native quad emit gameplay mode:',quadEmit,'activated:',activated);
                        }
                    }
                    if(process.env.OSU_WEB_MEASURE_PLAYER==='1'&&!saveMeLateProfile&&!saveMeLateDrawable&&!replayMiddlePath&&!updateAllocationPath){
                        if(saveMeLateReplay)await waitForSaveMeChartWindow();
                        else await page.waitForTimeout(1200);
                        if(saveMeLateReplay&&await page.locator('#surface').getAttribute('data-screen')!=='ReplayPlayer')
                            throw new Error('Save Me left the native Auto replay before the late sample.');
                        const requestedSample=Number(process.env.OSU_WEB_PLAYER_SAMPLE_MS??3500);
                        const sampleMs=Number.isFinite(requestedSample)?Math.max(1000,Math.min(20000,requestedSample)):3500;
                        if(displayTrace){
                            await mkdir(dirname(displayTrace),{recursive:true});
                            await browser.startTracing(page,{path:displayTrace,screenshots:false,categories:[
                                'benchmark','cc','viz','blink.user_timing','devtools.timeline','graphics.pipeline','disabled-by-default-display.framedisplayed'
                            ]});
                            displayTracing=true;
                        }
                        if(measureArgonRings)await page.evaluate(()=>window.osuSetArgonRingCapture(true));
                        if(measureMasks)await page.evaluate(()=>window.osuSetBrowserMaskCostCapture(true));
                        let presentationPids;
                        if(qpc){
                            if(qpcAnchors||sampleMs<16000)throw new Error('Capture one uninterrupted native gameplay sample of at least 16 seconds.');
                            presentationPids=await ownedChromePids();
                            console.log('Owned Chrome browser and GPU PIDs:',JSON.stringify(presentationPids));
                            qpcAnchors=makeQpcAnchors(qpc,name=>page.evaluate(mark=>{
                                const surface=document.querySelector('#surface');
                                if(document.visibilityState!=='visible'||!document.hasFocus()||!document.fullscreenElement||
                                    surface.dataset.screen!=='SoloPlayer'||surface.width!==1920||surface.height!==1080||
                                    document.querySelector('#render-scale')?.value!=='1')
                                    throw new Error('QPC anchor was not in focused fullscreen 1080p native gameplay.');
                                performance.mark(mark);
                            },name));
                            for(let i=0;i<3;i++)await qpcAnchors.bracket('before');
                        }
                        const performanceResult=await page.evaluate(async ({sampleMs,captureTrace,requireContinuity,updateTreeAttribution,saveMeLateReplay})=>{
                            if(captureTrace){
                                const surface=document.querySelector('#surface');
                                if(document.visibilityState!=='visible'||!document.hasFocus()||!document.fullscreenElement||surface.width!==1920||surface.height!==1080)
                                    throw new Error('Display trace requires focused fullscreen native 1920x1080 canvas.');
                                performance.mark('osu-benchmark-start');
                            }
                            const canvas=document.querySelector('#surface');
                            if(updateTreeAttribution){
                                if(canvas.dataset.screen!=='SoloPlayer'||canvas.width!==1920||canvas.height!==1080||!document.fullscreenElement)
                                    throw Error('Attribution requires fullscreen native 1080p SoloPlayer');
                                window.osuStartOuterUpdateTree();
                            }
                            const readReplayClock=saveMeLateReplay&&window.osuReplayFixtureTime;
                            const startChartMs=readReplayClock?readReplayClock():null;
                            const start=performance.now();
                            const initial=Number(canvas.dataset.sceneUpdates);
                            const initialDraws=Number(canvas.dataset.draws);
                            const seen=new Set();
                            const times=[];
                            let last;
                            await new Promise((resolve,reject)=>{
                                const next=timestamp=>{
                                    if(requireContinuity&&(document.visibilityState!=='visible'||!document.hasFocus()||
                                        !document.fullscreenElement||canvas.dataset.screen!=='SoloPlayer'||canvas.width!==1920||canvas.height!==1080||
                                        document.querySelector('#render-scale')?.value!=='1')){
                                        reject(new Error('Focus, view size or gameplay continuity changed during the presentation sample.'));
                                        return;
                                    }
                                    seen.add(canvas.dataset.screen);
                                    if(last!==undefined)times.push(timestamp-last);
                                    last=timestamp;
                                    if(performance.now()-start<sampleMs&&['SoloPlayer','ReplayPlayer'].includes(canvas.dataset.screen))requestAnimationFrame(next);
                                    else resolve();
                                };
                                requestAnimationFrame(next);
                            });
                            const ms=performance.now()-start;
                            if(captureTrace)performance.mark('osu-benchmark-end');
                            const outerUpdateTree=updateTreeAttribution?window.osuStopOuterUpdateTree():null;
                            if(updateTreeAttribution&&(ms<16000||ms>16500||seen.size!==1||!seen.has('SoloPlayer')||
                                canvas.dataset.screen!=='SoloPlayer'||canvas.width!==1920||canvas.height!==1080||!document.fullscreenElement))
                                throw Error('Attribution window did not finish in native gameplay');
                            const updates=Number(canvas.dataset.sceneUpdates)-initial;
                            const sorted=times.sort((a,b)=>a-b);
                            const draws=Number(canvas.dataset.draws)-initialDraws;
                            const pct=p=>sorted[Math.ceil(sorted.length*p)-1]??null;
                            let chartWindow;
                            if(readReplayClock){
                                const endChartMs=readReplayClock();
                                if(!Number.isFinite(startChartMs)||!Number.isFinite(endChartMs)||endChartMs<=startChartMs)
                                    throw Error('Invalid Save Me chart clock during late sample.');
                                chartWindow={startChartMs,endChartMs};
                            }
                            return {...(outerUpdateTree?{outerUpdateTree}:{}),...(chartWindow?{chartWindow}:{}),screens:[...seen],ms,updates,draws,fps:updates/(ms/1000),samples:sorted.length,
                                buffer:{width:canvas.width,height:canvas.height},
                                p50Ms:pct(.50),p95Ms:pct(.95),p99Ms:pct(.99),
                                over10Ms:sorted.filter(ms=>ms>10).length,over20Ms:sorted.filter(ms=>ms>20).length};
                        },{sampleMs,captureTrace:Boolean(displayTrace),requireContinuity:Boolean(qpc),updateTreeAttribution:process.env.OSU_WEB_UPDATE_TREE_ATTRIBUTION==='1',saveMeLateReplay});
                        if(qpcAnchors){
                            for(let i=0;i<3;i++)await qpcAnchors.bracket('after');
                            const after=await ownedChromePids();
                            if(after.browser!==presentationPids.browser||after.gpu!==presentationPids.gpu)
                                throw new Error('The owned browser or GPU process changed during the presentation sample.');
                        }
                        if(displayTrace){
                            displayTracing=false;
                            await browser.stopTracing();
                            console.log(saveMeHeadlessTrace?'Headless Chromium pipeline trace:':'Foreground Chromium trace:',displayTrace);
                        }
                        if(measureArgonRings)await page.evaluate(()=>window.osuSetArgonRingCapture(false));
                        if(measureMasks)await page.evaluate(()=>window.osuSetBrowserMaskCostCapture(false));
                        if(saveMeLateReplay&&(performanceResult.ms<sampleMs||performanceResult.screens.join()!=='ReplayPlayer'))
                            throw new Error('The late Save Me sample did not stay in native Auto playback.');
                        if(saveMeChartLocked&&(!performanceResult.chartWindow||performanceResult.chartWindow.startChartMs<saveMeChartStartMs||
                            performanceResult.chartWindow.startChartMs-saveMeChartStartMs>150||
                            Math.abs(performanceResult.chartWindow.endChartMs-performanceResult.chartWindow.startChartMs-performanceResult.ms)>150))
                            throw Error('Late replay did not cover the expected chart segment: '+JSON.stringify(performanceResult.chartWindow));
                        if(measureMasks&&saveMeChartLocked)await reportMaskCosts(page);
                        if(performanceResult.outerUpdateTree)
                            console.log('Native update tree attribution:',JSON.stringify({windowMs:performanceResult.ms,rows:performanceResult.outerUpdateTree}));
                        else
                            console.log('Player performance:',JSON.stringify(performanceResult));
                    }
                    if(process.env.OSU_WEB_STREAM_VERTICES||process.env.OSU_WEB_PINNED_VERTICES==='1'){
                        const glError=await page.evaluate(()=>document.querySelector('#surface').getContext('webgl2').getError());
                        if(glError!==0)throw new Error('WebGL error after streaming vertices: '+glError);
                    }
                    if(process.env.OSU_WEB_REQUIRE_PATH==='1'){
                        await page.waitForFunction(()=>{
                            const counts=window.osuPathDrawCounts?.();
                            return counts?.every(n=>n>0) || document.querySelector('#surface').dataset.failed==='true';
                        },null,{timeout:8000});
                        const pathResult=await page.evaluate(()=>({
                            counts:window.osuPathDrawCounts?.(),
                            error:document.querySelector('#surface').getContext('webgl2').getError()
                        }));
                        if(pathResult.error||!pathResult.counts?.every(n=>n>0))
                            throw new Error('Path prepass/composite did not render: '+JSON.stringify(pathResult));
                        console.log('Verified slider path draw phases:',JSON.stringify(pathResult));
                        if(process.env.OSU_WEB_PATH_CAPTURE){
                            const target=process.env.OSU_WEB_PATH_CAPTURE;
                            await mkdir(dirname(target),{recursive:true});
                            await page.screenshot({path:target});
                        }
                    }
                    if(process.env.OSU_WEB_REQUIRE_RESULTS==='1'){
                        await page.waitForFunction(()=>{
                            const data=document.querySelector('#surface').dataset;
                            return (data.screen??'').includes('Results')||data.failed==='true';
                        },null,{timeout:(process.env.OSU_WEB_REQUIRE_PATH==='1'||process.env.OSU_WEB_NOFAIL_FIXTURE==='1')?45000:20000});
                        const resultScreen=await page.locator('#surface').getAttribute('data-screen');
                        if(!resultScreen?.includes('Results'))throw new Error('Did not finish the offline fixture: '+resultScreen);
                        console.log('Verified ruleset results:',resultScreen);
                        if(quadEmit){
                            const activated=await page.evaluate(()=>window.osuReadAndResetQuadEmit());
                            if(activated!==(quadEmit==='direct'))throw new Error('Unexpected quad emit activation: '+activated);
                            console.log('Verified native quad emit mode:',quadEmit,'activated:',activated);
                        }
                        if(sliderInput){
                            const state=await page.evaluate(()=>window.osuSliderInputState);
                            if(resultScreen!=='SoloResultsScreen'||!state?.complete||state.error||!state.window)
                                throw new Error('Slider input runner did not complete: '+JSON.stringify(state));
                            const score=await (await page.waitForFunction(({setId,mapId})=>
                                window.osuInputSliderFixtureScore(setId,mapId),{setId:actual.id,mapId:sliderMapId},{timeout:10000})).jsonValue();
                            const missed=Number(sliderInput==='miss-one');
                            if(score.great!==92||score.otherCircle!==0||score.tick!==20-missed||score.tickMiss!==missed||score.tail!==20-missed)
                                throw new Error('Unexpected native slider judgments: '+JSON.stringify({mode:sliderInput,score}));
                            sliderScore=score;
                            console.log('Verified native slider input judgments:',JSON.stringify({mode:sliderInput,score}));
                            console.log('Native slider input timing (game updates and rAF, not displayed FPS):',JSON.stringify(state.window));
                        }
                        if(testModPanels){
                            await page.waitForFunction(()=>window.osuLocalScoreCount?.()>0,null,{timeout:10000});
                            console.log('Verified local score after native mod panel smoke:',await page.evaluate(()=>window.osuLocalScoreCount()));
                        }
                        if(process.env.OSU_WEB_FIXTURE_HITS==='1'){
                            const greats=await page.evaluate(()=>window.osuInputFixtureGreats());
                            if(greats<250)throw new Error('Local input smoke produced too few genuine Great judgments: '+greats);
                            if((qpc||testResultsControls)&&greats!==320)throw new Error('This fixture requires exactly 320 genuine Great judgments: '+greats);
                            console.log('Verified genuine fixture input judgments:',greats,'Great out of 320 circles');
                            if(measureMasks){
                                if(greats!==320)throw new Error('Mask-cost reference requires 320 genuine Great judgments: '+greats);
                                await reportMaskCosts(page);
                            }
                            if(measureArgonRings){
                                const [rate,...records]=(await page.evaluate(()=>window.osuReadArgonRingCost())).split(';');
                                const rows=records.map(record=>record.split(',').map(Number));
                                if(!rows.length||!rows.some(row=>row[12]>0)||!rows.every(row=>row.length===13))
                                    throw new Error('Argon ring timing returned no valid explosion sample.');
                                if(inlineArgonCarrier&&rows.some(row=>row[6]||row[8]||row[10]))
                                    throw new Error('Inline Argon carrier unexpectedly traversed the Box leaf.');
                                const stats=values=>{
                                    values.sort((a,b)=>a-b);
                                    return {p50:values[Math.ceil(values.length*.5)-1],p95:values[Math.ceil(values.length*.95)-1],max:values.at(-1)};
                                };
                                const count=index=>stats(rows.map(row=>row[index]));
                                const ms=(index,subtract=-1)=>stats(rows.map(row=>Math.max(0,row[index]-(subtract>=0?row[subtract]:0))*1000/Number(rate)));
                                console.log('Argon ring costs:', JSON.stringify({frames:rows.length,uniqueRingUpdates:count(12),ringUpdateVisits:count(0),
                                    ringApplyCalls:count(2),ringDrawVisits:count(4),leafUpdateVisits:count(6),leafApplyCalls:count(8),leafDrawVisits:count(10),
                                    ringUpdateInclusiveMs:ms(1),ringUpdateExcludingLeafMs:ms(1,7),leafUpdateMs:ms(7),
                                    ringApplyMs:ms(3),leafApplyMs:ms(9),ringDrawDispatchInclusiveMs:ms(5),
                                    ringDrawDispatchExcludingLeafMs:ms(5,11),leafDrawDispatchMs:ms(11)}));
                            }
                        }
                    }
                    if(testResultsControls){
                        const setId=actual.id;
                        const before=(await(await page.waitForFunction(id=>{
                            const snapshot=window.osuResultsControlsFixtureState?.(id);
                            return snapshot?.screen==='SoloResultsScreen'&&!snapshot.popoverOpen&&snapshot.alpha>=.99?snapshot:false;
                        },setId,{timeout:10000})).jsonValue());
                        const startUrl=page.url();
                        async function clickResultsControl(control){
                            const point=await page.evaluate(({id,control})=>{
                                const target=document.querySelector('#surface');
                                const state=window.osuResultsControlsFixtureState?.(id);
                                const centre=state?.[control];
                                if(state?.screen!=='SoloResultsScreen'||state.popoverOpen||state.alpha<.99||
                                    !centre?.every(Number.isFinite)||!target.clientWidth||!target.clientHeight)
                                    throw new Error('Native Results control is not ready: '+control);
                                const b=target.getBoundingClientRect();
                                const x=b.left+centre[0]*b.width/target.clientWidth;
                                const y=b.top+centre[1]*b.height/target.clientHeight;
                                if(document.visibilityState!=='visible'||document.elementFromPoint(x,y)!==target)
                                    throw new Error('Native Results control does not hit-test to the game canvas: '+control);
                                return {x,y};
                            },{id:setId,control});
                            await page.mouse.click(point.x,point.y);
                        }
                        await clickResultsControl('collection');
                        await page.waitForFunction(({id,mapId})=>{
                            const s=window.osuResultsControlsFixtureState?.(id);
                            return s?.screen==='SoloResultsScreen'&&s.mapId===mapId&&s.popoverOpen;
                        },{id:setId,mapId:before.mapId},{timeout:5000});
                        await page.keyboard.press('Escape');
                        await page.waitForFunction(({id,mapId})=>{
                            const s=window.osuResultsControlsFixtureState?.(id);
                            return s?.screen==='SoloResultsScreen'&&s.mapId===mapId&&!s.popoverOpen;
                        },{id:setId,mapId:before.mapId},{timeout:5000});
                        console.log('Verified native Results Collection click and Escape close.');
                        await clickResultsControl('retry');
                        await page.waitForFunction(({id,mapId})=>{
                            const s=window.osuResultsControlsFixtureState?.(id);
                            return s?.screen==='SoloPlayer'&&s.mapId===mapId;
                        },{id:setId,mapId:before.mapId},{timeout:20000});
                        if(page.url()!==startUrl)throw new Error('Retry navigated the browser instead of opening the same native map.');
                        console.log('Verified native Results Retry click and same map:',before.mapId);
                    }
                    if(process.env.OSU_WEB_WARM_REENTRY==='1'){
                        if(process.env.OSU_WEB_SCORE_FIXTURE==='1'||process.env.OSU_WEB_REQUIRE_SCORE_RELOAD==='1'||process.env.OSU_WEB_REQUIRE_RESULTS!=='1')
                            throw new Error('Measure warm reentry after Results, separately from the reload test.');
                        if(process.env.OSU_WEB_MEASURE_TRANSITIONS==='1'){
                            await page.waitForTimeout(2600);
                            transitionMeasurements=await page.evaluate(()=>window.osuTransitionMeasurements());
                        }
                        await page.keyboard.press('Escape');
                        await page.waitForFunction(()=>document.querySelector('#surface').dataset.screen==='SoloSongSelect',null,{timeout:15000});
                        await page.waitForTimeout(650);
                        await page.evaluate(()=>{
                            const canvas=document.querySelector('#surface');
                            window.osuWarmReentry=new Promise(resolve=>{
                                window.addEventListener('pointerdown',()=>{
                                    const begin=performance.now();
                                    let previous, maxRafGapMs=0, gapsOver50Ms=0;
                                    const next=timestamp=>{
                                        if(previous!==undefined){
                                            const gap=timestamp-previous;
                                            maxRafGapMs=Math.max(maxRafGapMs,gap);
                                            if(gap>50)gapsOver50Ms++;
                                        }
                                        previous=timestamp;
                                        const ms=performance.now()-begin;
                                        const screen=canvas.dataset.screen;
                                        if(screen==='SoloPlayer'||ms>15000||canvas.dataset.failed==='true')resolve({screen,ms,maxRafGapMs,gapsOver50Ms});
                                        else requestAnimationFrame(next);
                                    };
                                    requestAnimationFrame(next);
                                },{capture:true,once:true});
                            });
                        });
                        const warmBox=await page.locator('#surface').boundingBox();
                        if(!warmBox)throw new Error('Game surface not visible for warm entry.');
                        await page.mouse.click(warmBox.x+warmBox.width*.95,warmBox.y+warmBox.height*.94);
                        const warm=await page.evaluate(()=>Promise.race([window.osuWarmReentry,new Promise(resolve=>setTimeout(()=>resolve({screen:'timeout'}),16000))]));
                        if(warm.screen!=='SoloPlayer')throw new Error('Warm local entry did not reach SoloPlayer: '+warm.screen);
                        console.log('Warm map entry performance:',JSON.stringify(warm));
                    }
                    if(process.env.OSU_WEB_SCORE_FIXTURE==='1'||process.env.OSU_WEB_REQUIRE_SCORE_RELOAD==='1'){
                        await page.waitForFunction(()=>{
                            const surface=document.querySelector('#surface');
                            const version=Number(document.querySelector('#library-status').dataset.scoreVersion);
                            return (surface.dataset.screen??'').includes('Results') && version>0
                                && typeof window.osuLocalScoreCount==='function' && window.osuLocalScoreCount()>0;
                        },null,{timeout:25000});
                        if(process.env.OSU_WEB_MEASURE_TRANSITIONS==='1'){
                            await page.waitForTimeout(2600);
                            transitionMeasurements=await page.evaluate(()=>window.osuTransitionMeasurements());
                        }
                        const before=await page.evaluate(()=>window.osuLocalScoreCount());
                        const replayBefore=testReplayRoundtrip?await readReplaySummary(actual.id):null;
                        await page.reload({waitUntil:'domcontentloaded'});
                        await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true',null,{timeout:35000});
                        const after=await page.evaluate(()=>window.osuLocalScoreCount());
                        if(after!==before||after<1)throw new Error('Saved score count changed on reload: '+before+' / '+after);
                        console.log('Verified local scores after reload:',after);
                        if(sliderInput){
                            const restored=await page.evaluate(({setId,mapId})=>
                                window.osuInputSliderFixtureScore(setId,mapId),{setId:actual.id,mapId:sliderMapId});
                            if(JSON.stringify(restored)!==JSON.stringify(sliderScore))
                                throw new Error('Exact slider score changed on reload: '+JSON.stringify(restored));
                            console.log('Verified native slider judgments after reload:',JSON.stringify(restored));
                        }
                        if(testReplayRoundtrip){
                            const replayAfter=await readReplaySummary(actual.id);
                            const greats=await page.evaluate(()=>window.osuInputFixtureGreats());
                            if(replayAfter!==replayBefore||greats!==320)
                                throw new Error('Decoded fixture replay frames or 320-Great score changed on reload.');
                            console.log('Verified native fixture replay after reload (frames|presses|firstMs|lastMs|SHA256):',replayAfter);
                        }
                    }

                    }
                }
            }catch(error){
                if(testModPanels||process.env.OSU_WEB_MOD_CLICK_NO_PROBE==='1'){
                    console.error('First mod fixture failure:',error,'Prior page errors:',JSON.stringify(errors.slice(-10)));
                    throw error;
                }
                errors.push('Beatmap import check: '+error.message);
            }
        }
        if(process.env.OSU_WEB_MEASURE_TRANSITIONS==='1'){
            if(!transitionMeasurements){
                await page.waitForTimeout(Math.max(2600,observeDifficultyMs+250));
                transitionMeasurements=await page.evaluate(()=>window.osuTransitionMeasurements());
            }
            console.log('Transition performance:',JSON.stringify(transitionMeasurements));
        }
        const observe=Number(process.env.OSU_WEB_OBSERVE_MS??0);
        if(Number.isFinite(observe)&&observe>0) await page.waitForTimeout(Math.min(observe,30000));
        if (process.env.OSU_WEB_CAPTURE) {
            await mkdir(dirname(process.env.OSU_WEB_CAPTURE),{recursive:true});
            await page.screenshot({path:process.env.OSU_WEB_CAPTURE});
        }
    }
    if(circleJudgementPoolMode){
        const expected=['Great','Ok','Meh','Miss','LargeTickHit','SliderTailHit','LargeTickMiss','IgnoreMiss']
            .map((result,i)=>[result,circleJudgementPoolMode==='lazy'&&i>=4?0:20]);
        const expectedScreen=circleJudgementPoolMode==='excluded'&&process.env.OSU_WEB_AUTOPLAY_FIXTURE==='1'?'ReplayPlayer':'SoloPlayer';
        const raw=recordedCirclePoolSeeds[0];
        if(recordedCirclePoolSeeds.length!==1||raw?.screen!==expectedScreen||
            JSON.stringify(raw.seeds)!==JSON.stringify(expected))
            throw new Error('Unexpected judgement pool seeds: '+JSON.stringify({mode:circleJudgementPoolMode,expectedScreen,expected,actual:recordedCirclePoolSeeds}));
        console.log('Verified native circle judgement pool seeds:',JSON.stringify({mode:circleJudgementPoolMode,...raw}));
    }
    const result=await page.evaluate(()=>{
        let localScores=null, localScoreError=null;
        try { localScores=typeof window.osuLocalScoreCount==='function'?window.osuLocalScoreCount():null; }
        catch(error) { localScoreError=error.stack??error.message; }
        return {
        status:document.querySelector('#status').textContent,
        frames:Number(document.querySelector('#surface').dataset.sceneUpdates)||0,
        draws:Number(document.querySelector('#surface').dataset.draws)||0,
        screen:document.querySelector('#surface').dataset.screen??null,
        menuReached:document.querySelector('#surface').dataset.menuReached==='true',
        localScores,localScoreError,
        scoreCheckpoint:document.querySelector('#library-status')?.dataset.scoreVersion??null,
        };
    });
    if(result.localScoreError)errors.push('Score observation failed: '+result.localScoreError);
    if(propertyDelegates!==undefined){
        const bindings=await page.evaluate(()=>window.osuPropertyBindingStats?.()??null);
        console.log('Property accessor binding observation:',JSON.stringify({mode:propertyDelegates,bindings}));
        if(!bindings||!Number.isInteger(bindings.direct)||!Number.isInteger(bindings.reflection)||
            bindings.direct<0||bindings.reflection<0||(propertyDelegates==='1'?bindings.direct===0:bindings.direct!==0||bindings.reflection===0))
            errors.push('Requested property accessor mode was not actually exercised.');
    }
    if(sharedPathBatch){
        const uses=await page.evaluate(()=>window.osuSharedPathBatchUses?.()??0);
        console.log('Shared browser path batch uses:',uses);
        if(!Number.isInteger(uses)||uses<=0)errors.push('Shared path batch fixture was not exercised.');
    }
    if(trackerCandidateEnabled!==skipEmptyTrackers)errors.push('Unexpected empty tracker trial activation.');
    if(directJudgementLineEnabled!==directJudgementLine)errors.push('Unexpected direct judgement line trial activation.');
    if(reusedFirstOsuDecode!==(reuseFirstOsuDecode?1:0))errors.push('Unexpected count of exact first osu decode reuse.');
    if(sharedQuadBatchEnabled!==sharedQuadBatch)errors.push('Unexpected shared automatic quad batch trial activation.');
    if(directDrawNodeEnabled!==directDrawNode)errors.push('Unexpected direct draw-node trial activation.');
    if((deferredSliderPools||deferredGameplayPools)&&!verifiedDeferredSliderPools)errors.push('Deferred slider pools fixture did not complete before play.');
    if(cooperativeDifficulty&&(!completedTimedPrefixes||(process.env.OSU_WEB_EXPECT_TIMED_COUNT&&completedTimedPrefixes!==Number(process.env.OSU_WEB_EXPECT_TIMED_COUNT))))
        errors.push('Timed difficulty completion missing or wrong prefix count: '+completedTimedPrefixes);
    console.log(JSON.stringify({result,errors:errors.slice(-10),managedErrors:managedErrors.slice(-5)},null,2));
    const expectedRealmStatus={
        session:'Realm WASM session retention passed.',
        snapshot:'Realm WASM snapshot readback passed.',
        mutable:'Realm WASM mutable snapshot restore passed.',
        1:'Realm WASM write/reopen passed.',
    }[realmProbe];
    const passed=realmOnly?result.status===expectedRealmStatus:
        result.status.startsWith('osu!lazer ready')&&result.frames>=3&&result.draws>=1;
    if(!passed||((qpc||process.env.OSU_WEB_STRICT_MANAGED==='1')&&managedErrors.length)||
        errors.some(error=>!/favicon\.ico|status of 404/.test(error)))process.exitCode=1;
    else if(qpc){
        if(!qpcAnchors)throw new Error('No verified gameplay QPC sample.');
        await mkdir(dirname(qpcManifest),{recursive:true});
        await qpcAnchors.save(qpcManifest);
        console.log('Foreground Windows QPC brackets:',qpcManifest);
    }
} finally {
    qpc?.close();
    if(loadTracing)await browser.stopTracing().catch(error=>console.error('Unable to write incomplete load trace:',error.message));
    if(displayTracing)await browser.stopTracing().catch(error=>console.error('Unable to write incomplete trace:',error.message));
    await browser?.close();
    server.kill();
}
