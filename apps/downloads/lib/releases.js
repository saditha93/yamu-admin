import { list, issueSignedToken, presignUrl } from '@vercel/blob';
export const roles = ['rider','driver'];
export const maximumApkBytes = 135000000;
export const mime = 'application/vnd.android.package-archive';
export function parse(blob) {
  const m = /^(rider|driver)\/([1-9]\d{0,8})-([a-f0-9]{64})\/Yamu-\1-staging\.apk$/.exec(blob.pathname);
  if (!m || blob.size < 1000000 || blob.size > maximumApkBytes) return [];
  return [{role:m[1], version:Number(m[2]), sha256:m[3], size:blob.size, pathname:blob.pathname}];
}
export async function versions(role) {
  const { blobs } = await list({prefix:role+'/',limit:1000});
  return blobs.flatMap(parse).sort((a,b)=>b.version-a.version);
}
export async function sign(operation, pathname, size) {
  const validUntil = Date.now() + (operation==='put'? 900000 : 300000);
  const limits = size ? {maximumSizeInBytes:size,allowedContentTypes:[mime]} : {};
  const token = await issueSignedToken({operations:[operation],pathname,validUntil,...limits});
  const {presignedUrl} = await presignUrl(token,{operation,pathname,validUntil,access:'private',...limits,
    ...(size?{addRandomSuffix:false,allowOverwrite:false}:{})});
  return presignedUrl;
}
export function reply(body,status=200) {
  return Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
}
