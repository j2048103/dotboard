// 點點板 — Google 雲端硬碟儲存（drive.file 權限：只能存取點點板自己建立的檔案）
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const FOLDER_NAME = '點點板 DotBoard 上傳檔案';
export const DRIVE_MAX = 50 * 1024 * 1024; // 存雲端硬碟時單檔上限
export const LOCAL_MAX = 10 * 1024 * 1024; // 存網站內時單檔上限

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export function authUrl(env, redirectUri, state) {
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `openid email ${DRIVE_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}

export async function exchangeCode(env, code, redirectUri) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET || '', redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('drive_exchange_failed');
  return data; // access_token, refresh_token, expires_in, scope, id_token
}

export async function refreshAccess(env, refreshToken) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET || '', grant_type: 'refresh_token' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error === 'invalid_grant' ? 'drive_revoked' : 'drive_refresh_failed');
    throw err;
  }
  return data; // access_token, expires_in
}

export async function revoke(token) {
  await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), { method: 'POST' }).catch(() => {});
}

// id_token 是剛從 Google token 端點（TLS）直接拿到的，取出 email 即可
export function emailFromIdToken(idToken) {
  try {
    const part = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part + '==='.slice((part.length + 3) % 4)), (c) => c.charCodeAt(0))));
    return String(json.email || '').toLowerCase();
  } catch { return ''; }
}

export async function createFolder(accessToken) {
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,webViewLink', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder', description: '點點板（your-site.example）學生上傳的照片、錄音、影片與檔案。請不要改名或刪除裡面的檔案，否則看板上會看不到。' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw new Error('drive_folder_failed');
  return data;
}

// 每個看板一個子資料夾
export async function createSubfolder(accessToken, parentId, name, props) {
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId], appProperties: props || {} }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw new Error('drive_folder_failed');
  return data.id;
}

export async function renameOnDrive(accessToken, fileId, name) {
  await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  }).catch(() => {});
}

export async function folderAlive(accessToken, folderId) {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${folderId}?fields=id,trashed`, { headers: { authorization: 'Bearer ' + accessToken } });
  if (!res.ok) return false;
  const d = await res.json().catch(() => ({}));
  return !d.trashed;
}

export async function quota(accessToken) {
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', { headers: { authorization: 'Bearer ' + accessToken } });
  if (!res.ok) return null;
  const d = await res.json().catch(() => ({}));
  const q = d.storageQuota || {};
  return { limit: Number(q.limit || 0), usage: Number(q.usage || 0) };
}

export async function uploadToDrive(accessToken, folderId, { name, type, bytes, props }) {
  const boundary = 'dotboard' + crypto.randomUUID().replace(/-/g, '');
  const meta = { name, parents: [folderId], appProperties: props || {} };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${type || 'application/octet-stream'}\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`,
  ]);
  const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': `multipart/related; boundary=${boundary}` },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw new Error('drive_upload_failed:' + res.status);
  return data.id;
}

// 大檔案：用可續傳上傳，邊收邊傳，不把整個檔案放進記憶體
export async function streamToDrive(accessToken, folderId, { name, type, size, stream, props }) {
  const init = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': type || 'application/octet-stream', 'x-upload-content-length': String(size) },
    body: JSON.stringify({ name, parents: [folderId], appProperties: props || {} }),
  });
  const loc = init.headers.get('location');
  if (!init.ok || !loc) throw new Error('drive_upload_failed:' + init.status);
  const fixed = new FixedLengthStream(size);
  const piping = stream.pipeTo(fixed.writable);
  const res = await fetch(loc, { method: 'PUT', headers: { 'content-type': type || 'application/octet-stream' }, body: fixed.readable });
  await piping.catch(() => {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw new Error('drive_upload_failed:' + res.status);
  return data.id;
}

export function fetchFromDrive(accessToken, fileId, range) {
  const headers = { authorization: 'Bearer ' + accessToken };
  if (range) headers.range = range;
  return fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers });
}

export async function trashOnDrive(accessToken, fileId) {
  await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  }).catch(() => {});
}
