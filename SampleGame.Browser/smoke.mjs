import { createServer } from 'node:http';
import { createReadStream, readFileSync, statSync, mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
const args = process.argv.slice(2).filter(arg => arg !== '--serve');
const root = resolve(args[0] ?? 'SampleGame.Browser/bin/Release/net10.0/publish/wwwroot');
const chrome = args[1] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const mime = { '.js':'text/javascript', '.html':'text/html', '.json':'application/json', '.wasm':'application/wasm', '.css':'text/css', '.wav':'audio/wav' };
let requested=0; const missing=[];
const server = createServer((req,res) => {
    requested++;
    try {
        const url = new URL(req.url, 'http://localhost');
        const rel = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
        const path = resolve(root, rel);
        if (!path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
        if (!statSync(path).isFile()) { res.writeHead(404).end(); return; }
        const enc=(req.headers['accept-encoding'] ?? '').includes('br') && existsSync(path+'.br')?'br':null;
        const headers={'Content-Type':mime[extname(path)] ?? 'application/octet-stream'};
        if(enc)headers['Content-Encoding']=enc;
        res.writeHead(200,headers);
        const stream=createReadStream(enc?path+'.'+enc:path);
        res.on('close',()=>stream.destroy());
        stream.on('error',()=>res.destroy());
        stream.pipe(res);
    } catch { if(missing.length<25)missing.push(req.url); res.writeHead(404).end(); }
});
server.listen(process.argv.includes('--serve') ? Number(process.env.OSU_WEB_PORT ?? 5187) : 0,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
console.log('Serving '+root);
const site = 'http://127.0.0.1:'+server.address().port;
if (process.argv.includes('--serve')) {
    console.log(site);
    await new Promise(() => {});
}
const profile = mkdtempSync(resolve(tmpdir(), 'osu-web-smoke-'));
const dprFlags=process.env.OSU_WEB_DPR?['--force-device-scale-factor='+process.env.OSU_WEB_DPR]:[];
const child = spawn(chrome, ['--user-data-dir=' + profile, '--headless','--disable-background-networking',...dprFlags,
    '--disable-extensions','--enable-unsafe-swiftshader','--use-angle=swiftshader','--remote-debugging-port=0',site+'/?smoke=1'], {windowsHide:true});
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws;
try {
    const endpoint = await Promise.race([
        new Promise((ok,fail) => {
            child.once('error',fail);
            child.once('exit',code => fail(new Error('Browser exited '+code)));
            let buffer = '';
            child.stderr.on('data', data => {
                buffer += data;
                const m = buffer.match(/DevTools listening on ws:\/\/(127\.0\.0\.1:[0-9]+)/);
                if (m) ok('http://'+m[1]);
            });
        }), wait(8000).then(()=>{ throw Error('Browser did not start'); })
    ]);
    const tabs = await (await fetch(endpoint+'/json/list')).json();
    const page = tabs.find(t => t.type === 'page' && t.url.startsWith(site)) ?? tabs.find(t => t.type === 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    const messages = new Map();
    const exceptions = [];
    let id = 0;
    await new Promise((ok,fail)=>{
        ws.addEventListener('open',ok,{once:true});
        ws.addEventListener('error',fail,{once:true});
    });
    ws.addEventListener('message', e=>{
        const msg=JSON.parse(e.data);
        if(process.env.OSU_WEB_VERBOSE && msg.method==='Runtime.consoleAPICalled')
            console.log('[browser]',...msg.params.args.map(x=>x.value??x.description));
        if(msg.method==='Runtime.exceptionThrown'){
            const ex=msg.params.exceptionDetails;
            exceptions.push(ex.exception?.description ?? ex.text);
        }
        const request=messages.get(msg.id);
        if(!request)return;
        messages.delete(msg.id);
        clearTimeout(request.timer);
        if(msg.error)request.fail(new Error(msg.error.message));
        else request.ok(msg.result);
    });
    function request(method,params={},timeoutMs=8000){
        return new Promise((ok,fail)=>{
            const key=++id;
            const timer=setTimeout(()=>{messages.delete(key);fail(new Error(method+' timed out'));},timeoutMs);
            messages.set(key,{ok,fail,timer});
            ws.send(JSON.stringify({id:key,method,params}));
        });
    }
    await request('Runtime.enable');
    if(process.env.OSU_WEB_BUILTIN_SHADER){
        const compiled=JSON.parse(readFileSync(process.env.OSU_WEB_BUILTIN_SHADER,'utf8')).texture2d;
        const programProbe=({vertex,fragment})=>{
            const gl=document.createElement('canvas').getContext('webgl2');
            if(!gl)throw Error('WebGL 2 unavailable for shader probe');
            const program=gl.createProgram();
            for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
                const shader=gl.createShader(type);
                gl.shaderSource(shader,source);
                gl.compileShader(shader);
                if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
                gl.attachShader(program,shader);
                gl.deleteShader(shader);
            }
            gl.linkProgram(program);
            if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
            const block=gl.getUniformBlockIndex(program,'g_GlobalUniforms');
            const size=block===gl.INVALID_INDEX?0:gl.getActiveUniformBlockParameter(program,block,gl.UNIFORM_BLOCK_DATA_SIZE);
            const binding=gl.getUniformLocation(program,'m_Texture')!==null;
            const attributeCount=gl.getProgramParameter(program,gl.ACTIVE_ATTRIBUTES);
            gl.deleteProgram(program);
            return {size,binding,attributeCount};
        };
        const probe=await request('Runtime.evaluate',{expression:'('+programProbe.toString()+')('+JSON.stringify(compiled)+')',returnByValue:true});
        if(probe.exceptionDetails || probe.result.value?.size<=0 || !probe.result.value?.binding || probe.result.value?.attributeCount!==6)
            throw Error('Bundled texture shader failed: '+(probe.exceptionDetails?.exception?.description ?? JSON.stringify(probe.result.value)));
        console.log('Verified precompiled upstream texture shader and reflected uniform block:',probe.result.value);
    }
    if(process.env.OSU_WEB_REFERENCE==='1'){
        const source = `(() => {
            const original=WebGL2RenderingContext.prototype.readPixels;
            const points={green:[40,70],"mask-centre":[56,126],"mask-corner":[22,104],"mask-border":[56,104],
                grayscale:[140,72],"blur-halo":[219,70],glow:[150,136],"clear-centre":[180,135]};
            WebGL2RenderingContext.prototype.readPixels=function(x,y,w,h,format,type,out,...rest){
                const result=original.call(this,x,y,w,h,format,type,out,...rest);
                if(!window.osuVisualReference && w===this.canvas.width && h===this.canvas.height && out instanceof Uint8Array){
                    const sx=w/this.canvas.clientWidth, sy=h/this.canvas.clientHeight;
                    window.osuVisualReference=Object.fromEntries(Object.entries(points).map(([name,[px,py]])=>{
                        const i=4*((h-1-Math.floor(py*sy))*w+Math.floor(px*sx));
                        return [name,[out[i],out[i+1],out[i+2]]];
                    }));
                }
                return result;
            };
        })()`;
        await request('Page.enable');
        await request('Page.addScriptToEvaluateOnNewDocument',{source});
        await request('Page.navigate',{url:site+'/?smoke=1&reference=1'});
    }
    let stats;
    const end=Date.now()+45000;
    while(Date.now()<end){
        const result=await request('Runtime.evaluate',{expression:`(() => ({
            status:document.querySelector('#status')?.textContent,
            elapsed:Number(document.querySelector('canvas')?.dataset.elapsed ?? 0),
            updates:Number(document.querySelector('canvas')?.dataset.sceneUpdates ?? 0),
            pixels:JSON.parse(document.querySelector('canvas')?.dataset.pixels ?? 'null'),
            referenceCaptured:!!window.osuVisualReference
        }))()`,returnByValue:true});
        stats=result.result.value;
        if(stats?.status?.startsWith('WASM ready') && stats.updates>=3 && stats.elapsed>0 && stats.pixels?.white && (process.env.OSU_WEB_REFERENCE!=='1'||stats.referenceCaptured)) break;
        if(stats?.status?.includes('Error:') || exceptions.length) break;
        await wait(250);
    }
    if (process.env.OSU_SMOKE_SCREENSHOT === '1') {
        const image=await request('Page.captureScreenshot',{format:'png'});
        writeFileSync('browser-smoke.png',Buffer.from(image.data,'base64'));
    }
    let rawHalo=false;
    if(process.env.OSU_WEB_REFERENCE==='1'){
        const trace=await request('Runtime.evaluate',{expression:'window.osuVisualReference',returnByValue:true});
        const reference=trace.result.value;
        if(!reference)throw Error('Missing reference pixels.');
        const [r,g,b]=reference['blur-halo'];
        rawHalo=r>26 && r<195 && g<110 && b<120;
        console.log('Browser reference pixels:',JSON.stringify(reference));
    }
    if(!stats?.status?.startsWith('WASM ready') || stats.updates<3 || stats.elapsed<=0 || !stats.pixels || stats.pixels.error || !stats.pixels.pink || !stats.pixels.blue || !stats.pixels.white || !stats.pixels.green || !stats.pixels.maskCentre || !stats.pixels.maskBorder || !stats.pixels.hollowGlow || !stats.pixels.effectDraws || !stats.pixels.grayscale || !(stats.pixels.blurHalo || rawHalo) || !stats.pixels.upstreamDraws || !stats.pixels.stencilInside || stats.pixels.stencilOutside || !stats.pixels.depthRejectsEqual || stats.pixels.maskChildOutside || stats.pixels.maskCorner){
        console.error(stats ?? 'Status missing'); console.error({requested,missing});
        if(exceptions.length)console.error(exceptions.join('\n'));
        process.exitCode=1;
    } else {
        async function evaluate(expression,userGesture=false,timeoutMs){
            const reply=await request('Runtime.evaluate',{expression,returnByValue:true,userGesture,awaitPromise:true},timeoutMs);
            if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description??reply.exceptionDetails.text);
            return reply.result.value;
        }
        async function until(expression){
            for(let attempt=0;attempt<80;attempt++){
                if(await evaluate(expression))return;
                await wait(125);
            }
            throw Error('Condition did not pass: '+expression+'; status: '+await evaluate("document.querySelector('#status')?.textContent") + "; audio: " + await evaluate("document.querySelector('#sound')?.dataset.audio"));
        }
        const original=Number(await evaluate("document.querySelector('canvas').dataset.sceneInput"));
        await evaluate("document.querySelector('canvas').dispatchEvent(new KeyboardEvent('keydown',{code:'ArrowRight'}))");
        await until("Number(document.querySelector('canvas').dataset.sceneInput)>"+original);
        await evaluate("document.querySelector('canvas').dispatchEvent(new KeyboardEvent('keyup',{code:'ArrowRight'}))");
        const touchOrigin=await evaluate("(() => {const r=document.querySelector('#surface').getBoundingClientRect();return {x:r.left+Math.min(285,r.width/2-60),y:r.top+Math.min(170,r.height/2,(innerHeight-r.top)/2)};})()");
        const points=[{...touchOrigin,id:1},{x:touchOrigin.x+45,y:touchOrigin.y,id:2}];
        await request('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points});
        await until("document.querySelector('#surface').dataset.touch.split(':')[5]==='2'");
        await request('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[points[0],{...points[1],x:points[1].x+25}]});
        await request('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await until("(() => {const v=document.querySelector('#surface').dataset.touch.split(':').map(Number);return v[0]===2&&v[1]>=1&&v[2]===2&&v[3]===2&&v[5]===0;})()");
        const paused=await evaluate(`(() => {
            document.querySelector('#pause').click();
            return document.querySelector('canvas').dataset.sceneUpdates;
        })()`);
        await wait(150);
        if(await evaluate("document.querySelector('canvas').dataset.sceneUpdates")!==paused)
            throw Error('Frame updates continued during pause');
        await evaluate("document.querySelector('#pause').click()");
        await until("Number(document.querySelector('canvas').dataset.sceneUpdates)>"+Number(paused));

        await evaluate(`(() => {
            const volume=document.querySelector('#volume');
            volume.value='0.35';volume.dispatchEvent(new Event('change'));
            document.querySelector('#sound').click();
        })()`,true);
        await until("document.querySelector('#sound').dataset.played==='running'");
        await until("document.querySelector('#sound').dataset.track==='verified'");
        await until("window.osuAudioRoutes().buses>=2 && window.osuAudioRoutes().moves>0");
        if (process.env.OSU_WEB_TIMING === '1') {
            const timing=await evaluate(`(async()=>{
                const sample=()=>({wall:performance.now(),audio:window.osuAudioClock().time*1000});
                const start=sample(), canvas=document.querySelector('#surface');
                const samples=[];
                for(let i=0;i<40;i++){
                    await new Promise(resolve=>setTimeout(resolve,35+i%7));
                    await new Promise((resolve,reject)=>{
                        const before=canvas.dataset.sceneInput, key=i%2?'ArrowLeft':'ArrowRight', sent=performance.now();
                        const watcher=new MutationObserver(()=>{
                            if(canvas.dataset.sceneInput===before)return;
                            samples.push(performance.now()-sent);
                            clearTimeout(timeout);
                            watcher.disconnect();
                            resolve();
                        });
                        const timeout=setTimeout(()=>{watcher.disconnect();reject(Error('Timed out waiting for managed input'));},1000);
                        watcher.observe(canvas,{attributes:true,attributeFilter:['data-scene-input']});
                        canvas.dispatchEvent(new KeyboardEvent('keydown',{code:key}));
                        canvas.dispatchEvent(new KeyboardEvent('keyup',{code:key}));
                    });
                }
                await new Promise(resolve=>setTimeout(resolve,3000));
                const end=sample(), wall=end.wall-start.wall, audio=end.audio-start.audio;
                samples.sort((a,b)=>a-b);
                const percentile=p=>samples[Math.ceil(samples.length*p)-1];
                return {samples:samples.length,wallMs:wall,audioMs:audio,driftMs:audio-wall,
                    inputToManagedStepP50Ms:percentile(.5),inputToManagedStepP95Ms:percentile(.95)};
            })()`,false,30000);
            if(!timing)throw Error('Timing probe did not return data.');
            console.log('Audio clock / DOM event to managed frame (not hardware latency):',timing);
        }
        await until("document.querySelector('#storage-status').textContent==='Settings saved'");
        await evaluate("(() => {const e=document.querySelector('#file-import');const t=new DataTransfer();t.items.add(new File(['browser persistence probe'],'browser-probe.txt'));e.files=t.files;e.dispatchEvent(new Event('change'));})()");
        await until("document.querySelector('#file-status')?.textContent==='File saved locally'");
        await request('Page.reload',{ignoreCache:false});
        await until("document.querySelector('#file-list')?.textContent==='browser-probe.txt'");
        await until("document.querySelector('#status')?.textContent?.startsWith('WASM ready') && document.querySelector('#volume').value==='0.35'");

        const resetStarted=await evaluate(`(() => {
            const c=document.querySelector('canvas');
            const extension=c.getContext('webgl2').getExtension('WEBGL_lose_context');
            if(!extension)return false;
            c.addEventListener('webglcontextlost',()=>setTimeout(()=>extension.restoreContext(),50),{once:true});
            extension.loseContext();
            return true;
        })()`);
        if(resetStarted)await until("document.querySelector('#status')?.textContent?.includes('context restored')");
        const origin=await evaluate("(() => {const c=document.querySelector('canvas');c.scrollIntoView({block:'center'});const r=c.getBoundingClientRect();return {x:r.left+45,y:r.top+257};})()");
        await request('Input.dispatchMouseEvent',{type:'mouseMoved',...origin});
        await request('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...origin});
        await request('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...origin});
        await until("document.activeElement?.id==='text-input'");
        await evaluate("(() => {const e=document.activeElement;e.dispatchEvent(new CompositionEvent('compositionstart'));e.dispatchEvent(new CompositionEvent('compositionupdate',{data:'\u65e5'}));})()");
        await until("document.querySelector('canvas').dataset.sceneText==='\u65e5'");
        await evaluate("(() => {const e=document.activeElement;e.dispatchEvent(new CompositionEvent('compositionend',{data:'\u65e5\u672c'}));e.dispatchEvent(new InputEvent('input',{data:'!',inputType:'insertText'}));})()");
        await until("document.querySelector('canvas').dataset.sceneText==='\u65e5\u672c!'");
        const enabled=await evaluate("!document.querySelector('#fullscreen').disabled");
        if(enabled){
            await evaluate("document.querySelector('#fullscreen').click()",true);
            await until("document.fullscreenElement===document.body");
            await evaluate("document.exitFullscreen()");
            await until("!document.fullscreenElement");
        }
        const ended=await evaluate(`(() => {
            document.querySelector('#stop').click();
            return document.querySelector('#status').textContent;
        })()`);
        if(ended!=='Game stopped.') throw Error(ended ?? 'Stop did not complete');
        console.log('Verified real Game frames, coloured sprite, white glyphs and shutdown:',stats);
        if(process.env.OSU_WEB_BENCH==='1'){
            await request('Network.enable');
            await request('Network.setCacheDisabled',{cacheDisabled:true});
            await request('Page.navigate',{url:site+'/?bench=1'});
            for(let attempt=0;attempt<160;attempt++){
                const report=await evaluate("document.querySelector('canvas')?.dataset.benchmark");
                if(report){
                    const data=JSON.parse(report);
                    if(data.frames!==120 || data.startupMs<=0 || data.interopCallsPerFrame<=0)throw Error('Incomplete benchmark.');
                    data.wasmLinearMemoryBytes=await evaluate('globalThis.getDotnetRuntime?.(0)?.Module?.HEAPU8?.byteLength ?? null');
                    console.log('Browser baseline (CPU/bridge submission, not GPU elapsed):',JSON.stringify(data));
                    break;
                }
                if(attempt===159)throw Error('Benchmark did not finish.');
                await wait(125);
            }
        }
    }
} catch (error) {
    console.error(String(error));
    process.exitCode=1;
} finally {
    ws?.close();
    child.kill();
    server.closeAllConnections();
    server.close();
}







