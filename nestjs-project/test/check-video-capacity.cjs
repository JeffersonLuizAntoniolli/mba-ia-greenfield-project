require('dotenv/config');
const { Client } = require('pg');
const { JwtService } = require('@nestjs/jwt');
const { Queue } = require('bullmq');
const { randomUUID, createHash } = require('node:crypto');
const { mkdtemp, readFile, open, rm, writeFile, statfs } = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { S3Client, ListObjectsV2Command, DeleteObjectCommand, ListMultipartUploadsCommand, AbortMultipartUploadCommand } = require('@aws-sdk/client-s3');

async function main() {
  const size = 10000000000;
  const api = 'http://streamtube-capacity-api:3000';
  const db = new Client({host:'db',user:process.env.DB_USERNAME,password:process.env.DB_PASSWORD,database:process.env.DB_NAME});
  const queue = new Queue('video-processing',{connection:{host:process.env.REDIS_HOST,port:6379}});
  const s3 = new S3Client({region:'us-east-1',endpoint:process.env.S3_ENDPOINT,forcePathStyle:true,
    credentials:{accessKeyId:process.env.S3_ACCESS_KEY,secretAccessKey:process.env.S3_SECRET_KEY}});
  const Bucket=process.env.S3_BUCKET;
  const dir=await mkdtemp(join(tmpdir(),'si037-capacity-'));
  let videoId, ownerId, channelId, timer;
  const result={bytes:size, fixture:'MP4 H.264 de 2 segundos com box free de preenchimento; 10 GB reais transferidos. Mede transporte e armazenamento, nao duracao longa nem transcodificacao de 10 GB.',baseline:[],during:[],timeouts:0};
  let running=false;
  async function probe(target) {
    if(running)return;
    running=true; const start=performance.now();
    try{const r=await fetch(api,{signal:AbortSignal.timeout(2000)});if(!r.ok)throw Error('probe HTTP '+r.status);await r.text();target.push(performance.now()-start);}
    catch {result.timeouts++;}
    finally{running=false;}
  }
  try {
    await db.connect();
    const key=randomUUID();
    ownerId=(await db.query('INSERT INTO users(email,password) VALUES($1,$2) RETURNING id',[key+'@test.local','fixture'])).rows[0].id;
    channelId=(await db.query('INSERT INTO channels(user_id,name,nickname) VALUES($1,$2,$2) RETURNING id',[ownerId,key])).rows[0].id;
    const token=new JwtService().sign({sub:ownerId},{secret:process.env.JWT_SECRET,expiresIn:'2h'});
    async function call(path,body) {
      const r=await fetch(api+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':key},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(120000)});
      if(!r.ok)throw Error('HTTP '+r.status+' '+await r.text()); return r.json();
    }
    const path=join(dir,'ten-gb.mp4');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=25','-t','2','-c:v','libx264','-threads','1',path]);
    const base=await readFile(path);
    const f=await open(path,'r+');
    const free=Buffer.alloc(16);free.writeUInt32BE(1,0);free.write('free',4);free.writeBigUInt64BE(BigInt(size-base.length),8);
    await f.write(free,0,16,base.length);await f.truncate(size);await f.close();
    const space=await statfs(dir);result.freeBytesBefore=space.bavail*space.bsize;
    for(let i=0;i<15;i++){await probe(result.baseline);await new Promise(r=>setTimeout(r,1000));}
    timer=setInterval(()=>void probe(result.during),1000);
    const started=Date.now();
    const draft=await call('/videos/uploads',{title:'SI-03.7 10 GB',contentType:'video/mp4',sizeBytes:size});
    videoId=(await db.query('SELECT video_id FROM video_uploads WHERE idempotency_key=$1',[key])).rows[0].video_id;
    const partBytes=draft.partSizeBytes || 16777216;
    const count=Math.ceil(size/partBytes); const manifest=[]; const hash=createHash('sha256');
    const file=await open(path,'r');
    async function put(signed,body,interrupt=false) {
      const target=new URL(signed.url),host=target.host;const inside=new URL(process.env.S3_ENDPOINT);
      target.hostname=inside.hostname;target.port=inside.port;
      return new Promise((resolve,reject)=>{
        const req=http.request(target,{method:'PUT',headers:{Host:host,'Content-Length':body.length},timeout:120000},r=>{
          r.resume();r.on('end',()=>r.statusCode===200?resolve(r.headers.etag):reject(Error('PUT '+r.statusCode)));
        });
        req.on('timeout',()=>req.destroy(Error('PUT timeout')));
        req.on('error',e=>interrupt?resolve(null):reject(e));
        if(interrupt){req.write(body.subarray(0,1024));setTimeout(()=>req.destroy(),20);}
        else req.end(body);
      });
    }
    for(let first=1;first<=count;first+=25){
      const nums=Array.from({length:Math.min(25,count-first+1)},(_,i)=>first+i);
      const signed=(await call('/videos/'+draft.id+'/upload/parts',{partNumbers:nums})).parts;
      for(const p of signed){
        const length=Math.min(partBytes,size-(p.partNumber-1)*partBytes);
        const bytes=Buffer.alloc(length);
        await file.read(bytes,0,length,(p.partNumber-1)*partBytes);
        hash.update(bytes);
        if(p.partNumber===2){
          await put(p,bytes,true);
          const confirmed=await call('/videos/'+draft.id+'/upload/parts');
          if(confirmed.parts.length!==1||confirmed.parts[0].etag!==manifest[0].etag)throw Error('Resume invariant failed');
          result.resumedAfterInterruptedPart=2;
        }
        const etag=await put(p,bytes);manifest.push({partNumber:p.partNumber,etag});
      }
      console.log('Uploaded '+manifest.length+'/'+count+' parts');
    }
    await file.close();
    result.uploadSeconds=(Date.now()-started)/1000;result.parts=count;
    await call('/videos/'+draft.id+'/upload/complete',{parts:manifest});
    let state;
    for(let i=0;i<900;i++){
      state=await call('/videos/'+draft.id);
      if(['READY','ERROR'].includes(state.status))break;
      await new Promise(r=>setTimeout(r,2000));
    }
    if(state.status!=='READY')throw Error('Processing '+JSON.stringify(state));
    result.status=state.status;result.metadata=state.metadata;
    const download=await fetch(api+state.links.download,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(900000)});
    if(!download.ok)throw Error('Download failed');
    const actual=createHash('sha256');let received=0;
    for await(const chunk of download.body){actual.update(chunk);received+=chunk.length;}
    result.downloadBytes=received;result.sha256=hash.digest('hex');result.downloadSha256=actual.digest('hex');
    if(received!==size||result.sha256!==result.downloadSha256)throw Error('Download mismatch');
    result.elapsedSeconds=(Date.now()-started)/1000;
    const percentile=a=>[...a].sort((a,b)=>a-b)[Math.ceil(a.length*0.95)-1];
    result.baselineP95Ms=percentile(result.baseline);result.duringP95Ms=percentile(result.during);
    result.latencyPassed=result.timeouts===0&&result.duringP95Ms<=Math.max(500,2*result.baselineP95Ms);
    await writeFile('/home/node/app/test/capacity-result.local.json',JSON.stringify(result,null,2));
    console.log(JSON.stringify({status:result.status,bytes:size,parts:count,p95:result.duringP95Ms,timeouts:result.timeouts,seconds:result.elapsedSeconds,latencyPassed:result.latencyPassed}));
  } finally {
    clearInterval(timer);
    if(videoId) {
      const event=(await db.query('SELECT id FROM video_outbox WHERE video_id=$1',[videoId])).rows[0];
      if(event){const job=await queue.getJob(event.id);if(job&&!['active'].includes(await job.getState()))await job.remove();}
      const Prefix='videos/'+videoId+'/';
      const objects=await s3.send(new ListObjectsV2Command({Bucket,Prefix}));
      for(const item of objects.Contents||[])await s3.send(new DeleteObjectCommand({Bucket,Key:item.Key}));
      const uploads=await s3.send(new ListMultipartUploadsCommand({Bucket,Prefix}));
      for(const item of uploads.Uploads||[])await s3.send(new AbortMultipartUploadCommand({Bucket,Key:item.Key,UploadId:item.UploadId}));
      await db.query('DELETE FROM videos WHERE id=$1',[videoId]);
    }
    if(channelId)await db.query('DELETE FROM channels WHERE id=$1',[channelId]);
    if(ownerId)await db.query('DELETE FROM users WHERE id=$1',[ownerId]);
    await db.end();await queue.close();s3.destroy();await rm(dir,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
