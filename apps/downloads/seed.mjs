import {put,list} from '@vercel/blob';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
for(const [role,version] of [['rider',4],['driver',3]]){
 const path='../../../staging-apks/Yamu-'+role+'-staging.apk';
 const data=readFileSync(path);
 const sha=createHash('sha256').update(data).digest('hex');
 if(sha!==readFileSync(path+'.sha256','utf8').split(' ')[0]) throw Error('Checksum');
 const name=role+'/'+version+'-'+sha+'/Yamu-'+role+'-staging.apk';
 if(!(await list({prefix:name})).blobs.length) await put(name,data,{access:'private',contentType:'application/vnd.android.package-archive',multipart:true});
 console.log(name)
}
