import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium } from '../SampleGame.Browser/node_modules/playwright/index.mjs';

const assets=process.argv[2]??'tools/artifacts/lazer-persistence-check/wwwroot';
const entry=await readFile(join(assets,'index.html'),'utf8');
const importMap=JSON.parse(entry.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1]??'{}');
const main=importMap.imports?.['./main.js'];
assert.ok(main && importMap.integrity?.[main], 'Missing published entry');
assert.equal('sha256-'+createHash('sha256').update(await readFile(join(assets,main))).digest('base64'),
    importMap.integrity[main], 'Publish was not atomic');

function crc32(bytes){
    let crc=0xffffffff;
    for(const byte of bytes){
        crc^=byte;
        for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
    }
    return (crc^0xffffffff)>>>0;
}
function pngChunk(type,data){
    const payload=Buffer.concat([Buffer.from(type),data]), head=Buffer.alloc(4), tail=Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    tail.writeUInt32BE(crc32(payload));
    return Buffer.concat([head,payload,tail]);
}
function fixtureCursor(){
    const header=Buffer.alloc(13);
    header.writeUInt32BE(2,0); header.writeUInt32BE(2,4); header[8]=8; header[9]=6;
    const row=[0,255,200,80,255,80,180,255,255];
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),pngChunk('IHDR',header),
        pngChunk('IDAT',deflateSync(Buffer.from([...row,...row]))),pngChunk('IEND',Buffer.alloc(0))]);
}
function zipStored(entries){
    const files=[], directory=[];
    let offset=0;
    for(const [path,data] of entries){
        const name=Buffer.from(path), local=Buffer.alloc(30), central=Buffer.alloc(46);
        local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4);
        local.writeUInt32LE(crc32(data),14); local.writeUInt32LE(data.length,18); local.writeUInt32LE(data.length,22);
        local.writeUInt16LE(name.length,26);
        central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); local.copy(central,6,4,28);
        central.writeUInt32LE(offset,42);
        files.push(local,name,data); directory.push(central,name); offset+=local.length+name.length+data.length;
    }
    const table=Buffer.concat(directory), end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10);
    end.writeUInt32LE(table.length,12); end.writeUInt32LE(offset,16);
    return Buffer.concat([...files,table,end]);
}
const zip=zipStored([
    ['skin.ini',Buffer.from('[General]\r\nName: Local Browser Skin Fixture\r\nAuthor: Browser QA\r\nVersion: 2.7\r\n')],
    ['cursor.png',fixtureCursor()],
]);

const server=spawn(process.execPath,['SampleGame.Browser/smoke.mjs','--serve',assets],{
    env:{...process.env,OSU_WEB_PORT:'0'},windowsHide:true,stdio:['ignore','pipe','inherit'],
});
let browser;
try{
    const origin=await new Promise((resolve,reject)=>{
        let out='';
        const timeout=setTimeout(()=>reject(new Error('Local server did not start.')),15000);
        server.stdout.on('data',chunk=>{
            out+=chunk;
            const url=out.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
            if(url){clearTimeout(timeout);resolve(url);}
        });
        server.once('error',error=>{clearTimeout(timeout);reject(error);});
        server.once('exit',code=>{clearTimeout(timeout);reject(new Error('Local server exited: '+code));});
    });
    browser=await chromium.launch({channel:process.env.OSU_WEB_CHROMIUM_CHANNEL??'chrome',
        args:process.env.OSU_WEB_GPU_MODE==='default'?[]:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
    const context=await browser.newContext({viewport:{width:1280,height:850}});
    await context.addInitScript(()=>{
        const get=IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get=function(key){
            const request=get.call(this,key);
            if(key==='game.ini')request.addEventListener('success',()=>{
                if(window.fixtureStartupGameIni!==undefined)return;
                const value=request.result;
                window.fixtureStartupGameIni=typeof value==='string'
                    ? value.split(/\r?\n/).filter(line=>/^(Skin|HitLighting)\s*=/.test(line)) : [];
            },{once:true});
            return request;
        };
    });
    const errors=[];
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const restoreQuery=process.env.OSU_WEB_FORCE_LIBRARY_STRING_RESTORE==='1'?'?fixture=1&library-string-restore=1':'?fixture=1';
    async function open(){
        const page=await context.newPage();
        page.on('pageerror',error=>errors.push(error.message));
        page.on('console',message=>{
            if(message.type()==='error'||message.text().includes('[lazer boot] game log:'))errors.push(message.text());
        });
        await page.goto(origin+'/'+restoreQuery,{waitUntil:'domcontentloaded'});
        await page.waitForFunction(()=>document.querySelector('#surface').dataset.menuReached==='true',null,{timeout:65000});
        return page;
    }
    let page=await open();
    const status=page.locator('#file-status');
    await page.locator('#file-import').setInputFiles({
        name:'Local Browser Skin Fixture.osk',mimeType:'application/zip',buffer:zip,
    });
    await page.waitForFunction(()=>document.querySelector('#file-status').dataset.skinResult
        ||document.querySelector('#file-status').textContent.startsWith('Import failed:'),null,{timeout:30000});
    const result=JSON.parse(await status.getAttribute('data-skin-result')??'null');
    assert.ok(result?.id,await status.textContent());
    assert.equal(await page.locator('#library-status').getAttribute('data-saved'),'true');
    const newSkin=JSON.parse(await page.evaluate(id=>window.osuReadFixtureSkin(id),result.id));
    assert.equal(newSkin.selected,false,'Import must not change the user selection');
    assert.ok(newSkin.files>=2);
    assert.equal(newSkin.filesPresent,newSkin.files);

    // Wait for the settings write independently of any new map/skin checkpoint.
    const oldSetting=await page.evaluate(()=>window.osuFixtureHitLighting());
    await page.evaluate(id=>window.osuSelectFixtureSkin(id),result.id);
    await page.waitForFunction(id=>JSON.parse(window.osuReadFixtureSkin(id)||'null')?.selected,result.id);
    await page.evaluate(value=>window.osuSetFixtureHitLighting(value),!oldSetting);
    let committed=false;
    for(let attempt=0;attempt<45&&!committed;attempt++){
        committed=await page.evaluate(async ({id,lighting})=>{
        const store=await new Promise((resolve,reject)=>{
            const request=indexedDB.open('osu-lazer-browser',1);
            request.onsuccess=()=>resolve(request.result);
            request.onerror=()=>reject(request.error);
        });
        try{
            const contents=await new Promise((resolve,reject)=>{
                const request=store.transaction('files').objectStore('files').get('game.ini');
                request.onsuccess=()=>resolve(request.result??'');
                request.onerror=()=>reject(request.error);
            });
            return contents.toLowerCase().split(/\r?\n/).some(line=>line.replaceAll(' ','')==='skin='+id)
                && contents.split(/\r?\n/).some(line=>line.toLowerCase().replaceAll(' ','')==='hitlighting='+lighting);
        }finally{store.close();}
        },{id:result.id,lighting:!oldSetting});
        if(!committed)await new Promise(resolve=>setTimeout(resolve,350));
    }
    assert.equal(committed,true,'Both settings must be committed in IndexedDB before closing');

    await page.close();
    page=await open();
    const reopened=await page.evaluate(id=>({
        lighting:window.osuFixtureHitLighting(),
        skin:JSON.parse(window.osuReadFixtureSkin(id)||'null'),
        initialSettings:window.fixtureStartupGameIni,
        libraryStatus:document.querySelector('#library-status').textContent,
    }),result.id);
    console.log('Reopened:',JSON.stringify(reopened));
    assert.equal(reopened.lighting,!oldSetting);
    const restored=reopened.skin;
    assert.equal(restored.id,result.id);
    assert.equal(restored.selected,true);
    assert.equal(restored.filesPresent,restored.files);
    assert.deepEqual(errors,[]);
    console.log('PASS: .osk import (no automatic selection), files, selected skin and HitLighting survived closing and reopening same origin.');
}finally{
    await browser?.close();
    server.kill();
}
