import { makeWebAudio } from './web-audio.js';
import { dotnet } from './_framework/dotnet.js';

const status = document.querySelector('#status');
const canvas = document.querySelector('#surface');
const flags = new URLSearchParams(location.search);
const strictImportPhases=flags.has('fixture')&&flags.get('strict-import-phases')==='1'&&
    (location.hostname==='127.0.0.1'||location.hostname==='localhost');
const strictImportMark=name=>performance.mark('osu-strict-import:'+name);
const strictImportIdb=!!strictImportPhases&&flags.get('strict-import-idb-tasks')==='1';
const strictImportHostTick=strictImportIdb&&flags.get('strict-import-host-tick')==='1';
const replayMiddleFixture=flags.get('fixture')==='1'&&flags.get('replay-middle')==='1'&&
    ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
const replayMiddleGlTiming=replayMiddleFixture&&flags.get('replay-middle-gl-timing')==='1';
const replayMiddleAllocations=replayMiddleGlTiming&&flags.get('replay-middle-allocations')==='1';
const replayUpdateAllocationFixture=flags.has('fixture')&&flags.get('replay-update-allocations')==='1'&&
    ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
let captureReplayMiddle=false;
let captureReplayUpdateAllocations=false;
let replayMiddleBridgeCalls=0;
let replayMiddleBridgeMs=0, replayMiddleMaxCallMs=0, replayMiddleMaxCall=null;
let replayMiddleBridgeRows;
function idbTraceMark(trace,name){
    if(trace)trace.marks[name]=performance.now();
}
let strictImportSelectReady=false;
const bootPhases=flags.has('fixture')&&flags.get('boot-phases')==='1'?{}:null;
if(bootPhases)performance.setResourceTimingBufferSize(4096);
function bootMark(phase){
    if(bootPhases)bootPhases[phase]=performance.now();
}
const smoke = flags.has('smoke'), measure = flags.has('bench');
if(measure&&flags.has('fixture'))window.osuResetBenchmark=()=>{
    frames.length=cpu.length=updateCpu.length=drawCpu.length=bridgeCpu.length=bridgeCalls.length=0;
    previousFrame=firstFrame=previousWork=undefined;
    allocationBytes.length=longFrames.length=0;
    for (const list of Object.values(updateStageSamples))list.length=0;
    gcFrames=longFramesWithGc=0;
    bridgeMs=calls=bytes=measuredBytes=0;
    delete canvas.dataset.benchmark;
};
const fastDraw = !flags.has('legacy-draw');
const streamVertices=fastDraw&&flags.has('stream-vbo');
const reuseDrawState=fastDraw&&!flags.has('legacy-state');
const batchGlState=reuseDrawState&&flags.has('batch-command')&&!flags.has('legacy-command');
const frames = [], cpu = [], updateCpu = [], drawCpu = [], bridgeCpu = [], bridgeCalls = [];
const allocationBytes=[], longFrames=[];
const updateStageSamples={tree:[],masking:[],drawState:[]};
let previousWork, gcFrames=0, longFramesWithGc=0;
let previousFrame, firstFrame, bridgeMs = 0, calls = 0, bytes = 0, measuredBytes = 0;
const percentile = (values,p) => [...values].sort((a,b)=>a-b)[Math.ceil(p*values.length)-1];
function measureFrame(timestamp,elapsed,updates,host){
    firstFrame ??= performance.now();
    if(frames.length>=120){bridgeMs=calls=bytes=0;return;}
    if(updates>30 && previousFrame!==undefined && previousWork){
        const interval=timestamp-previousFrame;
        const work=previousWork;
        frames.push(interval);
        cpu.push(work.step);
        updateCpu.push(work.update);
        drawCpu.push(work.draw);
        bridgeCpu.push(work.js);
        bridgeCalls.push(work.calls);
        measuredBytes+=work.bytes;
        allocationBytes.push(work.allocated);
        for(const [stage,list] of Object.entries(updateStageSamples))list.push(work[stage]);
        if(work.collections>0)gcFrames++;
        if(interval>16.8){
            if(work.collections>0)longFramesWithGc++;
            longFrames.push({interval,...work});
        }
    }
    previousFrame=timestamp;
    previousWork={step:elapsed,update:host.LastUpdateMilliseconds(),draw:host.LastDrawMilliseconds(),
        tree:host.LastTreeMilliseconds(),masking:host.LastMaskingMilliseconds(),drawState:host.LastDrawStateMilliseconds(),
        js:bridgeMs,calls,bytes,allocated:host.LastStepAllocatedBytes(),collections:host.LastStepCollections()};
    bridgeMs=calls=bytes=0;
    if(frames.length!==120 || canvas.dataset.benchmark)return;
    const network=performance.getEntriesByType('resource').filter(entry=>new URL(entry.name).origin===location.origin);
    canvas.dataset.benchmark=JSON.stringify({
        startupMs:Math.round(firstFrame),
        frames:frames.length,
        frameMs:{p50:percentile(frames,.5),p95:percentile(frames,.95)},
        stepCpuMs:{p50:percentile(cpu,.5),p95:percentile(cpu,.95)},
        updateCpuMs:{p50:percentile(updateCpu,.5),p95:percentile(updateCpu,.95)},
        drawCpuMs:{p50:percentile(drawCpu,.5),p95:percentile(drawCpu,.95)},
        allocationBytes:{p50:percentile(allocationBytes,.5),p95:percentile(allocationBytes,.95)},
        updateStagesMs:Object.fromEntries(Object.entries(updateStageSamples).map(([stage,list])=>[
            stage,{p50:percentile(list,.5),p95:percentile(list,.95)}
        ])),
        gcFrames,longFrames:longFrames.length,longFramesWithGc,
        longestFrames:longFrames.sort((a,b)=>b.interval-a.interval).slice(0,8),
        webGlBridgeJsMs:{p50:percentile(bridgeCpu,.5),p95:percentile(bridgeCpu,.95)},
        interopCallsPerFrame:bridgeCalls.reduce((sum,n)=>sum+n,0)/frames.length,
        interopBytesPerFrame:measuredBytes/frames.length,
        resourceEncodedBytes:network.reduce((sum,entry)=>sum+entry.encodedBodySize,0),
        resourceDecodedBytes:network.reduce((sum,entry)=>sum+entry.decodedBodySize,0),
        jsHeapBytes:performance.memory?.usedJSHeapSize??null,
        renderer:canvas.getContext('webgl2').getParameter(canvas.getContext('webgl2').RENDERER),
        chromium: navigator.userAgent,
        viewport:[canvas.width,canvas.height],
    });
}
const pause = document.querySelector('#pause');
const sound = document.querySelector('#sound');
const stop = document.querySelector('#stop');
const volume = document.querySelector('#volume');
const importInput = document.querySelector('#file-import');
const openImported = document.querySelector('#open-imported');
const importedModeInput = document.querySelector('#imported-mode');
const saveLibraryButton = document.querySelector('#save-library');
const libraryStatus = document.querySelector('#library-status');
const importStatus = document.querySelector('#file-status');
const shell = document.querySelector('#game-shell');
const renderScaleInput = document.querySelector('#render-scale');
const renderStats = document.querySelector('#render-stats');
let renderScale=1;
const storageStatus = document.querySelector('#storage-status');
let raf = 0, paused = false, lost = false, stopped = false;
const audio = makeWebAudio();
let audioUnlocking=false;
async function unlockGameAudio(){
    if(audioUnlocking || stopped || paused || lost || document.hidden)return false;
    audioUnlocking=true;
    try {
        audio.setGameActive(true);
        const playing=await audio.unlock();
        if(playing){ sound.textContent='Audio enabled'; sound.dataset.audioEnabled='true'; }
        return playing;
    }catch(error){
        sound.title='Chrome has not enabled sound yet: '+error.message;
        return false;
    }finally{audioUnlocking=false;}
}
function unlockOnFirstGesture(event){
    if(event.isTrusted && sound.dataset.audioEnabled!=='true')void unlockGameAudio();
}
window.addEventListener('pointerdown',unlockOnFirstGesture,true);
window.addEventListener('keydown',unlockOnFirstGesture,true);

function settingsDatabase(trace) {
    return new Promise((ok,fail)=>{
        idbTraceMark(trace,'openCallStart');
        const request=indexedDB.open('osu-lazer-browser',1);
        idbTraceMark(trace,'openCallEnd');
        request.onupgradeneeded=()=>{
            idbTraceMark(trace,'upgradeStart');
            request.result.createObjectStore('files');
            idbTraceMark(trace,'upgradeEnd');
        };
        request.onsuccess=()=>{
            idbTraceMark(trace,'openSuccessEvent');
            ok(request.result);
        };
        request.onerror=()=>fail(request.error);
        request.onblocked=()=>fail(Error('Settings database is in use'));
    });
}
async function persistedFile(key,value,extraWrite,trace) {
    const db=await settingsDatabase(trace);
    idbTraceMark(trace,'openAwaitEnd');
    try {
        return await new Promise((ok,fail)=>{
            const write=value!==undefined;
            idbTraceMark(trace,'transactionStart');
            const tx=db.transaction('files',write?'readwrite':'readonly');
            idbTraceMark(trace,'transactionEnd');
            idbTraceMark(trace,'objectStoreStart');
            const records=tx.objectStore('files');
            idbTraceMark(trace,'objectStoreEnd');
            idbTraceMark(trace,'primaryPutStart');
            const result=write?records.put(value,key):records.get(key);
            idbTraceMark(trace,'primaryPutEnd');
            if(trace)result.addEventListener('success',()=>idbTraceMark(trace,'primarySuccessEvent'),{once:true});
            if(write&&extraWrite){
                idbTraceMark(trace,'extraPutStart');
                records.put(extraWrite.value,extraWrite.key);
                idbTraceMark(trace,'extraPutEnd');
            }
            tx.oncomplete=()=>{
                idbTraceMark(trace,'transactionCompleteEvent');
                ok(result.result);
            };
            tx.onabort=tx.onerror=()=>fail(tx.error ?? (result.readyState==='done'?result.error:null) ?? Error('Storage transaction aborted.'));
        });
    } finally {
        idbTraceMark(trace,'closeStart');
        db.close();
        idbTraceMark(trace,'closeEnd');
    }
}

function acquireLibraryWriter() {
    if(!navigator.locks)return Promise.resolve(null);
    return new Promise((resolve,reject)=>{
        navigator.locks.request('osu-lazer-library-writer-v1',{ifAvailable:true},lock=>{
            if(!lock){resolve(null);return;}
            return new Promise(release=>resolve(release));
        }).catch(reject);
    });
}

function makeGraphics(shaders) {
    const gl = canvas.getContext('webgl2', {alpha:false,depth:true,stencil:true});
    const diagnose=smoke;
    function check(stage){
        if(!diagnose || gl.isContextLost())return;
        const code=gl.getError();
        if(code!==gl.NO_ERROR)throw new Error('WebGL '+code+' at '+stage);
    }
    if (!gl) throw new Error('WebGL 2 is unavailable');
    const textureLimit=Math.min(4096,gl.getParameter(gl.MAX_TEXTURE_SIZE));
    function shader(type, source) {
        const item = gl.createShader(type);
        gl.shaderSource(item, source);
        gl.compileShader(item);
        if (!gl.getShaderParameter(item, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(item));
        return item;
    }
    function link(vertex,fragment){
        const vs=shader(gl.VERTEX_SHADER,vertex), fs=shader(gl.FRAGMENT_SHADER,fragment);
        const program=gl.createProgram();
        gl.attachShader(program,vs); gl.attachShader(program,fs); gl.linkProgram(program);
        gl.deleteShader(vs); gl.deleteShader(fs);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
        return program;
    }
    const fallbackVertex = `#version 300 es
layout(location=0) in vec2 position;
layout(location=1) in vec4 colour;
layout(location=2) in vec2 uv;
layout(location=4) in vec2 blendRange;
layout(location=5) in float depth;
uniform mat4 projection; uniform float ySign;
out vec2 vUv; out vec4 vColour;
out highp vec2 screenPosition;
out highp float innerBlendRange;
void main(){
    gl_Position=projection*vec4(position,1.0,1.0);
    if(ySign>0.0)gl_Position.z=depth;
    gl_Position.y*=ySign;
    vUv=uv; vColour=colour;
    screenPosition=position;
    innerBlendRange=blendRange.x;
}`;
    // Keep individual uniform indices static, including on ANGLE/D3D11.
    const maskVectors=10;
    const maskSteps=Array.from({length:16},(_,i)=>{
        const slots=Array.from({length:maskVectors},(_,j)=>'masks['+(i*maskVectors+j)+']').join(',');
        return 'if(maskCount>'+i+')applyMask('+slots+', colour, coverage);';
    }).join('\n');
    const maskFragment = `uniform int maskCount;
uniform highp vec4 masks[${16*maskVectors}];
highp float maskDistance(highp vec2 pos,highp vec4 rect,highp float radius,highp float exponent){
    vec2 d=max(rect.xy-pos,pos-rect.zw)+radius;
    float dist=max(d.x,d.y);
    if(dist<=0.0)return dist;
    vec2 clipped=max(vec2(0.0),d);
    return pow(pow(clipped.x,exponent)+pow(clipped.y,exponent),1.0/exponent);
}
void applyMask(highp vec4 a,highp vec4 b,highp vec4 c,highp vec4 rect,highp vec4 shape,
               vec4 tl,vec4 bl,vec4 tr,vec4 br,highp vec4 edge,inout vec4 content,inout float coverage){
    mat3 toSpace=mat3(a.xyz,b.xyz,c.xyz);
    vec3 local=toSpace*vec3(screenPosition,1.0);
    vec2 maskPosition=local.xy/local.z;
    float r=shape.x, exponent=max(0.01,shape.y);
    float dist=maskDistance(maskPosition,rect,r,exponent);
    float blend=max(0.001,shape.z);
    float inner=max(r,blend)-dist;
    float alpha=clamp(inner/blend,0.0,1.0);
    if(alpha<=0.0)discard;
    if(edge.y>0.0){
        float innerDistance=maskDistance(maskPosition+vec2(b.w,c.w),rect,edge.x,exponent);
        float hole=clamp(1.0-(edge.x-blend-innerDistance)/max(0.001,innerBlendRange),0.0,1.0);
        if(hole<=0.0)discard;
        coverage*=hole;
    }
    coverage*=pow(alpha,max(0.001,shape.w));
    if(a.w>0.0){
        float weight=clamp(1.0+(inner-a.w)/blend,0.0,1.0);
        if(weight<1.0){
            vec2 uv=clamp((maskPosition-rect.xy)/max(vec2(0.001),rect.zw-rect.xy),0.0,1.0);
            vec4 border=mix(mix(tl,tr,uv.x),mix(bl,br,uv.x),uv.y);
            float outputAlpha=mix(border.a,content.a,weight);
            vec3 rgb=mix(border.rgb*border.a,content.rgb*content.a,weight);
            content=vec4(rgb/max(0.001,outputAlpha),outputAlpha);
        }
    }
}
`;
    const fallbackFragment = `#version 300 es
precision mediump float;
in vec2 vUv; in vec4 vColour;
uniform sampler2D tex;
out vec4 colour;
in highp vec2 screenPosition;
in highp float innerBlendRange;
${maskFragment}
void main(){
    colour=texture(tex,vUv)*vColour;
    float coverage=1.0;
    ${maskSteps}
    colour.a*=coverage;
}
`;
    const program=link(fallbackVertex,fallbackFragment);
    gl.useProgram(program);
    const project = gl.getUniformLocation(program,'projection');
    const ySign = gl.getUniformLocation(program,'ySign');
    const maskCount = gl.getUniformLocation(program,'maskCount');
    const maskArray = gl.getUniformLocation(program,'masks[0]');
    gl.uniform1i(gl.getUniformLocation(program, 'tex'),0);
    const vao=gl.createVertexArray(), vbo=gl.createBuffer(), ebo=gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
    for(const [slot, components, offset] of [[0,2,0],[1,4,8],[2,2,24],[4,2,48],[5,1,56]]) {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot,components,gl.FLOAT,false,60,offset);
    }
    const maxQuads=4095, bytesPerQuad=240;
    const indices = new Uint16Array(maxQuads*6);
    for(let i=0;i<maxQuads;i++) {
        const a=i*4, o=i*6;
        indices[o]=a; indices[o+1]=a+1; indices[o+2]=a+2;
        indices[o+3]=a; indices[o+4]=a+2; indices[o+5]=a+3;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
    const upstreamProgram=link(shaders.texture2d.vertex,shaders.texture2d.fragment);
    const upstreamVao=gl.createVertexArray();
    gl.bindVertexArray(upstreamVao);
    gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebo);
    for(const [slot,components,offset] of [[0,2,0],[1,4,8],[2,2,24],[3,4,32],[4,2,48],[5,1,56]]){
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot,components,gl.FLOAT,false,60,offset);
    }
    const pathVao=gl.createVertexArray(), pathVbo=gl.createBuffer();
    gl.bindVertexArray(pathVao);
    gl.bindBuffer(gl.ARRAY_BUFFER,pathVbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ebo);
    for(let i=0;i<3;i++){
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i,2,gl.FLOAT,false,24,i*8);
    }
    gl.useProgram(upstreamProgram);
    gl.uniform1i(gl.getUniformLocation(upstreamProgram,'m_Texture'),0);
    const block=gl.getUniformBlockIndex(upstreamProgram,'g_GlobalUniforms');
    const blockSize=gl.getActiveUniformBlockParameter(upstreamProgram,block,gl.UNIFORM_BLOCK_DATA_SIZE);
    // Matches the generated shader's std140 header: four uints, then the projection
    // and three padded columns of the identity masking transform.
    if(blockSize!==272)throw Error('Unexpected std140 layout for upstream texture shader: '+blockSize);
    const globals=new ArrayBuffer(blockSize), floatGlobals=new Float32Array(globals), uintGlobals=new Uint32Array(globals);
    floatGlobals[20]=floatGlobals[25]=floatGlobals[30]=1;
    const upstreamUbo=gl.createBuffer();
    gl.uniformBlockBinding(upstreamProgram,block,0);
    gl.bindBuffer(gl.UNIFORM_BUFFER,upstreamUbo);
    gl.bufferData(gl.UNIFORM_BUFFER,blockSize,gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER,0,upstreamUbo);
    const effects=new Map();
    for(const [name,blockName] of [
        ['grayscale','m_GrayscaleParameters'],['blur','m_BlurParameters'],
        ['logo-animation','m_AnimationData'],['triangle-border','m_BorderData'],
        ['argon-health','m_ArgonBarPathParameters'],['argon-health-background','m_ArgonBarPathBackgroundParameters'],
        ['path-prepass','m_PathParameters'],['path-composite','m_PathTextureParameters'],
        ['circular-progress','m_CircularProgressParameters'],
    ]){
        const compiled=shaders[name];
        // These effects can draw their own geometry past a rounded parent.
        // Reuse the same nested masks as the ordinary masked-quad program.
        const effectMasked=name==='triangle-border'||name==='circular-progress';
        const vertex=effectMasked?compiled.vertex.replace(/void main\(\)\s*\{/,
            'out highp vec2 browserScreenPosition;\nvoid main(){\n browserScreenPosition=m_Position;'):compiled.vertex;
        const fragment=effectMasked?compiled.fragment.replace(/void main\(\)/,'void drawUpstreamEffect()')+`
in highp vec2 browserScreenPosition;
#define screenPosition browserScreenPosition
#define innerBlendRange vdspv_fsin4.x
${maskFragment}
void main(){
    drawUpstreamEffect();
    float coverage=1.0;
    ${maskSteps.replaceAll('colour, coverage','o_Colour, coverage')}
    o_Colour.a*=coverage;
}
`:compiled.fragment;
        const shader=link(vertex,fragment);
        gl.useProgram(shader);
        gl.uniform1i(gl.getUniformLocation(shader,'m_Texture'),0);
        if(name==='path-composite')gl.uniform1i(gl.getUniformLocation(shader,'m_Texture1'),1);
        const globalBlock=gl.getUniformBlockIndex(shader,'g_GlobalUniforms');
        gl.uniformBlockBinding(shader,globalBlock,0);
        const effectBlock=gl.getUniformBlockIndex(shader,blockName);
        if(effectBlock===gl.INVALID_INDEX)throw Error('Missing effect block '+blockName);
        gl.uniformBlockBinding(shader,effectBlock,1);
        const size=gl.getActiveUniformBlockParameter(shader,effectBlock,gl.UNIFORM_BLOCK_DATA_SIZE);
        const buffer=gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER,buffer);
        gl.bufferData(gl.UNIFORM_BUFFER,size,gl.DYNAMIC_DRAW);
        effects.set(name,{shader,buffer,size,maskCount:effectMasked?gl.getUniformLocation(shader,'maskCount'):null,maskArray:effectMasked?gl.getUniformLocation(shader,'masks[0]'):null,maskRevision:-1});
    }
    const factors=[gl.ONE,gl.CONSTANT_ALPHA,gl.CONSTANT_COLOR,gl.DST_ALPHA,gl.DST_COLOR,gl.ONE,
        gl.ONE_MINUS_CONSTANT_ALPHA,gl.ONE_MINUS_CONSTANT_COLOR,gl.ONE_MINUS_DST_ALPHA,gl.ONE_MINUS_DST_COLOR,
        gl.ONE_MINUS_SRC_ALPHA,gl.ONE_MINUS_SRC_COLOR,gl.SRC_ALPHA,gl.SRC_ALPHA_SATURATE,gl.SRC_COLOR,gl.ZERO];
    const equations=[gl.FUNC_ADD,gl.FUNC_ADD,gl.MIN,gl.MAX,gl.FUNC_SUBTRACT,gl.FUNC_REVERSE_SUBTRACT];
    const tests=[gl.NEVER,gl.LESS,gl.LEQUAL,gl.EQUAL,gl.GEQUAL,gl.GREATER,gl.NOTEQUAL,gl.ALWAYS];
    const operations=[gl.ZERO,gl.INVERT,gl.KEEP,gl.REPLACE,gl.INCR,gl.DECR,gl.INCR_WRAP,gl.DECR_WRAP];
    const attachmentTypes=[gl.DEPTH_COMPONENT16,gl.DEPTH_COMPONENT32F,gl.DEPTH24_STENCIL8,gl.DEPTH32F_STENCIL8];
    const textures=new Map();
    let boundTexture, boundProgram, boundVao, boundEffect;
    function useProgram(next) {
        if(fastDraw&&next===boundProgram)return;
        gl.useProgram(next); boundProgram=next;
    }
    function bindVao(next) {
        if(fastDraw&&next===boundVao)return;
        gl.bindVertexArray(next); boundVao=next;
    }
    function bindTexture(next) {
        if(fastDraw&&next===boundTexture)return;
        gl.bindTexture(gl.TEXTURE_2D,next); boundTexture=next;
    }
    let vertexScratch=new Uint8Array(64*1024), maskScratch=new Uint8Array(4096);
    const streamCapacity=flags.get('stream-vbo')==='small'?64:maxQuads;
    let streamCursor=streamCapacity;
    const matrixScratch=new Uint8Array(64), projectionScratch=new Float32Array(matrixScratch.buffer);
    const lastMaskedProjection=new Float32Array(16);
    let lastMaskedSign=0, globalsReady=false, maskedProjectionReady=false;
    let activeMaskLength=0, maskRevision=0, uploadedMaskRevision=-1;
    let effectScratch=new Uint8Array(128);
    let pathTextureId=0, boundPathTexture, pathDraws=0, pathComposites=0;
    let pathVertices=new Uint8Array(16384);
    const pathMatrix=new Uint8Array(64), pathProjection=new Float32Array(pathMatrix.buffer);
    function setProjection(projection){
        const sign=offscreen?0:1;
        let dirty=!fastDraw||!globalsReady||uintGlobals[0]!==sign;
        for(let i=0;i<16&&!dirty;i++)dirty=projection[i]!==floatGlobals[i+4];
        if(!dirty)return;
        uintGlobals[0]=sign;
        floatGlobals.set(projection,4);
        gl.bindBuffer(gl.UNIFORM_BUFFER,upstreamUbo);
        gl.bufferSubData(gl.UNIFORM_BUFFER,0,floatGlobals);
        globalsReady=true;
    }
    function bindEffect(effect,effectName,uniformView){
        const length=uniformView.byteLength;
        if(length<effect.size || length>Math.ceil(effect.size/16)*16)
            throw Error('Unexpected uniform size for '+effectName+': '+length+' (expected '+effect.size+')');
        let uniforms;
        if(fastDraw){
            if(effectScratch.length<length)effectScratch=new Uint8Array(length);
            uniformView.copyTo(effectScratch.subarray(0,length));
            uniforms=effectScratch;
        }else uniforms=uniformView.slice();
        gl.bindBuffer(gl.UNIFORM_BUFFER,effect.buffer);
        gl.bufferSubData(gl.UNIFORM_BUFFER,0,uniforms,0,effect.size);
        if(!fastDraw||boundEffect!==effect.buffer){
            gl.bindBufferBase(gl.UNIFORM_BUFFER,1,effect.buffer);
            boundEffect=effect.buffer;
        }
    }
    function upload(id,w,h,linear,x,y,bw,bh,data) {
        let texture=textures.get(id);
        if(!texture) {
            texture=gl.createTexture();
            textures.set(id,texture);
            bindTexture(texture);
            const filter=linear?gl.LINEAR:gl.NEAREST;
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        }
        if(bw && bh) {
            bindTexture(texture);
            gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,bw,bh,gl.RGBA,gl.UNSIGNED_BYTE,data.slice(0,bw*bh*4));
        }
    }
    const fallback=gl.createTexture();
    bindTexture(fallback);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    let scaleX=1, scaleY=1, logicalHeight=1, screenScaleX=1, screenScaleY=1, screenHeight=1, offscreen=false;
    const framebuffers=new Map();
    function viewport(x,y,w,h){
        gl.viewport(Math.round(x*scaleX),Math.round((offscreen?y:logicalHeight-y-h)*scaleY),
            Math.max(0,Math.round(w*scaleX)),Math.max(0,Math.round(h*scaleY)));
    }
    const stateScratch=new Int32Array(26);
    function applyDrawState(flags,state) {
        if(!flags)return;
        state.copyTo(stateScratch);
        const s=stateScratch;
        if(flags&1) {
            gl.blendFuncSeparate(factors[s[0]],factors[s[1]],factors[s[2]],factors[s[3]]);
            gl.blendEquationSeparate(equations[s[4]],equations[s[5]]);
        }
        if(flags&2)gl.colorMask(Boolean(s[6]&1),Boolean(s[6]&2),Boolean(s[6]&4),Boolean(s[6]&8));
        if(flags&4){
            if(s[7])gl.enable(gl.DEPTH_TEST);else gl.disable(gl.DEPTH_TEST);
            gl.depthMask(Boolean(s[8])); gl.depthFunc(tests[s[9]]);
        }
        if(flags&8){
            if(s[10])gl.enable(gl.STENCIL_TEST);else gl.disable(gl.STENCIL_TEST);
            gl.stencilFunc(tests[s[11]],s[12],s[13]>>>0);
            gl.stencilOp(operations[s[14]],operations[s[15]],operations[s[16]]);
        }
        if(flags&16){
            if(s[21]){
                gl.enable(gl.SCISSOR_TEST);
                gl.scissor(Math.round(s[17]*scaleX),Math.round((offscreen?s[18]:logicalHeight-s[18]-s[20])*scaleY),
                    Math.max(0,Math.round(s[19]*scaleX)),Math.max(0,Math.round(s[20]*scaleY)));
            } else gl.disable(gl.SCISSOR_TEST);
        }
        if(flags&32)viewport(s[22],s[23],s[24],s[25]);
    }
    let draws=0, uploads=0, upstreamDraws=0, effectDraws=0;
    return {
        maxTextureSize:()=>textureLimit,
        drawCount:()=>draws,
        applyState:applyDrawState,
        contextLost:()=>gl.isContextLost(),
        readArgonParityCrop:()=>{
            if(gl.getParameter(gl.FRAMEBUFFER_BINDING)!==null)
                throw new Error('Argon parity wants completed isolated backbuffer, not intermediate framebuffer');
            const width=Math.round(376*canvas.width/canvas.clientWidth),height=Math.round(134*canvas.height/canvas.clientHeight);
            if(width>canvas.width||height>canvas.height)throw new Error('Argon parity viewport too small');
            const pixels=new Uint8Array(width*height*4);
            gl.readPixels(Math.floor((canvas.width-width)/2),Math.floor((canvas.height-height)/2),
                width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            const error=gl.getError();
            if(error!==gl.NO_ERROR)throw new Error('Argon parity WebGL error '+error);
            // Four in-crop fiducials prove the intended fixture is centered and fully composited.
            for(const x of [Math.floor(width*8/376),width-1-Math.floor(width*8/376)])
                for(const y of [Math.floor(height*7/134),height-1-Math.floor(height*7/134)]){
                    const i=4*(y*width+x);
                    if(pixels[i]!==255||pixels[i+1]!==0||pixels[i+2]!==255||pixels[i+3]!==255)
                        throw new Error('Argon parity fiducial missing at '+x+','+y+': '+pixels.slice(i,i+4));
                }
            return {pixels,width,height};
        },
        inspect:()=>{
            const pixels=new Uint8Array(canvas.width*canvas.height*4);
            gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            let pink=0,blue=0,white=0,green=0;
            for(let i=0;i<pixels.length;i+=4) {
                const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
                if(r>190 && g<145 && b>110 && b<220)pink++;
                if(r>85 && r<180 && g>95 && b>210)blue++;
                if(r>214 && g>214 && b>214)white++;
                if(r<100 && g>180 && b>80 && b<160)green++;
            }
            const pixel=(x,y)=>{
                const i=4*((canvas.height-1-Math.floor(y*scaleY))*canvas.width+Math.floor(x*scaleX));
                return [pixels[i],pixels[i+1],pixels[i+2]];
            };
            const orange=(x,y)=>{const [r,g,b]=pixel(x,y);return r>205 && g>95 && g<180 && b<60;};
            const cyan=(x,y)=>{const [r,g,b]=pixel(x,y);return r<90 && g>190 && b>215;};
            const [r,g,b]=pixel(50,214);
            const [gr,gg,gb]=pixel(140,72);
            const [br,bg,bb]=pixel(219,70);
            const grayscale=gr>65 && gr<210 && Math.max(gr,gg,gb)-Math.min(gr,gg,gb)<5;
            const blurHalo=br>34 && br<195 && bg<120 && bb<120;
            return {pink,blue,white,green,upstreamDraws,effectDraws,grayscale,blurHalo,maskCentre:orange(56,126),maskCorner:orange(22,104),
                hollowGlow:pixel(150,136)[1]>105 && pixel(180,135)[1]<70,
                maskBorder:cyan(56,104),maskChildOutside:orange(93,126),stencilInside:cyan(30,178),stencilOutside:cyan(75,178),
                depthRejectsEqual:r>200 && g>185 && b<100,error:gl.getError()};
        },
        begin:(w,h)=>{
            if(streamVertices)streamCursor=streamCapacity;
            const dpr=(window.devicePixelRatio || 1)*renderScale;
            const width=Math.max(1,Math.round(w*dpr)), height=Math.max(1,Math.round(h*dpr));
            if(canvas.width!==width)canvas.width=width;
            if(canvas.height!==height)canvas.height=height;
            screenScaleX=scaleX=width/w; screenScaleY=scaleY=height/h; screenHeight=logicalHeight=h;
            offscreen=false; gl.bindFramebuffer(gl.FRAMEBUFFER,null);
            gl.viewport(0,0,width,height);
            if(!fastDraw){
                useProgram(program); bindVao(vao);
                gl.uniform1f(ySign,1);
            }
            gl.disable(gl.SCISSOR_TEST);
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.LESS);
            gl.depthMask(true);
            gl.disable(gl.STENCIL_TEST);
            gl.stencilMask(0xff);
            gl.colorMask(true,true,true,true);
            gl.clearColor(.09,.12,.19,1);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.enable(gl.BLEND);
            gl.blendEquation(gl.FUNC_ADD);
            gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
            check('begin');
        },
        clear:(r,g,b,a,z,stencil)=>{
            gl.clearColor(r,g,b,a);
            gl.clearDepth(z);
            gl.clearStencil(stencil);
            gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT|gl.STENCIL_BUFFER_BIT);
        },
        colourMask:bits=>gl.colorMask(Boolean(bits&1),Boolean(bits&2),Boolean(bits&4),Boolean(bits&8)),
        depth:(test,write,fn)=>{
            if(test)gl.enable(gl.DEPTH_TEST);else gl.disable(gl.DEPTH_TEST);
            gl.depthMask(write);
            gl.depthFunc(tests[fn]);
        },
        stencil:(test,fn,value,mask,fail,depthFail,passed)=>{
            if(test)gl.enable(gl.STENCIL_TEST);else gl.disable(gl.STENCIL_TEST);
            gl.stencilFunc(tests[fn],value,mask);
            gl.stencilOp(operations[fail],operations[depthFail],operations[passed]);
        },
        viewport,
        frameBuffer:(id,width,height,attachment)=>{
            let target=null;
            if(id){
                target=framebuffers.get(id);
                if(!target){
                    target={handle:gl.createFramebuffer(), depthBuffer:attachment<0?null:gl.createRenderbuffer()};
                    framebuffers.set(id,target);
                }
                gl.bindFramebuffer(gl.FRAMEBUFFER,target.handle);
                const colour=textures.get(id);
                if(target.colour!==colour || target.width!==width || target.height!==height){
                    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,colour,0);
                    if(target.depthBuffer){
                        gl.bindRenderbuffer(gl.RENDERBUFFER,target.depthBuffer);
                        gl.renderbufferStorage(gl.RENDERBUFFER,attachmentTypes[attachment],width,height);
                        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment<2?gl.DEPTH_ATTACHMENT:gl.DEPTH_STENCIL_ATTACHMENT,
                            gl.RENDERBUFFER,target.depthBuffer);
                    }
                    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
                        throw Error('Incomplete browser framebuffer '+id);
                    target.colour=colour; target.width=width; target.height=height;
                }
            } else gl.bindFramebuffer(gl.FRAMEBUFFER,null);
            offscreen=Boolean(target);
            scaleX=offscreen?1:screenScaleX;scaleY=offscreen?1:screenScaleY;
            logicalHeight=offscreen?height:screenHeight;
            if(offscreen)viewport(0,0,width,height);
            else viewport(0,0,canvas.width/screenScaleX,screenHeight);
        },
        removeFrameBuffer:id=>{
            const target=framebuffers.get(id);
            if(!target)return;
            gl.deleteFramebuffer(target.handle);
            if(target.depthBuffer)gl.deleteRenderbuffer(target.depthBuffer);
            framebuffers.delete(id);
        },
        blend:(s,d,sa,da,rgb,a)=>{
            gl.blendFuncSeparate(factors[s],factors[d],factors[sa],factors[da]);
            gl.blendEquationSeparate(equations[rgb],equations[a]);
            check('blend '+[s,d,sa,da,rgb,a]);
        },
        scissor:(x,y,w,h,enabled)=>{
            if (!enabled) {gl.disable(gl.SCISSOR_TEST);return;}
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(Math.round(x*scaleX),Math.round((offscreen?y:logicalHeight-y-h)*scaleY),
                Math.max(0,Math.round(w*scaleX)),Math.max(0,Math.round(h*scaleY)));
        },
        upload:(...args)=>{upload(...args);check("texture "+args.slice(0,8));canvas.dataset.uploads=String(++uploads);},
        deleteTexture:id=>{const t=textures.get(id);if(t){gl.deleteTexture(t);textures.delete(id);if(t===boundTexture)boundTexture=undefined;if(t===boundPathTexture)boundPathTexture=undefined;}},
        pathTexture:id=>{pathTextureId=id;},
        pathCounts:()=>[pathDraws,pathComposites],
        pathPrepass:(bytes,matrix,uniforms)=>{
            const length=bytes.byteLength, quads=length/96;
            if(!offscreen||quads<1||quads>maxQuads||!Number.isInteger(quads))
                throw new Error('Invalid path distance prepass.');
            if(pathVertices.length<length)pathVertices=new Uint8Array(Math.max(length,pathVertices.length*2));
            bytes.copyTo(pathVertices.subarray(0,length));
            matrix.copyTo(pathMatrix);
            const effect=effects.get('path-prepass');
            useProgram(effect.shader);
            bindVao(pathVao);
            bindEffect(effect,'path-prepass',uniforms);
            setProjection(pathProjection);
            gl.bindBuffer(gl.ARRAY_BUFFER,pathVbo);
            gl.bufferData(gl.ARRAY_BUFFER,pathVertices,gl.STREAM_DRAW,0,length);
            gl.drawElements(gl.TRIANGLES,quads*6,gl.UNSIGNED_SHORT,0);
            check('path prepass');
            pathDraws++;
            draws++;
        },
        draw:(id,bytes,matrix,mask,effectName,uniformView,masksChanged=true,stateFlags=0,state)=>{
            applyDrawState(stateFlags,state);
            const vertexLength=bytes.byteLength;
            const quads=vertexLength/bytesPerQuad;
            let vertices, projection, maskBytes;
            if(fastDraw){
                if(bytes instanceof Uint8Array) vertices=bytes;
                else {
                    if(vertexScratch.length<vertexLength)vertexScratch=new Uint8Array(Math.max(vertexLength,vertexScratch.length*2));
                    bytes.copyTo(vertexScratch.subarray(0,vertexLength));
                    vertices=vertexScratch;
                }
                if(matrix.byteLength)matrix.copyTo(matrixScratch);
                projection=projectionScratch;
                if(masksChanged){
                    activeMaskLength=mask.byteLength;
                    if(maskScratch.length<activeMaskLength)maskScratch=new Uint8Array(activeMaskLength);
                    if(activeMaskLength)mask.copyTo(maskScratch.subarray(0,activeMaskLength));
                    maskRevision++;
                }
                maskBytes=maskScratch.subarray(0,activeMaskLength);
            }else{
                vertices=bytes.slice();
                const projectionBytes=matrix.slice();
                projection=new Float32Array(projectionBytes.buffer,projectionBytes.byteOffset,16);
                maskBytes=mask.slice();
            }
            const effect=effects.get(effectName);
            if(effect || maskBytes.byteLength===0){
                useProgram(effect?.shader??upstreamProgram);
                if(effect){
                    bindEffect(effect,effectName,uniformView);
                    if(effect.maskCount!==null&&(!reuseDrawState||effect.maskRevision!==maskRevision)){
                        gl.uniform1i(effect.maskCount,maskBytes.byteLength/(16*maskVectors));
                        if(maskBytes.byteLength)gl.uniform4fv(effect.maskArray,new Float32Array(maskBytes.buffer,maskBytes.byteOffset,maskBytes.byteLength/4));
                        effect.maskRevision=maskRevision;
                    }
                    if(effectName==='path-composite'){
                        const profile=textures.get(pathTextureId);
                        if(!profile)throw new Error('Missing path colour profile.');
                        if(profile!==boundPathTexture){
                            gl.activeTexture(gl.TEXTURE1);
                            gl.bindTexture(gl.TEXTURE_2D,profile);
                            gl.activeTexture(gl.TEXTURE0);
                            boundPathTexture=profile;
                        }
                        pathComposites++;
                    }
                    effectDraws++;
                }
                bindVao(upstreamVao);
                setProjection(projection);
                upstreamDraws++;
            } else {
                useProgram(program);
                bindVao(vao);
                const sign=offscreen?-1:1;
                if(!fastDraw||sign!==lastMaskedSign){gl.uniform1f(ySign,sign);lastMaskedSign=sign;}
                let dirty=!fastDraw||!maskedProjectionReady;
                for(let i=0;i<16&&!dirty;i++)dirty=projection[i]!==lastMaskedProjection[i];
                if(dirty){
                    gl.uniformMatrix4fv(project,false,projection);
                    lastMaskedProjection.set(projection);
                    maskedProjectionReady=true;
                }
                if(!reuseDrawState||maskRevision!==uploadedMaskRevision){
                    gl.uniform1i(maskCount,maskBytes.byteLength/(16*maskVectors));
                    gl.uniform4fv(maskArray,new Float32Array(maskBytes.buffer,maskBytes.byteOffset,maskBytes.byteLength/4));
                    uploadedMaskRevision=maskRevision;
                }
            }
            bindTexture(textures.get(id) ?? fallback);
            gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
            let elementOffset=0;
            if(streamVertices&&quads<=streamCapacity){
                // Append in vertex/index space so small draws do not replace the whole
                // WebGL buffer store. Orphan on wrap to preserve queued GPU work.
                if(streamCursor+quads>streamCapacity){
                    gl.bufferData(gl.ARRAY_BUFFER,streamCapacity*bytesPerQuad,gl.STREAM_DRAW);
                    streamCursor=0;
                }
                gl.bufferSubData(gl.ARRAY_BUFFER,streamCursor*bytesPerQuad,vertices,0,vertexLength);
                elementOffset=streamCursor*6*Uint16Array.BYTES_PER_ELEMENT;
                streamCursor+=quads;
            } else if(fastDraw) {
                gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STREAM_DRAW,0,vertexLength);
                streamCursor=streamCapacity;
            }
            else gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STREAM_DRAW);
            check('vertex upload');
            gl.drawElements(gl.TRIANGLES,quads*6,gl.UNSIGNED_SHORT,elementOffset);
            check('draw '+id+' quads '+quads);
            draws++;
            if(!fastDraw)canvas.dataset.draws=String(draws);
        }
    };
}

try {
    status.textContent='Starting .NET runtime…';
    bootMark('runtimeCreateStartMs');
    // Lazer supports switching language in the running game. The standalone
    // WASM loader otherwise leaves the packaged satellite assemblies unloaded.
    const { getAssemblyExports, getConfig, runMain, setModuleImports, localHeapViewU8 } =
        await dotnet.withConfig({loadAllSatelliteResources:true}).create();
    if(replayMiddleGlTiming&&typeof localHeapViewU8!=='function')
        throw Error('The WebAssembly heap view is unavailable for middle replay timing.');
    bootMark('runtimeCreateEndMs');
    async function preload(path){
        const response=await fetch(new URL(path,import.meta.url),{mode:'same-origin'});
        if(!response.ok)throw Error('Required asset '+path+' could not be loaded (HTTP '+response.status+').');
        return response;
    }
    const [shaderResponse,sampleResponse]=await Promise.all([preload('./texture-pair.json'),preload('./test-tone.wav')]);
    const shaders=await shaderResponse.json();
    const sampleBytes=new Uint8Array(await sampleResponse.arrayBuffer());
    bootMark('supportAssetsEndMs');
    if(!sampleBytes.length || sampleBytes.length>256*1024)throw Error('Built-in sample is invalid.');
    function toBase64(bytes){
        const chunks=[];
        for(let i=0;i<bytes.length;i+=0x4000)
            chunks.push(String.fromCharCode(...bytes.subarray(i,i+0x4000)));
        return btoa(chunks.join(''));
    }
    let graphics=makeGraphics(shaders);
    if(flags.get('fixture')==='1'&&flags.get('update-tree-attribution')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        window.osuStartOuterUpdateTree=()=>host.StartFixtureOuterUpdateTree();
        window.osuStopOuterUpdateTree=()=>host.StopFixtureOuterUpdateTree();
    }
    if(flags.has('fixture'))window.osuPathDrawCounts=()=>graphics.pathCounts();
    // Recover browser textures after a context reset without asking the managed glyph cache to reload.
    // These are level-0 CPU shadows only; render-target contents are not supported yet.
    const textureContents=new Map();
    const bridge=Object.fromEntries(Object.keys(graphics).map(name=>[name,(...args)=>graphics[name](...args)]));
    bridge.upload=(id,width,height,linear,x,y,w,h,view)=>{
        if(!textureContents.has(id)) textureContents.set(id,{width,height,linear,rgba:null});
        const shadow=textureContents.get(id);
        if(w&&h) {
            shadow.rgba ??= new Uint8Array(width*height*4);
            const bytes=view.slice(0,w*h*4);
            for(let row=0;row<h;row++) shadow.rgba.set(bytes.subarray(row*w*4,(row+1)*w*4),((y+row)*width+x)*4);
        }
        graphics.upload(id,width,height,linear,x,y,w,h,view);
    };
    bridge.deleteTexture=id=>{textureContents.delete(id);graphics.deleteTexture(id);};
    const pinnedVertices=fastDraw&&flags.has('pinned-vertices')&&typeof localHeapViewU8==='function';
    if(flags.has('fixture'))canvas.dataset.vertexTransport=pinnedVertices?'pinned':'copied';
    if(pinnedVertices)bridge.drawPinned=(id,pointer,length,...state)=>{
        const heap=localHeapViewU8();
        const start=pointer>>>0;
        if(!length||length<0||length%240!==0||start+length>heap.byteLength)
            throw new RangeError('Invalid pinned vertex span.');
        graphics.draw(id,heap.subarray(start,start+length),...state);
    };
    if(measure){
        for(const [name,fn] of Object.entries(bridge)){
            bridge[name]=(...args)=>{
                const start=performance.now();
                calls++;
                for(const arg of args)
                    if(arg && typeof arg.slice==='function' && typeof arg.length==='number') bytes+=arg.length;
                try { return fn(...args); }
                finally { bridgeMs+=performance.now()-start; }
            };
        }
    }
    if(replayMiddleFixture&&!measure){
        for(const [name,fn] of Object.entries(bridge))bridge[name]=(...args)=>{
            if(!captureReplayMiddle)return fn(...args);
            replayMiddleBridgeCalls++;
            if(!replayMiddleGlTiming)return fn(...args);
            const start=performance.now();
            try { return fn(...args); }
            finally {
                const ms=performance.now()-start;
                replayMiddleBridgeMs+=ms;
                if(ms>replayMiddleMaxCallMs){replayMiddleMaxCallMs=ms;replayMiddleMaxCall=name;}
            }
        };
    }
    if (smoke||replayMiddleFixture||replayUpdateAllocationFixture) {
        window.osuAudioClock = () => ({ state: audio.state(), time: audio.currentTime() });
        window.osuAudioRoutes = audio.routes;
    }
    setModuleImports('web-audio',{audio});
    setModuleImports('web-graphics',{gl:bridge});
    let screenshotRequest=null;
    setModuleImports('web-screenshot',{capture(mime,frames){
        if(screenshotRequest||!['image/png','image/jpeg'].includes(mime))return Promise.resolve(false);
        return new Promise(resolve=>{
            const request={mime,frames,resolve,lastDraws:graphics.drawCount()};
            screenshotRequest=request;
            request.timeout=setTimeout(()=>{
                if(screenshotRequest===request)screenshotRequest=null;
                resolve(false);
            },3000);
        });
    }});
    function finishScreenshotFrame(){
        const request=screenshotRequest;
        if(!request||request.lastDraws===graphics.drawCount())return;
        request.lastDraws=graphics.drawCount();
        if(--request.frames>0)return;
        screenshotRequest=null;
        clearTimeout(request.timeout);
        try {
            canvas.toBlob(blob=>{
                if(!blob){request.resolve(false);return;}
                const url=URL.createObjectURL(blob);
                const download=document.createElement('a');
                download.href=url;
                download.download='osu-'+new Date().toISOString().replaceAll(':','-')+(blob.type==='image/jpeg'?'.jpg':'.png');
                document.body.append(download);
                download.click();
                download.remove();
                setTimeout(()=>URL.revokeObjectURL(url),30_000);
                request.resolve(true);
            },request.mime,.92);
        }catch(error){console.warn('Game screenshot failed',error);request.resolve(false);}
    }
    const saveFixtureMode=['127.0.0.1','localhost','[::1]'].includes(location.hostname)&&
        flags.get('fixture')==='1'&&flags.get('checkpoint-timing')==='1'&&
        ['managed','native','parity','unsupported','invalid'].includes(flags.get('library-save-native-base64'))
        ? flags.get('library-save-native-base64') : null;
    let nativeSaveAttempt=null;
    const nativeToBase64=saveFixtureMode!=='managed'&&saveFixtureMode!=='unsupported'
        ? Uint8Array.prototype.toBase64 : null;
    let nativeSaveAvailable=false;
    if(typeof nativeToBase64==='function'&&typeof localHeapViewU8==='function'){
        try{
            nativeSaveAvailable=nativeToBase64.call(new Uint8Array([251,255,255]))==='+///'&&
                nativeToBase64.call(new Uint8Array([251]))==='+w=='&&
                nativeToBase64.call(new Uint8Array([251,255]))==='+/8=';
        }catch{}
    }
    // The pinned view is borrowed only during this import; only the encoded string leaves it.
    setModuleImports('library-save-fixture',{tryEncode(pointer,length){
        const attempt=nativeSaveAttempt;
        if(!attempt||!nativeSaveAvailable)return false;
        attempt.wire='managed-invalid-native';

        try{
            const heap=localHeapViewU8();
            const start=pointer>>>0;
            if(length<=0||start+length>heap.byteLength)return false;
            const view=heap.subarray(start,start+length);
            const started=attempt.measure?performance.now():0;
            const encoded=saveFixtureMode==='invalid'?'!':nativeToBase64.call(view);
            if(attempt.measure&&saveFixtureMode!=='invalid')attempt.nativeEncodeMs=performance.now()-started;
            const padding=(3-length%3)%3;
            if(typeof encoded!=='string'||encoded.length!==Math.ceil(length/3)*4||
                (padding!==0&&encoded.slice(-padding)!=='='.repeat(padding))||
                encoded[encoded.length-padding-1]==='=')return false;
            attempt.nativeValue=encoded;
            attempt.wire='native-js';
            return true;
        }catch{return false;}
    }});
    bootMark('managedResolveStartMs');
    const { BrowserLazerEntry: host } = await getAssemblyExports(getConfig().mainAssemblyName);
    // Keep timed difficulty attributes exact while avoiding interpreted quadratic
    // work during Player load. The stock path remains available for diagnostics.
    if(flags.get('difficulty-calculation')!=='stock'){
        host.EnableFixtureProgressiveDifficulty();
        host.EnableFixtureNativeDifficultyMath();
        host.EnableFixtureAimStableMerge();
    }
    if(flags.has('fixture')&&['0','1'].includes(flags.get('property-delegates'))&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        host.SetFixturePropertyDelegates(flags.get('property-delegates')==='1');
        window.osuPropertyBindingStats=()=>JSON.parse(host.ReadFixturePropertyBindings());
        console.log('Property delegates fixture:',flags.get('property-delegates')==='1'?'enabled':'stock');
    }
    if(flags.has('fixture')&&['0','1'].includes(flags.get('native-zip'))&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        host.SetFixtureNativeZip(flags.get('native-zip')==='1');
        console.log('Native ZIP fixture:',flags.get('native-zip')==='1'?'enabled':'stock');
    }
    if(flags.has('fixture')&&flags.get('shared-quad-batch')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        host.EnableFixtureSharedQuadBatch();
        console.log('Shared automatic quad batch fixture: enabled');
    }
    if(flags.has('fixture')&&flags.get('direct-draw-node')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        host.EnableFixtureDirectDrawNode();
        console.log('Direct draw-node fixture: enabled');
    }
    if(flags.has('fixture')&&flags.get('direct-judgement-line')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        host.EnableFixtureDirectJudgementLine();
        console.log('Direct judgement line fixture: enabled');
    }
    if(flags.has('fixture')&&flags.get('skip-empty-trackers')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        host.EnableFixtureSkipEmptyTrackers();
        console.log('Empty transform tracker fixture: enabled');
    }
    if(strictImportPhases&&flags.get('reuse-first-osu-decode')==='1')host.EnableFixtureReuseFirstOsuDecode();
    if(strictImportPhases&&flags.get('managed-import-phases')==='1')
        host.EnableFixtureManagedImportPhases();
    await runMain();
    bootMark('managedMainEndMs');
    if(flags.has('realmprobe')) {
        const mode=flags.get('realmprobe');
        status.textContent=mode==='snapshot'?host.ProbeRealmSnapshot():mode==='mutable'?
            host.ProbeRealmMutableRestore():host.ProbeRealmDatabase(mode==='session');
    } else {
    status.textContent='Loading framework scene…';
    let initialConfig, initialFiles, initialLibrary, initialRenderScale, initialGameSettings, releaseLibraryWriter;
    let bootLibraryReadMs=null;
    async function readBootLibrary(){
        const start=performance.now();
        try{return await persistedFile('game-library-v1');}
        finally{bootLibraryReadMs=performance.now()-start;}
    }
    bootMark('storageReadStartMs');
    try {
        [initialConfig,initialFiles,initialLibrary,initialRenderScale,initialGameSettings]=await Promise.all([
            persistedFile('framework.ini'),persistedFile('user-files'),bootPhases?readBootLibrary():persistedFile('game-library-v1'),
            persistedFile('render-scale'),persistedFile('game.ini')
        ]);
        bootMark('storageRecordsReadMs');
        releaseLibraryWriter=await acquireLibraryWriter();
        bootMark('storageLockEndMs');
    } catch (error) {
        libraryStatus.textContent='Browser storage temporarily unavailable: '+error.message;
    }
    const carrierParityFixture=flags.has('fixture')&&flags.get('argon-carrier-parity')==='1'
        &&(location.hostname==='127.0.0.1'||location.hostname==='localhost');
    const quadEmit=flags.get('quad-emit');
    if(quadEmit!==null&&flags.get('fixture')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        if(!['stock','direct'].includes(quadEmit))throw new Error('Invalid quad emit fixture mode.');
        host.ConfigureFixtureQuadEmit(Number(quadEmit==='direct'));
        window.osuReadAndResetQuadEmit=()=>host.ReadAndResetFixtureQuadEmit();
    }
    bootMark('startGameStartMs');
    const libraryBase64Chars=typeof initialLibrary==='string'?initialLibrary.length:0;
    let libraryRestoreWire='base64-string', libraryBrowserDecodeMs=null;
    {
        const storedLibraryBase64=typeof initialLibrary==='string'?initialLibrary:'';
        initialLibrary=undefined;
        let zippedLibrary=null;
        // Keep this cap in sync with BrowserLibrarySnapshot.maxEncodedLength.
        const maxLibraryBase64Chars=Math.floor((96*1024*1024+2)/3)*4+8*1024*1024;
        const forceLibraryStringRestore=flags.has('fixture')&&flags.get('library-string-restore')==='1';
        if(!carrierParityFixture&&!forceLibraryStringRestore&&storedLibraryBase64.length>0&&
            storedLibraryBase64.length<=maxLibraryBase64Chars&&storedLibraryBase64.length%4===0&&
            typeof host.StartGameWithLibraryZip==='function'&&typeof Uint8Array.fromBase64==='function'){
            const decodeStart=bootPhases?performance.now():0;
            try{
                const bytes=Uint8Array.fromBase64(storedLibraryBase64,{alphabet:'base64',lastChunkHandling:'strict'});
                // Strict padding/bits plus corresponding length confines this to canonical
                // v1 strings. In particular any ignored whitespace falls back to .NET.
                if(bytes.length>0&&Math.ceil(bytes.length/3)*4===storedLibraryBase64.length)zippedLibrary=bytes;
            }catch{/* Preserve the exact old managed validation/error path. */}
            if(bootPhases)libraryBrowserDecodeMs=performance.now()-decodeStart;
        }
        if(zippedLibrary)libraryRestoreWire='byte-array';
        const resultsGlyphCrop=flags.get('results-glyph-crop');
        if(resultsGlyphCrop!==null&&flags.has('fixture')&&flags.get('player-load-phases')==='1'&&
            ['localhost','127.0.0.1'].includes(location.hostname)){
            const mode=['stock','crop','verify','fallback'].indexOf(resultsGlyphCrop)+1;
            if(!mode)
                throw new Error('Unsupported Results glyph benchmark variant.');
            host.EnableFixtureResultsGlyphCrop(mode);
        }
        const songSelectGlyphCrop=flags.get('song-select-glyph-crop');
        if(songSelectGlyphCrop!==null&&flags.has('fixture')&&
            (flags.get('bulk-carousel')==='1'||flags.get('fixture-results-controls')==='1')&&
            ['localhost','127.0.0.1'].includes(location.hostname)){
            const mode=['stock','crop','verify'].indexOf(songSelectGlyphCrop)+1;
            if(!mode||resultsGlyphCrop!==null)
                throw new Error('Unsupported Song Select glyph variant; leave the validated Results crop at its default.');
            host.EnableFixtureSongSelectGlyphCrop(mode);
        }
        const retainedSongPages=flags.get('song-select-page-retention');
        if(retainedSongPages!==null&&flags.has('fixture')&&
            (flags.get('bulk-carousel')==='1'||flags.get('fixture-results-controls')==='1')&&
            ['localhost','127.0.0.1'].includes(location.hostname)){
            const mode=['stock','retain','fallback'].indexOf(retainedSongPages)+1;
            if(!mode||resultsGlyphCrop!==null||songSelectGlyphCrop!==null)
                throw new Error('Keep Results crop default and all Song Select crops OFF for the page lifetime test.');
            host.EnableFixtureSongSelectPageRetention(mode);
            window.osuMarkSongSelectRetentionStage=stage=>host.MarkFixtureSongSelectPageRetentionStage(stage);
        }
        const startGame=zippedLibrary?host.StartGameWithLibraryZip:host.StartGame;
        startGame.call(host,typeof initialConfig==='string'?initialConfig:'',typeof initialFiles==='string'?initialFiles:'',
            toBase64(sampleBytes),flags.has('fixture'),zippedLibrary??storedLibraryBase64,
            reuseDrawState,batchGlState,measure,flags.has('single-draw-root'),typeof initialGameSettings==='string'?initialGameSettings:'',
            fastDraw&&flags.has('merge-draws'),pinnedVertices,bootPhases!==null,carrierParityFixture);
    }
    bootMark('startGameEndMs');
    const playerLoadPhases=flags.has('fixture')&&flags.get('player-load-phases')==='1';
    const bulkCarousel=flags.has('fixture')&&flags.get('bulk-carousel')==='1';
    let bulkCarouselSnapshot='', bulkCarouselSnapshotRequested=false;
    if(bulkCarousel){
        window.osuBulkCarouselState=()=>{bulkCarouselSnapshotRequested=true; return bulkCarouselSnapshot;};
        window.osuBulkCarouselFilter=narrow=>host.QueueFixtureCarouselFilter(narrow);
    }
    const testModPanels=flags.has('fixture')&&flags.get('mod-panels-fixture')==='1';
    let cachedFixtureModPanels=null,lastModPanelProbe=-Infinity;
    if(testModPanels)host.EnableFixtureModPanels();
    if(flags.has('fixture')&&flags.get('mod-panel-trace')==='1')host.EnableFixtureModPanelTrace();
    if(flags.has('fixture')&&flags.get('mod-preset-callback-probe')==='1')host.EnableFixtureModPresetCallbackProbe();
    let lastProfiledScreen='', lastProfiledScreenReady=false, nextLoaderSample=0;
    if(playerLoadPhases)host.EnablePlayerLoadPhases();
    if(flags.has('fixture')&&flags.get('progressive-difficulty')==='1'&&
        (location.hostname==='127.0.0.1'||location.hostname==='localhost')){
        host.EnableFixtureProgressiveDifficulty();
        canvas.dataset.progressiveDifficulty='true';
        console.log('Progressive difficulty fixture: enabled');
    }
    if(flags.has('fixture')&&flags.get('deferred-gameplay-pools')==='1'&&
        ['127.0.0.1','localhost','[::1]'].includes(location.hostname))
        host.EnableFixtureDeferredGameplayPools();
    if(flags.has('fixture')&&flags.get('deferred-slider-pools')==='1'&&
        ['127.0.0.1','localhost','[::1]'].includes(location.hostname))
        host.EnableFixtureDeferredSliderPools();
    if(flags.has('fixture')&&flags.get('aim-stable-merge')==='1'&&
        ['127.0.0.1','localhost','[::1]'].includes(location.hostname))
        host.EnableFixtureAimStableMerge();
    if(flags.has('fixture')&&flags.get('cooperative-timed-difficulty')==='1'&&
        ['127.0.0.1','localhost','[::1]'].includes(location.hostname))
        host.EnableFixtureCooperativeTimedDifficulty();
    if(flags.has('fixture')&&flags.get('verify-timed-difficulty')==='1'&&
        (location.hostname==='127.0.0.1'||location.hostname==='localhost'))
        host.EnableFixtureTimedDifficultyVerification();
    if(flags.has('fixture')&&flags.get('native-difficulty-math')==='1'&&
        (location.hostname==='127.0.0.1'||location.hostname==='localhost')){
        host.EnableFixtureNativeDifficultyMath();
        console.log('Native difficulty math fixture: enabled');
    }
    const firstSoloLoaderDelay=flags.get('first-solo-loader-delay');
    if(firstSoloLoaderDelay&&playerLoadPhases&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
        if(!['stock','early'].includes(firstSoloLoaderDelay))throw Error('Invalid first Solo loader trial');
        host.EnableFixtureFirstSoloLoaderDelay(firstSoloLoaderDelay==='stock'?1:2);
    }
    if(playerLoadPhases&&flags.get('circle-judgement-pools')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname))
        host.EnableBrowserLazyCircleJudgementPools();
    const scaleOptions=new Set(['1','0.85','0.7']);
    function setRenderScale(value){
        renderScaleInput.value=scaleOptions.has(value)?value:'1';
        renderScale=Number(renderScaleInput.value);
    }
    setRenderScale(initialRenderScale);
    renderScaleInput.onchange=()=>{
        setRenderScale(renderScaleInput.value);
        void persistedFile('render-scale',renderScaleInput.value).catch(error=>{
            storageStatus.textContent='Render scale not saved: '+error.message;
        });
    };
    if(flags.has('fixture')){
        if(replayUpdateAllocationFixture){
            window.osuStartReplayUpdateAllocations=()=>captureReplayUpdateAllocations=host.BeginReplayUpdateAllocations();
            window.osuStopReplayUpdateAllocations=()=>{
                captureReplayUpdateAllocations=false;
                return JSON.parse(host.EndReplayUpdateAllocations());
            };
        }
        if(flags.get('shared-path-batch')==='1'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
            host.EnableSharedPathBatchFixture();
            window.osuSharedPathBatchUses=()=>host.ReadSharedPathBatchUses();
        }
        if(flags.get('late-replay-clock')==='1'&&(location.hostname==='127.0.0.1'||location.hostname==='localhost'))
            window.osuReplayFixtureTime=()=>host.ReplayFixtureTime();
        if(replayMiddleFixture){
            window.osuBeginReplayMiddle=()=>{
                captureReplayMiddle=replayMiddleAllocations?host.BeginAllocationReplayMiddleCapture():
                    replayMiddleGlTiming?host.BeginRenderReplayMiddleCapture():host.BeginReplayMiddleCapture();
                if(captureReplayMiddle)replayMiddleBridgeRows=new Map();
                return captureReplayMiddle;
            };
            window.osuEndReplayMiddle=()=>{
                captureReplayMiddle=false;
                const rows=JSON.parse(host.EndReplayMiddleCapture());
                for(const row of rows){
                    const bridgeRow=replayMiddleBridgeRows.get(row.RafMs);
                    if(replayMiddleGlTiming)Object.assign(row,bridgeRow);
                    else row.WebGlInteropCalls=bridgeRow??null;
                }
                replayMiddleBridgeRows=undefined;
                return rows;
            };
            window.osuRewindReplayMiddle=()=>host.RewindReplayMiddle();
            if(replayMiddleAllocations)
                window.osuReadReplayDrawAllocations=()=>JSON.parse(host.ReadReplayDrawAllocations());
        }
        if(flags.has('drawable-profile')){
            window.osuSetDrawableProfiler=enabled=>host.SetDrawableTypeProfiler(enabled);
            window.osuSetDrawableFrameProfiler=enabled=>host.SetDrawableFrameProfiler(enabled);
            window.osuDrawableProfile=()=>JSON.parse(host.ReadDrawableTypeProfile());
        }
        if(testModPanels)window.osuFixtureModPanels=()=>cachedFixtureModPanels;
    if(testModPanels&&flags.get('mod-presets-live-fixture')==='1'&&(location.hostname==='127.0.0.1'||location.hostname==='localhost'))
        window.osuFixturePresetLiveCommand=operation=>host.FixturePresetLiveCommand(operation,true);
        window.osuReadLocalBeatmap=id=>host.ReadImportedBeatmap(id);
        if(strictImportPhases&&flags.get('first-decode-parity')==='1')window.osuReadImportedParity=id=>host.ReadImportedBeatmapParity(id);
        window.osuLocalScoreCount=()=>host.CountLocalScores();
        window.osuFixtureEditor=()=>host.OpenFixtureEditor();
        window.osuSaveFixtureEditor=()=>host.SaveFixtureEditor();
        window.osuCurrentRuleset=()=>host.CurrentRuleset();
        if(flags.has('nofail-fixture')){
            window.osuSetFixtureNoFail=()=>host.SetFixtureNoFail();
            window.osuFixtureNoFailSelected=()=>host.FixtureNoFailSelected();
        }
        if(flags.get('fixture-slider-input')==='1'&&(location.hostname==='127.0.0.1'||location.hostname==='localhost')){
            window.osuInputFixtureTime=()=>host.InputFixtureTime();
            window.osuInputSliderFixtureManifest=id=>JSON.parse(host.InputSliderFixtureManifest(id)||'null');
            window.osuInputSliderFixtureScore=(setId,mapId)=>JSON.parse(host.InputSliderFixtureScore(setId,mapId)||'null');
            if(flags.get('fixture-first-slider')==='1'){
                window.osuPrepareFixtureFirstSlider=(setId,relax)=>host.PrepareFixtureFirstSlider(setId,relax);
                window.osuFixtureFirstSliderState=setId=>JSON.parse(host.FixtureFirstSliderState(setId)||'null');
            }
        }
        if(flags.get('fixture-results-controls')==='1'&&(location.hostname==='127.0.0.1'||location.hostname==='localhost')){
            window.osuResultsControlsFixtureState=id=>JSON.parse(host.ResultsControlsFixtureState(id)||'null');
        }
        if(flags.get('mask-cost')==='1'&&(flags.has('fixture-hits')||flags.get('late-replay-clock')==='1')&&
            (location.hostname==='127.0.0.1'||location.hostname==='localhost')){
            window.osuSetBrowserMaskCostCapture=enabled=>host.SetBrowserMaskCostCapture(enabled);
            window.osuReadBrowserMaskCost=()=>host.ReadBrowserMaskCost();
        }
        if(flags.has('fixture-hits')){
            if(flags.get('argon-inline-carrier')==='1')host.EnableArgonInlineCarrier();
            if(flags.get('argon-ring-cost')==='1'){
                host.EnableArgonRingCost();
                window.osuSetArgonRingCapture=enabled=>host.SetArgonRingCapture(enabled);
                window.osuReadArgonRingCost=()=>host.ReadArgonRingCost();
            }
            window.osuInputFixtureTime=()=>host.InputFixtureTime();
            window.osuInputFixtureProjection=()=>JSON.parse(host.InputFixtureProjection()||'null');
            window.osuInputFixtureGreats=()=>host.InputFixtureGreats();
            if(flags.get('replay-roundtrip')==='1'){
                window.osuQueueFixtureReplaySummary=id=>host.QueueFixtureReplaySummary(id);
                window.osuReadFixtureReplaySummary=()=>host.ReadFixtureReplaySummary();
            }
        }
        window.osuFixtureHitLighting=()=>host.FixtureHitLighting();
        window.osuSetFixtureHitLighting=value=>host.SetFixtureHitLighting(value);
        window.osuReadFixtureSkin=id=>host.ReadFixtureSkin(id);
        window.osuSelectFixtureSkin=id=>host.SelectFixtureSkin(id);
    }
    libraryStatus.textContent=releaseLibraryWriter
        ? (libraryBase64Chars>0?'Browser library restored.':'Maps are saved to this browser after import.')
        : 'Saving is unavailable in this tab. The last saved library is unchanged.';
    let importing=false, savingLibrary=false, scoreSavePending=false, savedScoreVersion=0;
    let nextScoreSaveAttempt=0, scoreSaveStableFrames=0, lastScoreSaveFrame=0, lastScoreSaveScreen='';
    const traceScoreCheckpoint=flags.has('checkpoint-timing');
    let lastGameSettings=initialGameSettings, savingGameSettings=false, gameSettingsVersion=0, settingsWrites=Promise.resolve();
    let currentImportIdbTrace;
    if(strictImportIdb)window.osuReadStrictImportIdbTrace=()=>currentImportIdbTrace;
    function saveSettingsRecord(next,library,timings,trace){
        const queued=timings?performance.now():0;
        settingsWrites=settingsWrites.catch(()=>{}).then(async()=>{
            const started=timings?performance.now():0;
            if(timings)timings.writerQueueMs=started-queued;
            const changed=next&&lastGameSettings!==next;
            if(library!==undefined){
                try{
                    if(trace){
                        idbTraceMark(trace,'writerStart');
                        trace.frameDeadlineMs=trace.marks.writerStart+2000;
                    }
                    await persistedFile('game-library-v1',library,changed?{key:'game.ini',value:next}:undefined,trace);
                    if(timings)timings.committed=true;
                }finally{
                    idbTraceMark(trace,'writerEnd');
                    if(timings)timings.idbWriteMs=performance.now()-started;
                }
            }else if(changed){
                await persistedFile('game.ini',next);
            }
            if(changed){
                lastGameSettings=next;
                storageStatus.dataset.gameSettingsVersion=String(++gameSettingsVersion);
            }
        });
        return settingsWrites;
    }
    // The native game already debounces writes to its virtual filesystem. Keep
    // the small file separate from the map/skin archive and do no work in play.
    const gameSettingsTimer=setInterval(async()=>{
        if(stopped||paused||document.hidden||!releaseLibraryWriter||savingLibrary||savingGameSettings
            ||canvas.dataset.screen?.includes('Player')||!host.MenuReached())return;
        savingGameSettings=true;
        try{
            const next=host.ReadGameSettings();
            if(next&&lastGameSettings!==next)await saveSettingsRecord(next);
        }catch(error){
            storageStatus.textContent='Game settings not saved: '+error.message;
        }finally{savingGameSettings=false;}
    },1000);
    async function checkpointLibrary(source='manual'){
        if(!releaseLibraryWriter||stopped||savingLibrary)return false;
        savingLibrary=true;
        libraryStatus.dataset.saved='pending';
        saveLibraryButton.disabled=true;
        try {
            const scoreVersion=host.ScoreCheckpointVersion();
            const captureStart=traceScoreCheckpoint?performance.now():0;
            const saveMode=source==='import'?(saveFixtureMode??'auto'):null;
            const attempt=saveMode?{wire:saveMode==='managed'?'managed':!nativeSaveAvailable||
                typeof host.SaveLibraryNativeBase64!=='function'?'managed-unsupported':'managed-unavailable',
                nativeEncodeMs:null,nativeValue:null,measure:traceScoreCheckpoint}:null;
            let checkpoint;
            if(attempt&&attempt.wire==='managed-unavailable'){
                nativeSaveAttempt=attempt;
                try{checkpoint=host.SaveLibraryNativeBase64(traceScoreCheckpoint,saveMode==='parity');}
                finally{nativeSaveAttempt=null;}
                if(attempt.nativeValue!==null){
                    if(saveMode==='parity'&&checkpoint!==attempt.nativeValue)
                        throw Error('Native checkpoint Base64 differs from managed Base64 for the same ZIP.');
                    checkpoint=attempt.nativeValue;
                    attempt.nativeValue=null;
                }
                if(!checkpoint)throw Error('Library checkpoint has no valid Base64.');
            }else{
                checkpoint=host.SaveLibrary(traceScoreCheckpoint);
            }
            const timings=traceScoreCheckpoint?{source,screen:canvas.dataset.screen,captureInteropMs:performance.now()-captureStart,base64Chars:checkpoint.length,committed:false}:undefined;
            if(attempt&&timings)Object.assign(timings,{saveMode,saveWire:attempt.wire,nativeEncodeMs:attempt.nativeEncodeMs,
                writerAttempts:0,exactParity:saveMode==='parity'&&attempt.wire==='native-js',durableParity:false});
            const settingsStart=timings?performance.now():0;
            const gameSettings=host.ReadGameSettings();
            if(timings)timings.settingsReadMs=performance.now()-settingsStart;
            try{
                if(attempt&&timings)timings.writerAttempts++;
                const trace=strictImportIdb&&source==='import'
                    ?currentImportIdbTrace={marks:{},frames:[],frameDeadlineMs:0,frameTruncated:false}:undefined;
                idbTraceMark(trace,'writerQueued');
                await saveSettingsRecord(gameSettings,checkpoint,timings,trace);
                if(timings?.exactParity){
                    timings.durableParity=await persistedFile('game-library-v1')===checkpoint;
                    if(!timings.durableParity)throw Error('Stored checkpoint differs from the exact canonical Base64.');
                }
            }finally{
                if(timings){
                    try{Object.assign(timings,JSON.parse(host.ReadCheckpointTimings()));}
                    catch{timings.managedTimingUnavailable=true;}
                    console.info('Library checkpoint phases:',JSON.stringify(timings));
                }
            }
            libraryStatus.textContent='Browser library saved.';
            libraryStatus.dataset.saved='true';
            savedScoreVersion=scoreVersion;
            libraryStatus.dataset.scoreVersion=String(savedScoreVersion);
            return true;
        }catch(error){
            libraryStatus.textContent='Library not saved: '+error.message;
            libraryStatus.dataset.saved='false';
            return false;
        }finally{
            savingLibrary=false;
            saveLibraryButton.disabled=stopped||!host.MenuReached();
        }
    }
    function queueScoreCheckpoint(){
        scoreSavePending=true;
        scoreSaveStableFrames=0;
        lastScoreSaveFrame=0;
        lastScoreSaveScreen='';
        const deadline=performance.now()+600;
        function attempt(idleDeadline){
            // The score may already have been saved manually, or another map may have begun.
            if(document.hidden||stopped||!releaseLibraryWriter||importing||savingLibrary||
                host.ScoreCheckpointVersion()<=savedScoreVersion||host.CurrentScreen().includes('Player')){
                scoreSavePending=false;
                return;
            }
            const remaining=deadline-performance.now();
            if(remaining>0&&(scoreSaveStableFrames<4||(idleDeadline&&!idleDeadline.didTimeout&&idleDeadline.timeRemaining()<4))){
                setTimeout(seekIdle,Math.min(40,remaining));
                return;
            }
            // Avoid retrying every frame on quota/write failures, while permitting a new score
            // to be picked up if it arrives during this checkpoint's asynchronous IDB write.
            void checkpointLibrary('score').finally(()=>{
                nextScoreSaveAttempt=performance.now()+2500;
                scoreSavePending=false;
            });
        }
        function seekIdle(){
            const remaining=deadline-performance.now();
            if(remaining<=0||typeof window.requestIdleCallback!=='function')attempt();
            else window.requestIdleCallback(attempt,{timeout:Math.max(1,Math.ceil(remaining))});
        }
        setTimeout(seekIdle,300);
    }
    saveLibraryButton.onclick=()=>void checkpointLibrary();
    const modeNames=['osu!','osu!taiko','osu!catch','osu!mania'];
    openImported.onclick=()=>host.ShowImportedBeatmap(Number(importedModeInput.value));
    importInput.addEventListener('change',async()=>{
        const file=importInput.files?.[0];
        if(!file || stopped || importing || !host.MenuReached())return;
        if(file.name.toLowerCase().endsWith('.osk')){
            delete importStatus.dataset.skinResult;
            if(canvas.dataset.screen?.includes('Player')){
                importStatus.textContent='Import failed: leave gameplay before importing a skin.';
                importInput.value='';
                return;
            }
        }
        if(strictImportPhases)strictImportMark('handler');
        importing=true;
        importInput.disabled=true;
        try{
            if(file.size>32*1024*1024)throw Error('The local import limit is 32 MiB per archive.');
            importStatus.textContent='Importing into osu!lazer…';
            if(strictImportPhases)strictImportMark('file-array-buffer-start');
            const buffer=await file.arrayBuffer();
            if(strictImportPhases)strictImportMark('file-array-buffer-end');
            const bytes=new Uint8Array(buffer);
            if(stopped)return;
            libraryStatus.dataset.saved='pending';
            if(strictImportPhases)strictImportMark('managed-archive-start');
            const importedJson=await host.ImportBeatmapArchive(file.name,bytes);
            if(strictImportPhases)strictImportMark('managed-archive-return');
            const imported=JSON.parse(importedJson);
            if(stopped)return;
            if(strictImportPhases)strictImportMark('checkpoint-start');
            const saved=await checkpointLibrary('import');
            if(strictImportPhases)strictImportMark('checkpoint-end');
            if(imported.kind==='skin'){
                importStatus.textContent=(saved?'Skin imported and saved: ':'Skin imported in this tab: ')
                    +imported.name+'. Choose it in the game skin settings.';
                importStatus.dataset.skinResult=JSON.stringify(imported);
                return;
            }
            importStatus.textContent=(saved?'Imported and saved: ':'Imported in this tab: ')+imported.title+' ('+imported.difficulties+' difficulties)';
            importStatus.dataset.result=JSON.stringify(imported);
            if(strictImportPhases)strictImportMark('result-published');
            importedModeInput.replaceChildren(...imported.rulesets.map(mode=>{
                const option=document.createElement('option');
                option.value=String(mode);
                option.textContent=modeNames[mode]??('Mode '+mode);
                return option;
            }));
            importedModeInput.disabled=false;
            openImported.disabled=false;
            if(strictImportPhases)strictImportMark('controls-published');
        }catch(error){importStatus.textContent='Import failed: '+error.message;}
        finally{importing=false;importInput.disabled=stopped||!host.MenuReached();importInput.value='';}
    });
    const ime=document.querySelector('#text-input');
    let textActive=false, composing=false, suppressCommit=null;
    function syncText(){
        const active=host.AcceptsText();
        if(active){
            const r=canvas.getBoundingClientRect();
            ime.style.left=Math.max(0,Math.min(innerWidth-4,r.left+host.CaretX()))+'px';
            ime.style.top=Math.max(0,Math.min(innerHeight-4,r.top+host.CaretY()))+'px';
        }
        if(textActive!==active){
            textActive=active;
            if(!active&&document.hasFocus()&&document.activeElement===ime)
                canvas.focus({preventScroll:true});
            ime.disabled=!active;
            if(!active){
                composing=false;
                suppressCommit=null;
                ime.value='';
            }
        }
        // A canvas click or fullscreen transition may move DOM focus while the
        // native textbox stays active. Restore its text receiver without taking
        // focus away from the browser controls.
        if(active&&document.hasFocus()&&document.activeElement===canvas)
            ime.focus({preventScroll:true});
    }
    ime.addEventListener('compositionstart',()=>{composing=true;suppressCommit=null;});
    ime.addEventListener('compositionupdate',e=>{
        if(composing)host.Composition(e.data||'');
    });
    ime.addEventListener('compositionend',e=>{
        composing=false;
        suppressCommit=e.data||'';
        host.CommitComposition(suppressCommit);
        ime.value='';
        queueMicrotask(()=>{suppressCommit=null;});
    });
    ime.addEventListener('input',e=>{
        if(composing || e.isComposing)return;
        const text=e.data ?? ime.value;
        if(text && !(text===suppressCommit || e.inputType==='insertFromComposition'))host.Text(text);
        ime.value='';
    });
    ime.addEventListener('blur',()=>{
        if(composing && !stopped)host.CommitComposition('');
        composing=false;
        ime.value='';
    });
    const fullScreen=document.querySelector('#fullscreen');
    const showFullscreenMenu=document.querySelector('#fullscreen-menu-toggle');
    fullScreen.disabled=!shell.requestFullscreen;
    let hintTimer,keyboardLockEpoch=0,keyboardLocked=false;
    const functionCodes=Array.from({length:12},(_,i)=>'F'+(i+1));
    // Physical codes, grouped by the exact modifiers of conflicting game and browser shortcuts.
    const ctrlGameCodes=new Set(['KeyB','KeyD','KeyE','KeyF','KeyH','KeyJ','KeyL','KeyN','KeyO','KeyP','KeyR','KeyT','F4']);
    const ctrlShiftGameCodes=new Set(['KeyA','KeyB','KeyE','KeyO','KeyR','KeyS','KeyT']);
    const altGameCodes=new Set(['Home','ArrowLeft','ArrowRight','KeyE']);
    const lockedCodes=[...new Set(['Escape',...functionCodes,...ctrlGameCodes,...ctrlShiftGameCodes,...altGameCodes,'KeyW'])];
    const pressedShortcutKeys=new Set(), consumedShortcutKeys=new Set();
    const isFullscreen=()=>document.fullscreenElement===shell;
    const gameHasFocus=()=>document.activeElement===canvas||document.activeElement===ime;
    const resetShortcutKeys=()=>{pressedShortcutKeys.clear();consumedShortcutKeys.clear();};
    function unlockFullscreenKeyboard(){
        keyboardLockEpoch++;
        if(keyboardLocked)navigator.keyboard?.unlock?.();
        keyboardLocked=false;
    }
    async function lockFullscreenKeyboard(){
        if(!isFullscreen()||typeof navigator.keyboard?.lock!=='function')return;
        const epoch=++keyboardLockEpoch;
        try {
            await navigator.keyboard.lock(lockedCodes);
            if(epoch===keyboardLockEpoch&&isFullscreen())keyboardLocked=true;
            else if(!isFullscreen()||stopped)navigator.keyboard.unlock();
        } catch { /* Fullscreen and the on-screen controls still work if permission is denied. */ }
    }
    const setMenuOpen=open=>{
        shell.toggleAttribute('data-menu-closed',!open);
        if(!open)canvas.focus({preventScroll:true});
    };
    showFullscreenMenu.addEventListener('click',()=>{
        setMenuOpen(true);
        fullScreen.focus({preventScroll:true});
    });
    window.addEventListener('keydown',event=>{
        const code=event.code;
        if(event.isComposing)return;
        if(consumedShortcutKeys.has(code)){
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        if(isFullscreen()&&(event.target===canvas||event.target===ime)&&!event.metaKey){
            if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&code==='KeyW'&&keyboardLocked){
                // Close tab has no stock game action; don't turn Ctrl+W into a hit.
                consumedShortcutKeys.add(code);
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            const gameShortcut=event.ctrlKey&&!event.altKey
                ? (event.shiftKey?ctrlShiftGameCodes:ctrlGameCodes).has(code)
                : event.altKey&&!event.ctrlKey&&!event.shiftKey&&altGameCodes.has(code);
            // Suppress browser defaults, but give osu! the complete key sequence (including Ctrl+R).
            if(gameShortcut||(!event.ctrlKey&&!event.altKey&&(code==='Escape'||functionCodes.includes(code))))
                event.preventDefault();
        }
        if((code!=='F3'&&code!=='KeyD')||event.ctrlKey||event.metaKey||event.altKey||
            event.target===ime||(!isFullscreen()&&event.target!==canvas))return;
        const other=code==='F3'?'KeyD':'F3';
        const chord=pressedShortcutKeys.has(other);
        pressedShortcutKeys.add(code);
        if(code==='F3'||chord){
            consumedShortcutKeys.add(code);
            event.preventDefault();
            event.stopImmediatePropagation();
            if(chord&&!event.repeat)setMenuOpen(shell.hasAttribute('data-menu-closed'));
        }
    },true);
    window.addEventListener('keyup',event=>{
        pressedShortcutKeys.delete(event.code);
        if(consumedShortcutKeys.delete(event.code)){
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    },true);
    window.addEventListener('blur',()=>{
        resetShortcutKeys();
        if(!stopped)host.Focus(false);
    });
    window.addEventListener('focus',()=>{
        if(!stopped&&!paused&&!lost&&!document.hidden)host.Focus(gameHasFocus());
    });
    fullScreen.addEventListener('click',async()=>{
        try{
            if(isFullscreen())await document.exitFullscreen();
            else {
                if(typeof navigator.keyboard?.lock==='function'){
                    await shell.requestFullscreen();
                    if(!stopped)void lockFullscreenKeyboard();
                }else{
                    try{
                        await shell.requestFullscreen({keyboardLock:'browser'});
                        keyboardLocked=!stopped&&isFullscreen();
                    }catch(error){
                        if(error.name!=='NotSupportedError')throw error;
                        await shell.requestFullscreen();
                    }
                }
            }
        }catch(error){status.textContent='Fullscreen unavailable: '+error.message;}
    });
    document.addEventListener('fullscreenchange',()=>{
        const active=isFullscreen();
        resetShortcutKeys();
        if(!active){
            unlockFullscreenKeyboard();
            if(!stopped)host.Focus(false);
        }
        fullScreen.textContent=active?'Exit fullscreen':'Fullscreen';
        setMenuOpen(!active);
        if(!active&&!stopped&&!lost&&!paused&&!document.hidden)host.Focus(gameHasFocus());
        clearTimeout(hintTimer);
        shell.toggleAttribute('data-show-hint',active);
        if(active)hintTimer=setTimeout(()=>shell.removeAttribute('data-show-hint'),2500);
        host.Resize(Math.round(canvas.clientWidth),Math.round(canvas.clientHeight));
    });
    volume.value=String(host.Volume());
    let saved=Promise.resolve();
    function save(){
        const config=host.SaveSettings();
        if(!config)return;
        saved=saved.catch(()=>{}).then(()=>persistedFile('framework.ini',config)).then(
            ()=>storageStatus.textContent='Settings saved',
            error=>storageStatus.textContent='Save failed: '+error.message);
    }
    volume.addEventListener('change',()=>{
        host.SetVolume(Number(volume.value)); save();
    });

    let previousStatsTime, statsFromTime, statsFrameCount=0;
    const frameTimes=new Float64Array(512);
    function updateRenderStats(timestamp){
        if(shell.hasAttribute('data-menu-closed')){
            previousStatsTime=statsFromTime=undefined;
            statsFrameCount=0;
            return;
        }
        if(previousStatsTime===undefined)statsFromTime=timestamp;
        else{
            frameTimes[statsFrameCount%frameTimes.length]=timestamp-previousStatsTime;
            statsFrameCount++;
        }
        previousStatsTime=timestamp;
        const elapsed=timestamp-statsFromTime;
        if(elapsed<1000||statsFrameCount===0)return;
        const ordered=frameTimes.slice(0,Math.min(statsFrameCount,frameTimes.length)).sort();
        const p95=ordered[Math.ceil(ordered.length*.95)-1];
        renderStats.textContent=Math.round(1000*statsFrameCount/elapsed)+' FPS · p95 '+p95.toFixed(1)+' ms · '+canvas.width+'×'+canvas.height;
        statsFromTime=timestamp; statsFrameCount=0;
    }

    let pendingCarrierParity=null;
    if(carrierParityFixture){
        const sample=state=>new Promise((resolve,reject)=>{
            if(pendingCarrierParity){reject(new Error('Argon parity capture already pending'));return;}
            pendingCarrierParity={state,frames:0,resolve,reject};
        });
        function diffPixels(a,b){
            if(a.width!==b.width||a.height!==b.height)throw new Error('Argon parity viewport changed');
            let different=0,first=null,maxDelta=0;const tiles=[0,0,0];
            for(let i=0;i<a.pixels.length;i+=4){
                let delta=0;
                for(let c=0;c<4;c++)delta=Math.max(delta,Math.abs(a.pixels[i+c]-b.pixels[i+c]));
                if(delta){if(first===null)first=[(i/4)%a.width,Math.floor(i/4/a.width)];different++;tiles[Math.min(2,Math.floor(((i/4)%a.width)*3/a.width))]++;maxDelta=Math.max(maxDelta,delta);}
            }
            return {different,tiles,first,maxDelta};
        }
        window.osuRunArgonCarrierParity=async()=>{
            const background=await sample(-1);
            const phases=[];
            for(let phase=0;phase<3;phase++){
                const reference=await sample(2*phase);
                const repeated=await sample(2*phase);
                const candidate=await sample(2*phase+1);
                const referenceAfter=await sample(2*phase);
                const visible=diffPixels(background,reference),repeat=diffPixels(reference,repeated),
                    restore=diffPixels(reference,referenceAfter),difference=diffPixels(reference,candidate);
                phases.push({phase,visible,repeat,restore,difference});
            }
            const backgrounds=diffPixels(background,await sample(-1));
            const passed=backgrounds.different===0&&phases.every(p=>p.visible.tiles.every(n=>n>3)&&
                p.repeat.different===0&&p.restore.different===0&&p.difference.different===0);
            return {passed,width:background.width,height:background.height,backgrounds,phases};
        };
    }

    function frame(timestamp) {
        raf=0;
        if(paused || lost || stopped || document.hidden || graphics.contextLost())return;
        const idbTrace=currentImportIdbTrace;
        let frameProbe;
        if(idbTrace?.frameDeadlineMs&&!('writerEnd' in idbTrace.marks)){
            const frameStartMs=performance.now();
            if(frameStartMs<idbTrace.frameDeadlineMs&&idbTrace.frames.length<128)
                frameProbe={frameStartMs,tickStartMs:null,tickEndMs:null,frameEndMs:null};
            else idbTrace.frameTruncated=true;
        }
        try {
            host.Resize(Math.round(canvas.clientWidth),Math.round(canvas.clientHeight));
            // DOM inputs enter the framework through BrowserInputHandler.
            const tickStart = measure ? performance.now() : 0;
            if(pendingCarrierParity?.frames===0)host.SetArgonCarrierParityRequest(pendingCarrierParity.state);
            let elapsed;
            if(frameProbe&&strictImportHostTick){
                if(!host.SetFixtureHostTickPhases(true))throw Error('Strict host Tick probe not available in this fixture.');
                try{
                    frameProbe.tickStartMs=performance.now();
                    elapsed=host.Tick(timestamp);
                    frameProbe.tickEndMs=performance.now();
                }finally{host.SetFixtureHostTickPhases(false);}
                frameProbe.hostTickPhases=JSON.parse(host.ReadFixtureHostTickPhases());
            }else{
                if(frameProbe)frameProbe.tickStartMs=performance.now();
                if(captureReplayMiddle){
                    replayMiddleBridgeCalls=0;
                    if(replayMiddleGlTiming){
                        replayMiddleBridgeMs=replayMiddleMaxCallMs=0;
                        replayMiddleMaxCall=null;
                        const WasmBytesBefore=localHeapViewU8().byteLength;
                        elapsed=host.TickReplayMiddle(timestamp,performance.now());
                        if(replayMiddleBridgeRows.size<20000)replayMiddleBridgeRows.set(timestamp,{
                            WebGlInteropCalls:replayMiddleBridgeCalls, WebGlJsMs:replayMiddleBridgeMs,
                            WebGlJsMaxCallMs:replayMiddleMaxCallMs, WebGlJsMaxCall:replayMiddleMaxCall,
                            WasmBytesBefore, WasmBytesAfter:localHeapViewU8().byteLength,
                        });
                    }else{
                        elapsed=host.TickReplayMiddle(timestamp,performance.now());
                        if(replayMiddleBridgeRows.size<20000)replayMiddleBridgeRows.set(timestamp,replayMiddleBridgeCalls);
                    }
                }else if(captureReplayUpdateAllocations)elapsed=host.TickReplayUpdateAllocations(timestamp);
                else elapsed=host.Tick(timestamp);
                if(frameProbe)frameProbe.tickEndMs=performance.now();
            }
            finishScreenshotFrame();
            canvas.dataset.elapsed=String(elapsed);
            if(pendingCarrierParity&&pendingCarrierParity.frames===0&&host.ArgonCarrierParityAppliedState()===pendingCarrierParity.state)
                pendingCarrierParity.frames=1;
            else if(pendingCarrierParity?.frames>0&&++pendingCarrierParity.frames===5){
                const capture=pendingCarrierParity;
                pendingCarrierParity=null;
                try{capture.resolve(graphics.readArgonParityCrop());}catch(error){capture.reject(error);}
            }
            if(testModPanels&&timestamp-lastModPanelProbe>=80){
                lastModPanelProbe=timestamp;
                const pieces=host.FixtureModPanels().split('|');
                if(pieces.length!==10)cachedFixtureModPanels=null;
                else{
                    const [visible,closed,logical,expected,prepared,attached,ready,selected,buttonX,buttonY]=pieces.map(Number);
                    cachedFixtureModPanels={visible:visible===1,closed:closed===1,logical,expected,prepared,attached,ready:ready===1,selected,buttonX,buttonY};
                }
            }
            if(fastDraw)canvas.dataset.draws=String(graphics.drawCount());
            updateRenderStats(timestamp);
            const updates=host.SceneUpdates();
            if(measure)measureFrame(timestamp,performance.now()-tickStart,updates,host);
            syncText();
            if(smoke){canvas.dataset.sceneText=host.SceneText();canvas.dataset.touch=host.SceneTouch();}
            if ((host.SoundResult() & 1) !== 0 && audio.audibleStarts() > 0) sound.dataset.played = audio.state();
            if (smoke) sound.dataset.audio = host.SoundDiagnostic();
            if ((host.SoundResult() & 2) !== 0) sound.dataset.track = 'verified';
            canvas.dataset.sceneUpdates=String(updates);
            canvas.dataset.screen=host.CurrentScreen();
            if(strictImportPhases&&!strictImportSelectReady&&canvas.dataset.screen==='SoloSongSelect'&&host.CurrentScreenReady()){
                strictImportSelectReady=true;
                strictImportMark('select-loaded-after-tick');
            }
            if(bulkCarouselSnapshotRequested){
                bulkCarouselSnapshotRequested=false;
                bulkCarouselSnapshot=host.FixtureCarouselState();
            }
            if(playerLoadPhases){
                const screen=canvas.dataset.screen;
                const ready=host.CurrentScreenReady();
                if(screen==='PlayerLoader'&&ready&&timestamp>=nextLoaderSample){
                    nextLoaderSample=timestamp+500;
                    console.log('Load phase screen:',JSON.stringify({screen,event:'loader-state',ms:performance.now(),state:host.ReadPlayerLoaderState()}));
                }
                if(screen!==lastProfiledScreen){
                    console.log('Load phase screen:',JSON.stringify({screen,event:'announced',ms:performance.now()}));
                    lastProfiledScreen=screen;
                    lastProfiledScreenReady=false;
                }
                if(ready&&!lastProfiledScreenReady){
                    console.log('Load phase screen:',JSON.stringify({screen,event:'ready-after-tick',ms:performance.now(),phases:host.ReadPlayerLoadPhases()}));
                    lastProfiledScreenReady=true;
                }
            }
            const menuReached=host.MenuReached();
            canvas.dataset.menuReached=String(menuReached);
            if(bootPhases && menuReached && bootPhases.menuMs===undefined){
                bootMark('menuMs');
                const resources=performance.getEntriesByType('resource').filter(entry=>{
                    try { return new URL(entry.name).origin===location.origin; }
                    catch { return false; }
                });
                const bytes=key=>resources.reduce((sum,entry)=>sum+entry[key],0);
                const topResources=resources.slice()
                    .sort((a,b)=>b.encodedBodySize-a.encodedBodySize).slice(0,5)
                    .map(({encodedBodySize,decodedBodySize,transferSize,responseEnd})=>
                        ({encodedBodySize,decodedBodySize,transferSize,responseEnd}));
                console.log('Boot phases:',JSON.stringify({
                    msFromNavigation:bootPhases,
                    restoringLibrary:libraryBase64Chars>0,
                    libraryBase64Chars, libraryIdbReadMs:bootLibraryReadMs,
                    libraryZipRestore:JSON.parse(host.ReadBootLibraryRestoreTimings()), libraryRestoreWire, libraryBrowserDecodeMs,
                    storageWriterAcquired:Boolean(releaseLibraryWriter),
                    resourceCount:resources.length,
                    encodedBodyBytes:bytes('encodedBodySize'), decodedBodyBytes:bytes('decodedBodySize'),
                    transferBytes:bytes('transferSize'), topResources
                }));
            }
            if(!importing && menuReached)importInput.disabled=false;
            if(!savingLibrary&&menuReached&&releaseLibraryWriter)saveLibraryButton.disabled=false;
            const scoreVersion=host.ScoreCheckpointVersion();
            if(scoreSavePending){
                const current=canvas.dataset.screen;
                scoreSaveStableFrames=current===lastScoreSaveScreen&&timestamp-lastScoreSaveFrame<=34
                    ? scoreSaveStableFrames+1 : 0;
                lastScoreSaveFrame=timestamp;
                lastScoreSaveScreen=current;
            }
            if(releaseLibraryWriter&&menuReached&&!savingLibrary&&!scoreSavePending&&!importing&&
                performance.now()>=nextScoreSaveAttempt&&scoreVersion>savedScoreVersion&&!canvas.dataset.screen.includes('Player'))
                queueScoreCheckpoint();
            canvas.dataset.sceneInput=String(host.SceneInput());
            if(smoke && updates>=3 && !canvas.dataset.pixels) {
                canvas.dataset.pixels=JSON.stringify(graphics.inspect());
            }
            raf=requestAnimationFrame(frame);
        } catch(error) {
            paused=true;
            status.textContent=String(error) + (error?.stack ? String.fromCharCode(10) + error.stack : '');
            // If WebAssembly aborted, another managed Pause call would hide the original error.
            canvas.dataset.failed='true';
            pause.disabled=true;
        }finally{
            if(frameProbe){
                frameProbe.frameEndMs=performance.now();
                idbTrace.frames.push(frameProbe);
            }
        }
    }
    function sync(){
        if(raf)cancelAnimationFrame(raf);
        raf=0;
        const active=!paused&&!lost&&!stopped&&!document.hidden;
        sound.disabled=!active;
        audio.setGameActive(active);
        if(!active){host.Focus(false);host.Pause();}
        else {host.Focus(document.activeElement===canvas||document.activeElement===ime);host.Resume();raf=requestAnimationFrame(frame);}
    }
    pause.onclick=()=>{paused=!paused;pause.textContent=paused?'Resume':'Pause';sync();};
    function shutdown(){
        if(stopped)return;
        unlockFullscreenKeyboard();
        resetShortcutKeys();
        clearInterval(gameSettingsTimer);
        stopped=true; ime.disabled=true; importInput.disabled=true; saveLibraryButton.disabled=true; sync();
        try { host.StopGame(); releaseLibraryWriter?.(); status.textContent='Game stopped.'; }
        catch(error){status.textContent=String(error) + (error?.stack ? String.fromCharCode(10) + error.stack : '');}
        finally { audio.close(); }
    }
    stop.onclick=()=>{shutdown();pause.disabled=stop.disabled=true;};

    const isContact=e=>e.pointerType==='touch'||e.pointerType==='pen';
    function coords(e){
        const r=canvas.getBoundingClientRect();
        return [(e.clientX-r.left)*canvas.clientWidth/r.width,
                (e.clientY-r.top)*canvas.clientHeight/r.height];
    }
    function position(e){host.Pointer(...coords(e),e.timeStamp);}
    function contact(e,phase){host.TouchContact(e.pointerId,...coords(e),phase,e.pointerType==='pen',e.timeStamp);}
    const acceptsPointer=()=>!paused&&!lost&&!stopped&&!document.hidden;
    canvas.addEventListener('pointermove',e=>{
        if(!acceptsPointer())return;
        if(isContact(e))contact(e,1);else position(e);
    });
    canvas.addEventListener('pointerdown',e=>{
        if(!acceptsPointer())return;
        if(!textActive)canvas.focus({preventScroll:true});
        if(e.isTrusted)canvas.setPointerCapture?.(e.pointerId);
        if(isContact(e))contact(e,0);
        else {position(e);host.Button(e.button,true,e.timeStamp);}
    });
    canvas.addEventListener('pointerup',e=>{
        if(!acceptsPointer())return;
        if(isContact(e))contact(e,2);
        else {position(e);host.Button(e.button,false,e.timeStamp);}
    });
    canvas.addEventListener('pointercancel',e=>{if(isContact(e))contact(e,2);else host.Focus(false);});
    canvas.addEventListener('lostpointercapture',e=>{if(isContact(e))contact(e,2);});
    canvas.addEventListener('focus',()=>host.Focus(true));
    canvas.addEventListener('blur',e=>{if(e.relatedTarget!==ime)host.Focus(false);});
    ime.addEventListener('blur',e=>{if(e.relatedTarget!==canvas)host.Focus(false);});
    canvas.addEventListener('contextmenu',e=>e.preventDefault());
    for(const [name,down] of [['keydown',true],['keyup',false]])
        for(const target of [canvas,ime])target.addEventListener(name,e=>{
            if(e.isComposing||paused||lost||stopped||document.hidden||!document.hasFocus())return;
            if(e.code.startsWith('Arrow')||(target===canvas&&e.code==='Space'))e.preventDefault();
            host.Key(e.code,down,e.timeStamp);
        });
    canvas.addEventListener('wheel',e=>{
        e.preventDefault();
        const scale=e.deltaMode===0?1/100:e.deltaMode===1?1/3:1;
        host.Wheel(-e.deltaX*scale,-e.deltaY*scale,e.deltaMode===0,e.timeStamp);
    },{passive:false});
    sound.onclick=async()=>{
        try {
            if (await unlockGameAudio() && !stopped && !paused && !lost && !document.hidden) host.PlaySound(smoke);
        } catch(error){status.textContent=String(error) + (error?.stack ? String.fromCharCode(10) + error.stack : '');}
    };
    document.addEventListener('visibilitychange',()=>{
        if(document.hidden)resetShortcutKeys();
        sync();
    });
    window.addEventListener('pagehide',event=>{if(!event.persisted)shutdown();});
    window.addEventListener('pageshow',sync);
    canvas.addEventListener('webglcontextlost',event=>{
        event.preventDefault();lost=true;sync();status.textContent='WebGL context lost; waiting for restore.';
    });
    canvas.addEventListener('webglcontextrestored',()=>{
        if(stopped)return;
        try {
            graphics=makeGraphics(shaders);
            for(const [id,t] of textureContents)
                graphics.upload(id,t.width,t.height,t.linear,0,0,t.rgba?t.width:0,t.rgba?t.height:0,t.rgba);
            delete canvas.dataset.pixels;
            lost=false;
            status.textContent='WASM ready. WebGL context restored.';
            sync();
        } catch(error) {
            status.textContent=String(error) + (error?.stack ? String.fromCharCode(10) + error.stack : '');
        }
    });
    pause.disabled=sound.disabled=stop.disabled=false;
    status.textContent='osu!lazer ready.';
    sync();
    }
} catch(error) {
    status.textContent=String(error) + (error?.stack ? String.fromCharCode(10) + error.stack : '');
    throw error;
}







