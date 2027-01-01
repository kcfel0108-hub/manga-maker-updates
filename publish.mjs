// Public relay. No application source or BOOTH purchase data belongs in this repository.
import {createHash,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const key=`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAzVe0eRq5SLmY0pR+o1mavD5RBnVvnZy+3x7V39l41Ng=
-----END PUBLIC KEY-----`;
const repo='kcfel0108-hub/manga-maker-updates';
const trusted=id=>[329660224,41898282].includes(id);
const {document,signature}=JSON.parse(readFileSync('request.json','utf8'));
const bytes=Buffer.from(document,'utf8');
assert(verify(null,bytes,key,Buffer.from(signature,'base64')),'Invalid delivery signature');
const spec=JSON.parse(document);
assert.equal(spec.schema,'manga-maker/ship-v1');
assert.equal(spec.repository,repo);
assert(['booth','legacy'].includes(spec.kind));
assert(['draft','publish'].includes(spec.action));
assert.match(spec.version,/^7\.\d+\.\d+$/);
const legacy=spec.kind==='legacy';
const v=spec.version;
const tag=(legacy?'v':'booth-v')+v;
const base='MANGA_MAKER_V'+v.replaceAll('.','_');
const expected=legacy?[base+'_PURCHASED_UPDATE.zip']:['UPDATE_BOOTH_JA.txt',base+'.mmupdate','MANGA_MAKER_UPDATE_TOOL.zip'];
const sum=b=>createHash('sha256').update(b).digest('hex');
const assertEqualList=(a,b)=>assert.deepEqual([...a].sort(),[...b].sort());
const names=spec.assets.map(a=>a.name);
assert(names.length>0 && names.every(n=>expected.includes(n)));
if(spec.action==='publish')assertEqualList(names,expected);
const gh=(args,options={})=>execFileSync('gh',args,{encoding:'utf8',maxBuffer:8*1024*1024,...options});
const api=(leaf,fields)=>JSON.parse(gh(['api','repos/'+repo+leaf,...(fields?['--method',fields.id?'PATCH':'POST','--input','-']:[])],
    fields?{input:JSON.stringify({...fields,id:undefined})}:{}));
const identity=api('');
assert.equal(identity.id,1371873008);
assert.equal(identity.owner.id,329660224);
assert.equal(identity.full_name,repo);
assert(!identity.private && !identity.archived && !identity.disabled);
if(legacy){
    // Old BOOTH builds require an immutable GitHub Release.
    const protection=api('/releases/tags/booth-v'+v);
    assert(protection.immutable && !protection.draft && trusted(protection.author.id));
}
const find=()=>api('/releases?per_page=100').find(r=>r.tag_name===tag);
let release=find();
const props={tag_name:tag,name:spec.title,body:spec.notes,prerelease:!legacy,make_latest:'false'};
if(!release)release=api('/releases',{...props,tag_name:tag,target_commitish:'main',draft:true});
assert(trusted(release.author.id));
assert.equal(release.tag_name,tag);
const resource='/releases/'+release.id;
if(release.draft) release=api(resource,{id:release.id,...props,draft:true});
assert.equal(release.tag_name,tag);
const checkAsset=(a,ref)=>{
    assert(a && trusted(a.uploader.id) && a.state==='uploaded');
    assert.equal(a.name,ref.name);
    assert.equal(a.size,ref.size);
    assert.equal(a.digest,'sha256:'+ref.sha256);
};
{
    let fetched=false;
    for(const asset of spec.assets){
        const current=release.assets.find(a=>a.name===asset.name);
        if(current){checkAsset(current,asset);continue;}
        assert(release.draft);
        assert(Number.isSafeInteger(asset.size)&&asset.size>0&&asset.size<256*1024*1024);
        let data;
        if(asset.name==='UPDATE_BOOTH_JA.txt'){
            data=Buffer.from(asset.text,'utf8');
        } else {
            assert.match(spec.commit,/^[0-9a-f]{40}$/);
            if(!fetched){
                execFileSync('git',['fetch','--no-tags','--depth=1','https://github.com/'+repo+'.git',spec.commit],{stdio:'inherit'});
                fetched=true;
            }
            assert(asset.parts.length>0 && asset.parts.length<=128);
            data=Buffer.concat(asset.parts.map(p=>{
                assert.match(p,/^[0-9a-f]{64}\.part$/);
                const b=execFileSync('git',['cat-file','blob',spec.commit+':'+p],{maxBuffer:20*1024*1024});
                assert.equal(sum(b)+'.part',p);
                return b;
            }));
        }
        assert.equal(data.length,asset.size);
        assert.equal(sum(data),asset.sha256);
        if(asset.name.endsWith('.mmupdate'))assert.equal(data.subarray(0,8).toString(),'MMBOOTH1');
        if(asset.name.endsWith('.zip'))assert.equal(data.readUInt32LE(),0x04034b50);
        // Draft releases are not always discoverable by tag. Upload to the verified release ID.
        const endpoint='https://uploads.github.com/repos/'+repo+resource+'/assets?name='+encodeURIComponent(asset.name);
        const type=asset.name.endsWith('.zip')?'application/zip':asset.name.endsWith('.txt')?'text/plain':'application/octet-stream';
        const sent=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+process.env.GH_TOKEN,
            'Content-Type':type,Accept:'application/vnd.github+json'},body:data,redirect:'error',signal:AbortSignal.timeout(300000)});
        assert.equal(sent.status,201,'Release asset upload returned '+sent.status);
        checkAsset(await sent.json(),asset);
        const attached=api(resource);
        assert(attached.draft);
        checkAsset(attached.assets.find(a=>a.name===asset.name),asset);
        console.log('Verified',asset.name,asset.size,asset.sha256);
    }
    release=api(resource);
    assertEqualList(release.assets.map(a=>a.name),names);
    for(const asset of spec.assets)checkAsset(release.assets.find(a=>a.name===asset.name),asset);
    assert.equal(release.name,spec.title);
    assert.equal(release.body.replaceAll('\r\n','\n').trim(),spec.notes.trim());
    assert.equal(release.prerelease,!legacy);
    if(spec.action==='publish' && release.draft){
        release=api(resource,{id:release.id,...props,make_latest:legacy?'true':'false',draft:false});
    }
    assert.equal(release.draft,spec.action==='draft');
    if(!release.draft && legacy)assert.equal(release.immutable,true);
    console.log(tag,'draft',release.draft,'immutable',release.immutable);
}
