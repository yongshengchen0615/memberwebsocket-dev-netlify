// #952 offline contract only. No filesystem, device, messaging or application
// connection. A trusted collector supplies synthetic RGB rows and verified
// disclosure regions. This does not detect sensitive text or authenticate a
// caller. A real service must provide both independently.
import {createHash, randomUUID} from 'node:crypto';
import {captureVerified} from './952-dual-shot-prototype.mjs';

function fits(box, width, height) {
  return box && [box.x,box.y,box.w,box.h].every(Number.isSafeInteger) &&
    box.x >= 0 && box.y >= 0 && box.w > 0 && box.h > 0 &&
    box.x + box.w <= width && box.y + box.h <= height;
}

// Keep only the approved quote or reference region. Never serialize the
// original raster, metadata or nearby conversation. Invalid masks fail closed.
export function redactFrame(frame) {
  const {raster, redaction:plan} = frame ?? {};
  if (!raster || plan?.verified !== true || plan.frameId !== frame.id ||
      plan.operationId !== frame.operationId || plan.kind !== frame.kind) return null;
  const {width,height,rgb} = raster;
  const {crop,sensitive} = plan;
  if (![width,height].every(Number.isSafeInteger) || width * height > 16_777_216 ||
      !(rgb instanceof Uint8Array) || rgb.length !== width * height * 3 ||
      !fits(crop,width,height) || (crop.w === width && crop.h === height) ||
      !Array.isArray(sensitive) || sensitive.length > 256 ||
      !sensitive.every(box => fits(box,width,height))) return null;
  const out = new Uint8Array(crop.w * crop.h * 3);
  for (let row = 0; row < crop.h; row++) {
    const offset = ((crop.y + row) * width + crop.x) * 3;
    out.set(rgb.subarray(offset, offset + crop.w * 3), row * crop.w * 3);
  }
  for (const box of sensitive) {
    const left = Math.max(box.x,crop.x) - crop.x;
    const right = Math.min(box.x + box.w, crop.x + crop.w) - crop.x;
    if (right <= left) continue;
    for (let y = Math.max(box.y,crop.y); y < Math.min(box.y+box.h,crop.y+crop.h); y++) {
      const start = (y - crop.y) * crop.w;
      out.fill(0, (start + left) * 3, (start + right) * 3);
    }
  }
  if (!out.some(Boolean)) return null;
  const sha256 = createHash('sha256').update('rgb:' + crop.w + 'x' + crop.h + ':').update(out).digest('hex');
  return {image:{width:crop.w,height:crop.h,rgb:out}, sha256};
}

// Receipts prove only a paired write in this in-memory fixture. Retention and
// access come from the server-side harness, never from a page or the model.
export function createPrivateFrameFixture({retentionMs, now, currentAccess}) {
  if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) throw new RangeError('Missing retention policy');
  const entries = new Map();
  function purge() {
    const time = now();
    let removed = 0;
    for (const [id, row] of entries) {
      if (!Number.isSafeInteger(time) || time < row.storedAt || time >= row.expiresAt) {
        row.images.first.rgb.fill(0);
        row.images.second.rgb.fill(0);
        entries.delete(id);
        removed++;
      }
    }
    return removed;
  }
  function matchesRoute(row, access) {
    return row && access?.enabled === true && row.tenantId === access.tenantId &&
      row.roomKey === access.roomKey && row.authorizationVersion === access.authorizationVersion;
  }
  function save(pair) {
    purge();
    if (!captureVerified(pair) || !matchesRoute(pair.operation,currentAccess())) return null;
    const {operation:op,first,second,nativeJump} = pair;
    const storedAt = now();
    const expiresAt = first.capturedAt + retentionMs;
    if (!Number.isSafeInteger(storedAt) || !Number.isSafeInteger(expiresAt) ||
        storedAt < second.capturedAt || storedAt >= expiresAt) return null;
    const a = redactFrame(first);
    const b = redactFrame(second);
    if (!a || !b || a.sha256 !== first.sha256 || b.sha256 !== second.sha256) return null;
    const {id,tenantId,roomKey,authorizationVersion} = op;
    const identity = JSON.stringify([tenantId,roomKey,authorizationVersion,op.deviceId,op.leaseId,
      nativeJump.eventId,nativeJump.performedAt,first.nativeQuoteKey,second.nativeOriginalKey,
      first.id,first.capturedAt,a.sha256,second.id,second.capturedAt,b.sha256]);
    const existing = entries.get(id);
    if (existing) return existing.identity === identity ? structuredClone(existing.receipts) : null;
    const receipt = frame => ({id:randomUUID(),frameId:frame.id,operationId:id,sha256:frame.sha256,
      private:true,redacted:true,stored:true});
    const receipts = {first:receipt(first),second:receipt(second)};
    entries.set(id,{identity,tenantId,roomKey,authorizationVersion,capturedAt:first.capturedAt,storedAt,expiresAt,receipts,
      images:{first:a.image,second:b.image}});
    return structuredClone(receipts);
  }
  function read(operationId) {
    purge();
    const access = currentAccess();
    const row = entries.get(operationId);
    if (access?.role !== 'root' || access.active !== true || !matchesRoute(row,access)) return null;
    const {tenantId,roomKey,authorizationVersion,capturedAt,expiresAt}=row;
    return {operationId,tenantId,roomKey,authorizationVersion,capturedAt,expiresAt,...structuredClone(row.images)};
  }
  return {save,read,purge};
}
